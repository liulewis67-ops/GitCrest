use std::{
    path::{Path, PathBuf},
    process::Stdio,
};

use tempfile::Builder;
use tokio::{fs, process::Command};

use crate::{
    domain::error::RepositoryError,
    ports::git::{RepositoryGitFuture, RepositoryGitPort},
};

#[derive(Clone, Copy, Default)]
pub(crate) struct GitRepositoryAdapter;

impl RepositoryGitPort for GitRepositoryAdapter {
    fn worktree_locations<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, Vec<PathBuf>> {
        Box::pin(async move {
            let bytes = super::command::capture_git_output(
                "git",
                path,
                ["worktree", "list", "--porcelain", "-z"],
                256 * 1024,
            )
            .await
            .map_err(|_| RepositoryError::StatusFailed)?;
            let output = std::str::from_utf8(&bytes).map_err(|_| RepositoryError::StatusFailed)?;
            let locations: Vec<_> = output
                .split('\0')
                .filter_map(|record| record.strip_prefix("worktree ").map(PathBuf::from))
                .collect();
            if locations.is_empty() {
                return Err(RepositoryError::StatusFailed);
            }
            Ok(locations)
        })
    }
    fn worktree_root<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, PathBuf> {
        let path_buf = path.to_path_buf();
        Box::pin(async move {
            let probe_path = path_buf.clone();
            if let Ok(Some(workdir)) = tokio::task::spawn_blocking(move || {
                let repo = git2::Repository::discover(&probe_path).ok()?;
                let workdir = repo.workdir()?.to_path_buf();
                let canonical_probe = std::fs::canonicalize(&probe_path).ok()?;
                let canonical_git = std::fs::canonicalize(repo.path()).ok()?;
                if canonical_probe.starts_with(&canonical_git) {
                    return None;
                }
                Some(workdir)
            })
            .await
            {
                return Ok(workdir);
            }
            let root = self
                .git_output(&path_buf, ["rev-parse", "--show-toplevel"])
                .await?;
            Ok(PathBuf::from(root))
        })
    }

    fn head_oid<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RepositoryGitFuture<'a, Option<String>> {
        let path_buf = repository_path.to_path_buf();
        Box::pin(async move {
            let probe_path = path_buf.clone();
            if let Ok(Ok(head_opt)) = tokio::task::spawn_blocking(move || {
                let repo = git2::Repository::open(probe_path)?;
                let head_result = match repo.head() {
                    Ok(head) => Ok(head.target().map(|oid| oid.to_string())),
                    Err(err) if err.code() == git2::ErrorCode::UnbornBranch => Ok(None),
                    Err(err) => Err(err),
                };
                head_result
            })
            .await
            {
                return Ok(head_opt);
            }
            match self
                .git_output(&path_buf, ["rev-parse", "--verify", "HEAD"])
                .await
            {
                Ok(head) if !head.is_empty() => Ok(Some(head)),
                Ok(_) | Err(RepositoryError::NotRepository) => Ok(None),
                Err(error) => Err(error),
            }
        })
    }

    fn current_branch<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RepositoryGitFuture<'a, Option<String>> {
        let path_buf = repository_path.to_path_buf();
        Box::pin(async move {
            let probe_path = path_buf.clone();
            if let Ok(Ok(branch_opt)) = tokio::task::spawn_blocking(move || {
                let repo = git2::Repository::open(probe_path)?;
                let head = repo.find_reference("HEAD")?;
                let branch = head
                    .symbolic_target()
                    .and_then(|target| target.strip_prefix("refs/heads/"))
                    .map(str::to_owned);
                Ok::<Option<String>, git2::Error>(branch)
            })
            .await
            {
                return Ok(branch_opt);
            }
            match self
                .git_output(
                    &path_buf,
                    ["symbolic-ref", "--quiet", "--short", "HEAD"],
                )
                .await
            {
                Ok(branch) if !branch.is_empty() => Ok(Some(branch)),
                Ok(_) | Err(RepositoryError::NotRepository) => Ok(None),
                Err(error) => Err(error),
            }
        })
    }

    fn common_dir<'a>(&'a self, repository_path: &'a Path) -> RepositoryGitFuture<'a, PathBuf> {
        let path_buf = repository_path.to_path_buf();
        Box::pin(async move {
            let probe_path = path_buf.clone();
            if let Ok(Ok(common)) = tokio::task::spawn_blocking(move || {
                let repo = git2::Repository::open(probe_path)?;
                Ok::<PathBuf, git2::Error>(repo.commondir().to_path_buf())
            })
            .await
            {
                return Ok(common);
            }
            self.git_output(&path_buf, ["rev-parse", "--git-common-dir"])
                .await
                .map(PathBuf::from)
                .map_err(|error| match error {
                    RepositoryError::NotRepository => RepositoryError::StatusFailed,
                    error => error,
                })
        })
    }

    fn initialize<'a>(&'a self, repository_path: &'a Path) -> RepositoryGitFuture<'a, ()> {
        Box::pin(async move { Self::initialize_staged(repository_path, None).await })
    }
}

impl GitRepositoryAdapter {
    async fn initialize_staged(
        repository_path: &Path,
        template_directory: Option<&Path>,
    ) -> Result<(), RepositoryError> {
        Self::ensure_git_directory_absent(repository_path).await?;
        let staging = Builder::new()
            .prefix(".gitcrest-init-")
            .tempdir_in(repository_path)
            .map_err(map_initialization_io_error)?;
        Self::run_init(repository_path, staging.path(), template_directory).await?;

        Self::ensure_git_directory_absent(repository_path).await?;
        Self::install_git_directory(staging.path().join(".git"), repository_path)?;
        Ok(())
    }

