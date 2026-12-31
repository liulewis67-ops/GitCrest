use std::{
    fmt::Write as _,
    path::{Path, PathBuf},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::task;

use crate::{
    domain::{error::RepositoryError, repository::RepositoryRecord},
    ports::{
        git::RepositoryGitPort,
        repository::{RepositoryCatalogPort, RepositoryFilesystemPort},
    },
};

#[cfg(test)]
use crate::{
    git::repository::GitRepositoryAdapter,
    storage::{repository_paths::RepositoryFilesystemAdapter, RepositoryStore},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub repo_id: String,
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub state: String,
    pub is_favorite: bool,
    pub last_accessed_at: i64,
    pub availability: String,
}

#[derive(Clone)]
pub struct RepositoryManager {
    opened: std::sync::Arc<tokio::sync::Notify>,
    catalog: std::sync::Arc<dyn RepositoryCatalogPort>,
    git: std::sync::Arc<dyn RepositoryGitPort>,
    filesystem: std::sync::Arc<dyn RepositoryFilesystemPort>,
    #[cfg(test)]
    test_store: Option<RepositoryStore>,
}

impl RepositoryManager {
    pub(crate) fn with_adapters(
        catalog: std::sync::Arc<dyn RepositoryCatalogPort>,
        git: std::sync::Arc<dyn RepositoryGitPort>,
        filesystem: std::sync::Arc<dyn RepositoryFilesystemPort>,
    ) -> Self {
        Self {
            opened: Default::default(),
            catalog,
            git,
            filesystem,
            #[cfg(test)]
            test_store: None,
        }
    }

    #[cfg(test)]
    pub fn store(&self) -> RepositoryStore {
        self.test_store
            .clone()
            .expect("test repository manager was created with a store")
    }

    #[cfg(test)]
    pub(crate) fn target_reader(&self) -> super::repository_target::RepositoryTargetReader {
        super::repository_target::RepositoryTargetReader::new(
            self.catalog.clone(),
            self.git.clone(),
            self.filesystem.clone(),
        )
    }

    #[cfg(test)]
    pub async fn open_database(path: PathBuf) -> Result<Self, RepositoryError> {
        let store = task::spawn_blocking(move || RepositoryStore::open(&path))
            .await
            .map_err(|_| RepositoryError::StorageUnavailable)?
            .map_err(|_| RepositoryError::StorageUnavailable)?;
        Ok(Self::with_test_store(store))
    }

    pub async fn open_path(&self, path: &str) -> Result<Repository, RepositoryError> {
        let repository = self.read_path(path).await?;
        let catalog = self.catalog.clone();
        let opened = task::spawn_blocking(move || {
            catalog.save_opened(repository.into()).map(Repository::from)
        })
        .await
        .map_err(|_| RepositoryError::StorageUnavailable)?
        .map_err(|_| RepositoryError::StorageUnavailable)?;
        // A single permit is enough because the watcher reconciles the entire catalog.
        self.opened.notify_one();
        Ok(opened)
    }

    pub(crate) async fn repository_opened(&self) {
        self.opened.notified().await;
    }

    async fn read_path(&self, path: &str) -> Result<Repository, RepositoryError> {
        let path = path.trim();
        if path.is_empty() {
            return Err(RepositoryError::InvalidPath);
        }

        let requested_path = PathBuf::from(path);
        if !self.filesystem.is_directory(&requested_path).await? {
            return Err(RepositoryError::NotRepository);
        }
        let requested_path = self.filesystem.canonicalize(&requested_path).await?;

        let root = self.git.worktree_root(&requested_path).await?;
        let root = self.filesystem.canonicalize(&root).await?;

        let head = self.git.head_oid(&root).await.unwrap_or_default();
        let branch = self.git.current_branch(&root).await.unwrap_or_default();
        let detached = branch.is_none() && head.is_some();
        Ok(Repository {
            repo_id: stable_repo_id(&root),
            path: root.to_string_lossy().into_owned(),
            head,
            branch,
            detached,
            state: "normal".into(),
            is_favorite: false,
            last_accessed_at: now_ms(),
            availability: "available".into(),
        })
    }

    pub async fn initialize_path(&self, path: &str) -> Result<Repository, RepositoryError> {
        let path = path.trim();
        if path.is_empty() {
            return Err(RepositoryError::InvalidPath);
        }
        let path = PathBuf::from(path);
        if !self.filesystem.is_directory(&path).await? {
            return Err(RepositoryError::NotRepository);
        }
        if self.filesystem.entry_exists(&path.join(".git")).await {
            return Err(RepositoryError::AlreadyRepository);
        }
        let path = self.filesystem.canonicalize(&path).await?;
        if self.git.worktree_root(&path).await.is_ok() {
            return Err(RepositoryError::AlreadyRepository);
        }
        self.git.initialize(&path).await?;
        self.open_path(&path.to_string_lossy()).await
    }

    pub async fn get(&self, repo_id: &str) -> Result<Option<Repository>, RepositoryError> {
        let catalog = self.catalog.clone();
        let repo_id = repo_id.to_owned();
        let Some(repository) =
            task::spawn_blocking(move || catalog.mark_opened(&repo_id, now_ms()))
                .await
                .map_err(|_| RepositoryError::StorageUnavailable)?
                .map_err(|_| RepositoryError::StorageUnavailable)?
        else {
            return Ok(None);
        };
        let mut repository = Repository::from(repository);
        repository.availability = if self
            .filesystem
            .is_available(Path::new(&repository.path))
            .await
        {
            "available"
        } else {
            "missing"
        }
        .into();
        Ok(Some(repository))
    }

    pub async fn refresh_metadata(&self, repo_id: &str) -> Result<Repository, RepositoryError> {
        let catalog = self.catalog.clone();
        let repo_id = repo_id.to_owned();
        let repository = task::spawn_blocking(move || catalog.get(&repo_id))
            .await
            .map_err(|_| RepositoryError::StorageUnavailable)?
            .map_err(|_| RepositoryError::StorageUnavailable)?
            .ok_or(RepositoryError::RepositoryNotFound)?;
        let refreshed = self.read_path(&repository.path).await?;
        let catalog = self.catalog.clone();
        task::spawn_blocking(move || {
            catalog.refresh_existing(&repository.repo_id, refreshed.into())
        })
        .await
        .map_err(|_| RepositoryError::StorageUnavailable)??
        .map(Repository::from)
        .ok_or(RepositoryError::RepositoryNotFound)
    }

    pub async fn list(&self) -> Result<Vec<Repository>, RepositoryError> {
        let catalog = self.catalog.clone();
        let stored_repositories = task::spawn_blocking(move || catalog.list())
            .await
            .map_err(|_| RepositoryError::StorageUnavailable)?
            .map_err(|_| RepositoryError::StorageUnavailable)?;
        let mut repositories = stored_repositories
            .into_iter()
            .map(Repository::from)
            .collect::<Vec<_>>();
        for repository in &mut repositories {
            repository.availability = if self
                .filesystem
                .is_available(Path::new(&repository.path))
                .await
            {
                "available"
            } else {
                "missing"
            }
            .into();
        }
        Ok(repositories)
    }

    pub async fn set_favorite(
        &self,
        repo_id: String,
        favorite: bool,
    ) -> Result<Option<Repository>, RepositoryError> {
        let catalog = self.catalog.clone();
        task::spawn_blocking(move || {
            catalog
                .set_favorite(&repo_id, favorite)
                .map(|repository| repository.map(Repository::from))
        })
        .await
        .map_err(|_| RepositoryError::StorageUnavailable)?
        .map_err(|_| RepositoryError::StorageUnavailable)
    }

    pub async fn forget(&self, repo_id: String) -> Result<bool, RepositoryError> {
        let catalog = self.catalog.clone();
        task::spawn_blocking(move || catalog.forget(&repo_id))
            .await
            .map_err(|_| RepositoryError::StorageUnavailable)?
            .map_err(|_| RepositoryError::StorageUnavailable)
    }
}

#[cfg(test)]
impl RepositoryManager {
    fn with_test_store(store: RepositoryStore) -> Self {
        Self {
            opened: Default::default(),
            catalog: std::sync::Arc::new(store.clone()),
            git: std::sync::Arc::new(GitRepositoryAdapter),
            filesystem: std::sync::Arc::new(RepositoryFilesystemAdapter),
            test_store: Some(store),
        }
    }
}

#[cfg(test)]
impl Default for RepositoryManager {
    fn default() -> Self {
        Self::with_test_store(RepositoryStore::default())
    }
}

impl From<RepositoryRecord> for Repository {
    fn from(repository: RepositoryRecord) -> Self {
        Self {
            repo_id: repository.repo_id,
            path: repository.path,
            head: repository.head,
            branch: repository.branch,
            detached: repository.detached,
            state: repository.state,
            is_favorite: repository.is_favorite,
            last_accessed_at: repository.last_accessed_at,
            availability: repository.availability,
        }
    }
}

impl From<Repository> for RepositoryRecord {
    fn from(repository: Repository) -> Self {
        Self {
            repo_id: repository.repo_id,
            path: repository.path,
            head: repository.head,
            branch: repository.branch,
            detached: repository.detached,
            state: repository.state,
            is_favorite: repository.is_favorite,
            last_accessed_at: repository.last_accessed_at,
            availability: repository.availability,
        }
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

fn stable_repo_id(root: &Path) -> String {
    let normalized_path = root.to_string_lossy();
    #[cfg(windows)]
    let normalized_path = normalized_path.to_lowercase();

    let digest = Sha256::digest(normalized_path.as_bytes());
    let mut repo_id = String::with_capacity(69);
    repo_id.push_str("repo_");
    for byte in digest {
        let _ = write!(repo_id, "{byte:02x}");
    }
    repo_id
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        path::{Path, PathBuf},
        process::Command,
    };

    use crate::ports::git::RepositoryGitFuture;

    use super::*;

    struct GitFixture {
        directory: tempfile::TempDir,
        root: PathBuf,
    }

    impl GitFixture {
        fn new() -> Self {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().join("repo");
            fs::create_dir(&root).unwrap();
            git(&root, &["init", "--quiet"]);
            git(&root, &["config", "user.name", "GitCrest Test"]);
            git(
                &root,
                &["config", "user.email", "gitcrest-test@example.invalid"],
            );
            Self { directory, root }
        }

        fn commit(&self) {
            fs::write(self.root.join("README.md"), "fixture\n").unwrap();
            git(&self.root, &["add", "README.md"]);
            git(&self.root, &["commit", "--quiet", "-m", "fixture"]);
        }
    }

    struct FailingInitializeGit;

    struct ForgetOnReadGit {
        store: RepositoryStore,
        repo_id: String,
        inner: GitRepositoryAdapter,
    }

    impl RepositoryGitPort for ForgetOnReadGit {
        fn worktree_root<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, PathBuf> {
            // Deterministically forget after refresh read the catalog, before it saves metadata.
            self.store.forget(&self.repo_id).unwrap();
            self.inner.worktree_root(path)
        }

        fn head_oid<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, Option<String>> {
            self.inner.head_oid(path)
        }

        fn current_branch<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, Option<String>> {
            self.inner.current_branch(path)
        }

        fn common_dir<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, PathBuf> {
            self.inner.common_dir(path)
        }

        fn initialize<'a>(&'a self, path: &'a Path) -> RepositoryGitFuture<'a, ()> {
            self.inner.initialize(path)
        }
    }

    impl RepositoryGitPort for FailingInitializeGit {
        fn worktree_root<'a>(&'a self, _path: &'a Path) -> RepositoryGitFuture<'a, PathBuf> {
            Box::pin(async { Err(RepositoryError::InitializationFailed) })
        }

        fn head_oid<'a>(
            &'a self,
            _repository_path: &'a Path,
        ) -> RepositoryGitFuture<'a, Option<String>> {
            Box::pin(async { Err(RepositoryError::InitializationFailed) })
        }

        fn current_branch<'a>(
            &'a self,
            _repository_path: &'a Path,
        ) -> RepositoryGitFuture<'a, Option<String>> {
            Box::pin(async { Err(RepositoryError::InitializationFailed) })
        }

        fn common_dir<'a>(
            &'a self,
            _repository_path: &'a Path,
        ) -> RepositoryGitFuture<'a, PathBuf> {
            Box::pin(async { Err(RepositoryError::InitializationFailed) })
        }

        fn initialize<'a>(&'a self, _repository_path: &'a Path) -> RepositoryGitFuture<'a, ()> {
            Box::pin(async { Err(RepositoryError::InitializationFailed) })
        }
    }

    fn git(path: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    #[tokio::test]
    async fn metadata_refresh_cannot_reopen_an_entry_forgotten_during_the_read() {
        let fixture = GitFixture::new();
        let manager = RepositoryManager::default();
        let opened = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        let store = manager.store();
        let racing_manager = RepositoryManager::with_adapters(
            std::sync::Arc::new(store.clone()),
            std::sync::Arc::new(ForgetOnReadGit {
                store: store.clone(),
                repo_id: opened.repo_id.clone(),
                inner: GitRepositoryAdapter,
            }),
            std::sync::Arc::new(RepositoryFilesystemAdapter),
        );
        assert_eq!(
            racing_manager
                .refresh_metadata(&opened.repo_id)
                .await
                .unwrap_err(),
            RepositoryError::RepositoryNotFound
        );
        assert!(store.list().unwrap().is_empty());
        assert!(fixture.root.join(".git").exists());
        assert!(manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn metadata_refresh_keeps_favorites_and_recent_open_time() {
        let fixture = GitFixture::new();
        let manager = RepositoryManager::default();
        let opened = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        manager.store().mark_opened(&opened.repo_id, 1).unwrap();
        manager
            .set_favorite(opened.repo_id.clone(), true)
            .await
            .unwrap();
        fixture.commit();
        let refreshed = manager.refresh_metadata(&opened.repo_id).await.unwrap();
        assert!(refreshed.head.is_some());
        assert!(refreshed.is_favorite);
        assert_eq!(refreshed.last_accessed_at, 1);
    }

    #[tokio::test]
    async fn opens_normal_and_empty_repositories_with_stable_ids() {
        let fixture = GitFixture::new();
        fixture.commit();
        let manager = RepositoryManager::default();

        let opened = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        let reopened = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(opened.repo_id, reopened.repo_id);
        let accessed = manager.get(&opened.repo_id).await.unwrap().unwrap();
        assert!(accessed.last_accessed_at >= reopened.last_accessed_at);
        assert!(opened.repo_id.starts_with("repo_"));
        assert_eq!(
            Path::new(&opened.path),
            crate::storage::repository_paths::canonical_test_path(fixture.root.as_path())
        );
        assert!(opened.head.as_deref().is_some_and(|head| head.len() >= 40));
        assert!(opened.branch.is_some());
        assert!(!opened.detached);

        let empty = tempfile::tempdir().unwrap();
        git(empty.path(), &["init", "--quiet"]);
        let opened_empty = manager
            .open_path(empty.path().to_str().unwrap())
            .await
            .unwrap();
        assert!(opened_empty.head.is_none());
        assert!(opened_empty.branch.is_some());
        assert!(!opened_empty.detached);
    }

    #[tokio::test]
    async fn identifies_detached_head() {
        let fixture = GitFixture::new();
        fixture.commit();
        git(&fixture.root, &["checkout", "--quiet", "--detach"]);

        let repository = RepositoryManager::default()
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();

        assert!(repository.head.is_some());
        assert!(repository.branch.is_none());
        assert!(repository.detached);
    }

    #[tokio::test]
    async fn opens_a_git_worktree_from_its_git_file_path() {
        let fixture = GitFixture::new();
        fixture.commit();
        let worktree = fixture.directory.path().join("worktree");
        git(
            &fixture.root,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feature",
                worktree.to_str().unwrap(),
            ],
        );
        assert!(worktree.join(".git").is_file());

        let manager = RepositoryManager::default();
        let common_repository = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        let repository = manager.open_path(worktree.to_str().unwrap()).await.unwrap();
        assert_eq!(
            Path::new(&repository.path),
            crate::storage::repository_paths::canonical_test_path(worktree.as_path())
        );
        assert_eq!(repository.branch.as_deref(), Some("feature"));
        assert_ne!(
            repository.repo_id,
            stable_repo_id(Path::new(&common_repository.path))
        );
        let common_target = manager
            .target_reader()
            .task_target(&common_repository.repo_id)
            .await
            .unwrap();
        let worktree_target = manager
            .target_reader()
            .task_target(&repository.repo_id)
            .await
            .unwrap();
        assert_eq!(common_target.resource_key, worktree_target.resource_key);
    }

    #[tokio::test]
    async fn distinguishes_missing_paths_non_repositories_and_invalid_input() {
        let manager = RepositoryManager::default();
        let missing = tempfile::tempdir().unwrap().path().join("missing");
        assert_eq!(
            manager.open_path(missing.to_str().unwrap()).await,
            Err(RepositoryError::PathNotFound)
        );

        let plain_directory = tempfile::tempdir().unwrap();
        assert_eq!(
            manager
                .open_path(plain_directory.path().to_str().unwrap())
                .await,
            Err(RepositoryError::NotRepository)
        );
        assert_eq!(
            manager.open_path("   ").await,
            Err(RepositoryError::InvalidPath)
        );
    }

    #[tokio::test]
    async fn initializes_only_an_uninitialized_selected_folder() {
        let directory = tempfile::tempdir().unwrap();
        let new_folder = directory.path().join("new-project");
        fs::create_dir(&new_folder).unwrap();
        fs::write(new_folder.join("notes.txt"), "keep this file\n").unwrap();
        let manager = RepositoryManager::default();

        let repository = manager
            .initialize_path(new_folder.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(
            Path::new(&repository.path),
            crate::storage::repository_paths::canonical_test_path(new_folder.as_path())
        );
        assert_eq!(
            fs::read_to_string(new_folder.join("notes.txt")).unwrap(),
            "keep this file\n"
        );
        assert!(new_folder.join(".git").is_dir());
        assert_eq!(
            manager.initialize_path(new_folder.to_str().unwrap()).await,
            Err(RepositoryError::AlreadyRepository)
        );

        let nested_folder = new_folder.join("nested");
        fs::create_dir(&nested_folder).unwrap();
        assert_eq!(
            manager
                .initialize_path(nested_folder.to_str().unwrap())
                .await,
            Err(RepositoryError::AlreadyRepository)
        );
        assert!(!nested_folder.join(".git").exists());
    }

    #[tokio::test]
    async fn failed_git_initialization_keeps_folder_contents_and_does_not_register_repository() {
        let directory = tempfile::tempdir().unwrap();
        let project = directory.path().join("project");
        fs::create_dir(&project).unwrap();
        fs::write(project.join("README.md"), "keep this file\n").unwrap();
        let store =
            RepositoryStore::open(&directory.path().join("app-data/gitcrest.sqlite")).unwrap();
        let manager = RepositoryManager::with_adapters(
            std::sync::Arc::new(store),
            std::sync::Arc::new(FailingInitializeGit),
            std::sync::Arc::new(RepositoryFilesystemAdapter),
        );

        assert_eq!(
            manager.initialize_path(project.to_str().unwrap()).await,
            Err(RepositoryError::InitializationFailed)
        );
        assert_eq!(
            fs::read_to_string(project.join("README.md")).unwrap(),
            "keep this file\n"
        );
        assert!(!project.join(".git").exists());
        assert!(manager.list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn repository_list_marks_moved_paths_as_recoverable_missing_entries() {
        let directory = tempfile::tempdir().unwrap();
        let repo_path = directory.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init", "--quiet"]);
        let database = directory.path().join("app-data").join("gitcrest.sqlite");
        let manager = RepositoryManager::open_database(database).await.unwrap();
        let opened = manager
            .open_path(repo_path.to_str().unwrap())
            .await
            .unwrap();
        manager
            .set_favorite(opened.repo_id.clone(), true)
            .await
            .unwrap();
        fs::rename(&repo_path, directory.path().join("moved")).unwrap();

        let listed = manager.list().await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].availability, "missing");
        assert!(listed[0].is_favorite);
    }

    #[tokio::test]
    async fn full_status_snapshot_groups_changes_and_refreshes_external_git_edits() {
        let fixture = GitFixture::new();
        fixture.commit();
        fs::write(fixture.root.join("rename source.txt"), "rename me\n").unwrap();
        fs::write(fixture.root.join("deleted.txt"), "remove me\n").unwrap();
        git(&fixture.root, &["add", "."]);
        git(
            &fixture.root,
            &["commit", "--quiet", "-m", "add tracked fixtures"],
        );
        fs::write(fixture.root.join(".gitignore"), "ignored.log\n").unwrap();
        git(&fixture.root, &["add", ".gitignore"]);
        git(
            &fixture.root,
            &["commit", "--quiet", "-m", "ignore fixture"],
        );

        fs::write(fixture.root.join("README.md"), "staged version\n").unwrap();
        git(&fixture.root, &["add", "README.md"]);
        fs::write(
            fixture.root.join("README.md"),
            "staged version\nunstaged version\n",
        )
        .unwrap();
        git(
            &fixture.root,
            &["mv", "rename source.txt", "renamed file.txt"],
        );
        fs::remove_file(fixture.root.join("deleted.txt")).unwrap();
        fs::write(fixture.root.join("untracked file.txt"), "new\n").unwrap();
        fs::write(fixture.root.join("ignored.log"), "ignored\n").unwrap();

        let manager = RepositoryManager::default();
        let repository = manager
            .open_path(fixture.root.to_str().unwrap())
            .await
            .unwrap();
        let status_service = crate::features::status::StatusService::new(manager.clone());
        let snapshot = status_service.snapshot(&repository.repo_id).await.unwrap();
        let staged_and_unstaged = snapshot
            .files
            .iter()
            .find(|file| file.path == "README.md")
            .unwrap();
        assert!(staged_and_unstaged
            .categories
            .contains(&crate::domain::status::ChangeCategory::Staged));
        assert!(staged_and_unstaged
            .categories
            .contains(&crate::domain::status::ChangeCategory::Unstaged));
        assert!(snapshot.files.iter().any(|file| file.kind
            == crate::domain::status::ChangeKind::Renamed
            && file.original_path.as_deref() == Some("rename source.txt")));
        assert!(snapshot.files.iter().any(|file| file.kind
            == crate::domain::status::ChangeKind::Deleted
            && file.path == "deleted.txt"));
        assert!(snapshot.files.iter().any(|file| file.kind
            == crate::domain::status::ChangeKind::Untracked
            && file.path == "untracked file.txt"));
        assert!(snapshot.files.iter().any(|file| file.kind
            == crate::domain::status::ChangeKind::Ignored
            && file.path == "ignored.log"));

        fs::write(fixture.root.join("later.txt"), "external edit\n").unwrap();
        let refreshed = status_service.snapshot(&repository.repo_id).await.unwrap();
        assert!(refreshed.refreshed_at_ms >= snapshot.refreshed_at_ms);
        assert!(refreshed.files.iter().any(|file| file.path == "later.txt"));
    }

    #[tokio::test]
    async fn full_status_snapshot_reports_merge_conflicts() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("conflict-repo");
        fs::create_dir(&root).unwrap();
        git(&root, &["init", "--quiet"]);
        git(&root, &["config", "user.name", "GitCrest Test"]);
        git(
            &root,
            &["config", "user.email", "gitcrest-test@example.invalid"],
        );
        fs::write(root.join("conflict.txt"), "base\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "--quiet", "-m", "base"]);
        let base = git(&root, &["rev-parse", "HEAD"]);
        git(&root, &["checkout", "--quiet", "-b", "ours"]);
        fs::write(root.join("conflict.txt"), "ours\n").unwrap();
        git(&root, &["commit", "--quiet", "-am", "ours"]);
        git(&root, &["checkout", "--quiet", "-b", "theirs", &base]);
        fs::write(root.join("conflict.txt"), "theirs\n").unwrap();
        git(&root, &["commit", "--quiet", "-am", "theirs"]);
        git(&root, &["checkout", "--quiet", "ours"]);
        let conflict = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["merge", "theirs"])
            .output()
            .unwrap();
        assert!(!conflict.status.success());

        let manager = RepositoryManager::default();
        let repository = manager.open_path(root.to_str().unwrap()).await.unwrap();
        let snapshot = crate::features::status::StatusService::new(manager.clone())
            .snapshot(&repository.repo_id)
            .await
            .unwrap();
        let conflicted = snapshot
            .files
            .iter()
            .find(|file| file.path == "conflict.txt")
            .unwrap();
        assert_eq!(
            conflicted.kind,
            crate::domain::status::ChangeKind::Conflicted
        );
        assert_eq!(
            conflicted.categories,
            [crate::domain::status::ChangeCategory::Conflicted]
        );
    }
}
