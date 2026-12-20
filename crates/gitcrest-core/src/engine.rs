use std::{
    fmt,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;

use crate::{
    api::error::ApiError,
    bootstrap::{assemble_app_state, BootstrapOptions},
    domain::{
        diff::{DiffContext, DiffDocument, DiffScope},
        error::{DiffError, RepositoryError},
        status::StatusSnapshot,
        task::TaskSnapshot,
    },
    events::envelope::EventEnvelope,
    features::{
        branches::{self, BranchError, BranchSnapshot},
        commits::CommitRequest,
        diff,
        repositories::Repository,
    },
    refresh,
    state::AppState,
};

/// Configuration for starting an in-process `CoreEngine` (used by the native NSH + GPUI host).
#[derive(Clone, Debug)]
pub struct CoreEngineConfig {
    pub database_path: PathBuf,
    pub operation_creation_enabled: bool,
    pub start_watcher: bool,
}

impl CoreEngineConfig {
    pub fn new(database_path: PathBuf) -> Self {
        Self {
            database_path,
            operation_creation_enabled: false,
            start_watcher: true,
        }
    }
}

/// Capability-scoped window authority replacing HTTP bearer tokens in the single-process desktop app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WindowCapability {
    /// Main workspace window: full read/write repository, task, and settings authority.
    MainReadWrite,
    /// Standalone Diff window: strictly read-only and restricted to one `repo_id`.
    DiffReadOnly { repo_id: String },
    /// Standalone Conflict resolution window: restricted to a specific `{ repo_id, task_id }` session.
    ConflictSession { repo_id: String, task_id: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EngineError {
    Initialization(String),
    PermissionDenied(&'static str),
    Repository(RepositoryError),
    Branch(BranchError),
    Diff(DiffError),
    Api {
        status: u16,
        message: String,
    },
}

impl fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Initialization(msg) => write!(formatter, "Core initialization failed: {msg}"),
            Self::PermissionDenied(reason) => write!(formatter, "Permission denied: {reason}"),
            Self::Repository(err) => write!(formatter, "Repository error: {err:?}"),
            Self::Branch(err) => write!(formatter, "Branch error: {err:?}"),
            Self::Diff(err) => write!(formatter, "Diff error: {err:?}"),
            Self::Api { status, message } => write!(formatter, "Core error ({status}): {message}"),
        }
    }
}

impl std::error::Error for EngineError {}

impl From<RepositoryError> for EngineError {
    fn from(value: RepositoryError) -> Self {
        Self::Repository(value)
    }
}

impl From<BranchError> for EngineError {
    fn from(value: BranchError) -> Self {
        Self::Branch(value)
    }
}

impl From<DiffError> for EngineError {
    fn from(value: DiffError) -> Self {
        Self::Diff(value)
    }
}

impl From<ApiError> for EngineError {
    fn from(value: ApiError) -> Self {
        Self::Api {
            status: value.status.as_u16(),
            message: value.message,
        }
    }
}

/// Combined first-paint repository payload returned by `open_and_first_snapshot`.
#[derive(Clone, Debug)]
pub struct FirstRepoSnapshot {
    pub repository: Repository,
    pub status: StatusSnapshot,
    pub branches: BranchSnapshot,
}

/// In-process GitCrest core runtime with zero HTTP/Axum/TCP loopback overhead.
pub struct CoreEngine {
    state: AppState,
    watcher_shutdown: watch::Sender<bool>,
    watcher_task: Mutex<Option<JoinHandle<()>>>,
}