    fn install_git_directory(
        staged_git_directory: PathBuf,
        repository_path: &Path,
    ) -> Result<(), RepositoryError> {
        rename_directory_without_replacement(&staged_git_directory, &repository_path.join(".git"))
            .map_err(map_initialization_io_error)
    }

    async fn ensure_git_directory_absent(repository_path: &Path) -> Result<(), RepositoryError> {
        match fs::symlink_metadata(repository_path.join(".git")).await {
            Ok(_) => Err(RepositoryError::AlreadyRepository),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(map_initialization_io_error(error)),
        }
    }

    async fn run_init(
        repository_path: &Path,
        target_directory: &Path,
        template_directory: Option<&Path>,
    ) -> Result<(), RepositoryError> {
        let mut command = Command::new("git");
        super::process::apply_git_process_defaults(&mut command);
        command
            .arg("-C")
            .arg(repository_path)
            .args(["init", "--quiet"]);
        if let Some(template_directory) = template_directory {
            command.arg("--template").arg(template_directory);
        }
        let output = command
            .arg(target_directory)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => RepositoryError::GitUnavailable,
                std::io::ErrorKind::PermissionDenied => RepositoryError::PathPermissionDenied,
                _ => RepositoryError::GitUnavailable,
            })?;
        if output.status.success() {
            return Ok(());
        }
        if String::from_utf8_lossy(&output.stderr)
            .to_ascii_lowercase()
            .contains("permission")
        {
            Err(RepositoryError::PathPermissionDenied)
        } else {
            Err(RepositoryError::InitializationFailed)
        }
    }

    async fn git_output<const N: usize>(
        &self,
        path: &Path,
        args: [&str; N],
    ) -> Result<String, RepositoryError> {
        let mut command = Command::new("git");
        super::process::apply_git_process_defaults(&mut command);
        let output = command
            .arg("-C")
            .arg(path)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => RepositoryError::GitUnavailable,
                std::io::ErrorKind::PermissionDenied => RepositoryError::PathPermissionDenied,
                _ => RepositoryError::GitUnavailable,
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
            return if stderr.contains("permission denied") || stderr.contains("access is denied") {
                Err(RepositoryError::PathPermissionDenied)
            } else {
                Err(RepositoryError::NotRepository)
            };
        }

        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    }
}

fn map_initialization_io_error(error: std::io::Error) -> RepositoryError {
    match error.kind() {
        std::io::ErrorKind::AlreadyExists => RepositoryError::AlreadyRepository,
        std::io::ErrorKind::PermissionDenied => RepositoryError::PathPermissionDenied,
        _ => RepositoryError::InitializationFailed,
    }
}

fn rename_directory_without_replacement(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};

        return renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)
            .map_err(std::io::Error::from);
    }

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;

        let from = from
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let to = to
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let moved = unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) };
        return if moved == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        };
    }

    #[allow(unreachable_code)]
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "exclusive directory rename is unavailable on this platform",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_template_initialization_leaves_no_git_metadata_or_staging_directory() {
        let project = tempfile::tempdir().unwrap();
        let template = tempfile::tempdir().unwrap();
        std::fs::write(
            template.path().join("config"),
            "not a valid git config line",
        )
        .unwrap();

        let result =
            GitRepositoryAdapter::initialize_staged(project.path(), Some(template.path())).await;

        assert_eq!(result, Err(RepositoryError::InitializationFailed));
        assert!(!project.path().join(".git").exists());
        assert_eq!(std::fs::read_dir(project.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn refuses_to_replace_existing_git_metadata() {
        let project = tempfile::tempdir().unwrap();
        let git_directory = project.path().join(".git");
        std::fs::create_dir(&git_directory).unwrap();
        std::fs::write(git_directory.join("owned-marker"), "keep").unwrap();

        let result = GitRepositoryAdapter::initialize_staged(project.path(), None).await;

        assert_eq!(result, Err(RepositoryError::AlreadyRepository));
        assert_eq!(
            std::fs::read_to_string(git_directory.join("owned-marker")).unwrap(),
            "keep"
        );
        assert_eq!(std::fs::read_dir(project.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn installation_does_not_replace_metadata_created_after_the_last_check() {
        let project = tempfile::tempdir().unwrap();
        let staging = tempfile::tempdir_in(project.path()).unwrap();
        let staged_git_directory = staging.path().join(".git");
        let competing_git_directory = project.path().join(".git");
        std::fs::create_dir(&staged_git_directory).unwrap();
        std::fs::write(staged_git_directory.join("staged-marker"), "staged").unwrap();
        std::fs::create_dir(&competing_git_directory).unwrap();
        std::fs::write(competing_git_directory.join("competing-marker"), "keep").unwrap();

        let result = GitRepositoryAdapter::install_git_directory(
            staged_git_directory.clone(),
            project.path(),
        );

        assert_eq!(result, Err(RepositoryError::AlreadyRepository));
        assert_eq!(
            std::fs::read_to_string(competing_git_directory.join("competing-marker")).unwrap(),
            "keep"
        );
        assert_eq!(
            std::fs::read_to_string(staged_git_directory.join("staged-marker")).unwrap(),
            "staged"
        );
    }
}