impl CoreEngine {
    pub async fn start(config: CoreEngineConfig) -> Result<Arc<Self>, EngineError> {
        let state = assemble_app_state(
            BootstrapOptions {
                database_path: config.database_path,
                operation_creation_enabled: config.operation_creation_enabled,
                write_token: "in-process".to_owned(),
                read_only_token: None,
                conflict_token: None,
            },
            None,
        )
        .await
        .map_err(|err| EngineError::Initialization(err.to_string()))?
        .ok_or_else(|| EngineError::Initialization("Core startup cancelled".to_owned()))?;

        let (watcher_shutdown, watcher_rx) = watch::channel(false);
        let watcher_task = if config.start_watcher {
            Some(tokio::spawn(refresh::run(
                state.repositories.clone(),
                state.status.clone(),
                state.events.clone(),
                watcher_rx,
            )))
        } else {
            None
        };

        Ok(Arc::new(Self {
            state,
            watcher_shutdown,
            watcher_task: Mutex::new(watcher_task),
        }))
    }

    /// Create a capability-scoped handle for a specific native window context.
    pub fn scoped(self: &Arc<Self>, capability: WindowCapability) -> ScopedCoreHandle {
        ScopedCoreHandle {
            engine: Arc::clone(self),
            capability,
        }
    }

    /// Subscribe to live domain events directly in-process (replaces WebSocket JSON frames).
    pub fn subscribe_events(&self) -> broadcast::Receiver<EventEnvelope> {
        self.state.events.subscribe()
    }

    /// Gracefully stop the background watcher and drain active Git worker tasks.
    pub async fn shutdown(&self) {
        let _ = self.watcher_shutdown.send(true);
        self.state.tasks.begin_shutdown().await;
        let watcher = self
            .watcher_task
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(mut handle) = watcher {
            if tokio::time::timeout(Duration::from_secs(5), &mut handle)
                .await
                .is_err()
            {
                handle.abort();
                let _ = handle.await;
            }
        }
        self.state.tasks.drain_workers(Duration::from_secs(5)).await;
    }
}

/// Capability-checked handle injected into each NSH/GPUI window.
#[derive(Clone)]
pub struct ScopedCoreHandle {
    engine: Arc<CoreEngine>,
    capability: WindowCapability,
}

impl ScopedCoreHandle {
    pub fn capability(&self) -> &WindowCapability {
        &self.capability
    }

    fn require_main_write(&self) -> Result<(), EngineError> {
        match self.capability {
            WindowCapability::MainReadWrite => Ok(()),
            WindowCapability::DiffReadOnly { .. } => Err(EngineError::PermissionDenied(
                "DiffReadOnly window cannot perform write operations",
            )),
            WindowCapability::ConflictSession { .. } => Err(EngineError::PermissionDenied(
                "ConflictSession window is restricted to its assigned conflict session",
            )),
        }
    }

    fn require_repo_read(&self, repo_id: &str) -> Result<(), EngineError> {
        match &self.capability {
            WindowCapability::MainReadWrite => Ok(()),
            WindowCapability::DiffReadOnly { repo_id: allowed }
            | WindowCapability::ConflictSession {
                repo_id: allowed, ..
            } => {
                if allowed == repo_id {
                    Ok(())
                } else {
                    Err(EngineError::PermissionDenied(
                        "Window capability does not grant access to this repository",
                    ))
                }
            }
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<EventEnvelope> {
        self.engine.subscribe_events()
    }

    pub async fn list_repositories(&self) -> Result<Vec<Repository>, EngineError> {
        self.require_main_write()?;
        Ok(self.engine.state.repositories.list().await?)
    }

    pub async fn open_repository(&self, path: &str) -> Result<Repository, EngineError> {
        self.require_main_write()?;
        Ok(self.engine.state.repositories.open_path(path).await?)
    }

    pub async fn remove_repository(&self, repo_id: &str) -> Result<bool, EngineError> {
        self.require_main_write()?;
        Ok(self
            .engine
            .state
            .repositories
            .forget(repo_id.to_owned())
            .await?)
    }

    pub async fn refresh_repository_metadata(
        &self,
        repo_id: &str,
    ) -> Result<Repository, EngineError> {
        self.require_repo_read(repo_id)?;
        Ok(self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?)
    }

    /// Fast full status snapshot without scanning gitignored trees (B-01).
    pub async fn status_snapshot_fast(
        &self,
        repo_id: &str,
        force_refresh: bool,
    ) -> Result<StatusSnapshot, EngineError> {
        self.require_repo_read(repo_id)?;
        let snapshot = if force_refresh {
            self.engine.state.status.snapshot_fast(repo_id).await?
        } else {
            self.engine
                .state
                .status
                .snapshot_fast_cached(repo_id)
                .await?
        };
        Ok(snapshot)
    }

    /// Path-scoped status snapshot using B-02 index-only rename reconciliation.
    pub async fn status_snapshot_paths(
        &self,
        repo_id: &str,
        paths: &[String],
    ) -> Result<StatusSnapshot, EngineError> {
        self.require_repo_read(repo_id)?;
        Ok(self
            .engine
            .state
            .status
            .snapshot_paths_cached(repo_id, paths)
            .await?)
    }

    /// On-demand ignored file listing for when the user expands the Ignored section.
    pub async fn status_snapshot_ignored(
        &self,
        repo_id: &str,
    ) -> Result<StatusSnapshot, EngineError> {
        self.require_repo_read(repo_id)?;
        Ok(self.engine.state.status.snapshot_ignored(repo_id).await?)
    }

    /// Two-stage fast branch listing (B-03): single `for-each-ref` + SQLite `branch_activity`,
    /// avoiding per-branch synchronous reflog disk reads on large repositories.
    pub async fn list_branches_fast(&self, repo_id: &str) -> Result<BranchSnapshot, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let metadata = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let mut snapshot = branches::read_branches_fast_with_favorites(
            repo_id.to_owned(),
            &target.repository_path,
            metadata.branch.as_deref(),
            metadata.detached,
            self.engine.state.branch_git.as_ref(),
            self.engine.state.branch_favorites.clone(),
        )
        .await?;
        let activity = self
            .engine
            .state
            .tasks
            .branch_activity(target.resource_key)
            .await;
        for branch in &mut snapshot.branches {
            branch.last_activity_at_ms = branch
                .last_activity_at_ms
                .into_iter()
                .chain(activity.get(&branch.full_name).copied())
                .max();
        }
        snapshot.branches.sort_by(|left, right| {
            right
                .last_activity_at_ms
                .cmp(&left.last_activity_at_ms)
                .then_with(|| left.name.cmp(&right.name))
        });
        Ok(snapshot)
    }

    /// Open a repository and concurrently load its fast first-paint status and branch snapshots.
    pub async fn open_and_first_snapshot(
        &self,
        path: &str,
    ) -> Result<FirstRepoSnapshot, EngineError> {
        self.require_main_write()?;
        let repository = self.open_repository(path).await?;
        let repo_id = repository.repo_id.clone();
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(&repo_id)
            .await?;
        let status_fut = self.engine.state.status.snapshot_fast_cached(&repo_id);
        let branches_fut = async {
            let mut snapshot = branches::read_branches_fast_with_favorites(
                repo_id.clone(),
                &target.repository_path,
                repository.branch.as_deref(),
                repository.detached,
                self.engine.state.branch_git.as_ref(),
                self.engine.state.branch_favorites.clone(),
            )
            .await?;
            let activity = self
                .engine
                .state
                .tasks
                .branch_activity(target.resource_key.clone())
                .await;
            for branch in &mut snapshot.branches {
                branch.last_activity_at_ms = branch
                    .last_activity_at_ms
                    .into_iter()
                    .chain(activity.get(&branch.full_name).copied())
                    .max();
            }
            snapshot.branches.sort_by(|left, right| {
                right
                    .last_activity_at_ms
                    .cmp(&left.last_activity_at_ms)
                    .then_with(|| left.name.cmp(&right.name))
            });
            Ok::<BranchSnapshot, EngineError>(snapshot)
        };
        let (status, branches) = tokio::join!(status_fut, branches_fut);
        Ok(FirstRepoSnapshot {
            repository,
            status: status?,
            branches: branches?,
        })
    }

    /// Read a file diff directly in-process (available to both Main and matching DiffReadOnly windows).
    pub async fn read_file_diff(
        &self,
        repo_id: &str,
        relative_path: &str,
        scope: DiffScope,
        context: DiffContext,
    ) -> Result<DiffDocument, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let snapshot = self
            .engine
            .state
            .status
            .snapshot_paths_cached(repo_id, &[relative_path.to_owned()])
            .await?;
        let file = snapshot
            .files
            .iter()
            .find(|file| file.path == relative_path)
            .ok_or(EngineError::Diff(DiffError::PathNotFound))?;
        Ok(diff::read_with_context(
            &self.engine.state.git_commands,
            self.engine.state.diff_worktree.as_ref(),
            repo_id.to_owned(),
            &target.repository_path,
            file,
            scope,
            context,
        )
        .await?)
    }

    /// Submit a commit (including single-task `SelectionCommitIntent` selective commits).
    pub async fn submit_commit(
        &self,
        repo_id: &str,
        request: CommitRequest,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        Ok(crate::features::commits::handlers::submit_commit_request(
            self.engine.state.clone(),
            repo_id.to_owned(),
            request,
        )
        .await?)
    }

    pub async fn list_tasks(&self) -> Result<Vec<TaskSnapshot>, EngineError> {
        self.require_main_write()?;
        Ok(self.engine.state.tasks.list().await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(root: &std::path::Path, args: &[&str]) {
        let mut command = Command::new("git");
        crate::git::process::apply_std_git_process_defaults(&mut command);
        let output = command.arg("-C").arg(root).args(args).output().unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[tokio::test]
    async fn core_engine_enforces_window_capabilities_and_opens_repository_in_process() {
        let dir = tempfile::tempdir().unwrap();
        let repo_root = dir.path().join("sample-repo");
        std::fs::create_dir(&repo_root).unwrap();
        git(&repo_root, &["init", "--quiet"]);
        git(&repo_root, &["config", "user.name", "Engine Test"]);
        git(&repo_root, &["config", "user.email", "engine@example.invalid"]);
        std::fs::write(repo_root.join(".gitignore"), "ignored_dir/\n").unwrap();
        std::fs::write(repo_root.join("README.md"), "hello\n").unwrap();
        git(&repo_root, &["add", "."]);
        git(&repo_root, &["commit", "--quiet", "-m", "init"]);

        std::fs::create_dir_all(repo_root.join("ignored_dir")).unwrap();
        std::fs::write(repo_root.join("ignored_dir/cache.bin"), "ignored\n").unwrap();
        std::fs::write(repo_root.join("README.md"), "hello updated\n").unwrap();

        let db_path = dir.path().join("gitcrest.sqlite");
        let engine = CoreEngine::start(CoreEngineConfig {
            database_path: db_path,
            operation_creation_enabled: false,
            start_watcher: false,
        })
        .await
        .unwrap();

        let main = engine.scoped(WindowCapability::MainReadWrite);
        let first = main
            .open_and_first_snapshot(repo_root.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(first.status.files.len(), 1);
        assert_eq!(first.status.files[0].path, "README.md");
        assert!(first.status.files.iter().all(|f| !f.is_ignored()));

        let ignored = main
            .status_snapshot_ignored(&first.repository.repo_id)
            .await
            .unwrap();
        assert!(ignored
            .files
            .iter()
            .any(|f| f.path.starts_with("ignored_dir")));

        // Capability isolation: DiffReadOnly can read its own repo but cannot write or read other repos.
        let diff_win = engine.scoped(WindowCapability::DiffReadOnly {
            repo_id: first.repository.repo_id.clone(),
        });
        assert!(diff_win
            .status_snapshot_fast(&first.repository.repo_id, false)
            .await
            .is_ok());
        assert!(matches!(
            diff_win.status_snapshot_fast("other-repo", false).await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            diff_win.open_repository(repo_root.to_str().unwrap()).await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(diff_win
            .read_file_diff(
                &first.repository.repo_id,
                "README.md",
                DiffScope::WorkingTree,
                DiffContext::Hunks,
            )
            .await
            .is_ok());

        engine.shutdown().await;
    }
}
