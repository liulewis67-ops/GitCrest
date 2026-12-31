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
    api::workflow::WorkflowActionDto,
    bootstrap::{assemble_app_state, BootstrapOptions},
    domain::{
        diff::{DiffContext, DiffDocument, DiffScope},
        error::{ConflictError, DiffError, RepositoryError},
        remote::PushTags,
        status::{ChangeCategory, StatusSnapshot},
        task::{TaskSnapshot, TaskStatus},
    },
    events::envelope::EventEnvelope,
    features::{
        branches::{
            self,
            dto::{
                AddWorktreeRequest, BranchFavoriteRequest, CreateBranchRequest,
                DeleteBranchRequest, RemoveWorktreeRequest, SwitchBranchRequest, WorktreeInfo,
            },
            BranchError, BranchSnapshot,
        },
        commits::CommitRequest,
        compare::{
            self,
            dto::{CompareMode, CompareQuery, CompareResult},
        },
        diff::{
            self,
            images::{self, ImageQuery, ImageScope, ImageSide},
        },
        history::{
            self, BlameDocument, CommitDetail, CommitPage, CommitPatch, HistoryError,
            HistoryFilters, RefSnapshot,
        },
        ignore::{
            self,
            dto::{IgnoreMode, IgnoreRule, IgnoreTarget},
        },
        reflog::{self, dto::ReflogPage},
        remotes::{
            self,
            dto::{FetchRequest, PullRequest, PushRequest},
            pull::PullStrategy,
            push,
        },
        repositories::Repository,
        settings,
        shelves::{
            self,
            dto::{ShelfCreateRequest, ShelfDiffScope, ShelfSelectionRequest},
        },
        staging::{
            self, DiscardPatchRequest, StagingDiffScope, StagingDiffSelection, StagingPatchAction,
            StagingPatchRequest, StagingRequest,
        },
        submodules::{
            self,
            dto::{SubmoduleEntry, SubmoduleUpdateRequest},
        },
        tags::{
            dto::{CreatedTag, TagPage},
            listing as tag_listing, management as tag_management,
            service::{self as tag_service, CreateTagRequest},
        },
        workflows::{
            self,
            conflicts::{self, ConflictFile, ReadConflictCommand},
            dto::{ResetRequest, WorkflowRequest},
            reset::ResetMode,
        },
    },
    refresh,
    state::AppState,
};

#[path = "engine_phase4.rs"]
mod phase4;

pub use phase4::*;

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
    History(HistoryError),
    Conflict(ConflictError),
    Api { status: u16, message: String },
}

impl fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Initialization(msg) => write!(formatter, "Core initialization failed: {msg}"),
            Self::PermissionDenied(reason) => write!(formatter, "Permission denied: {reason}"),
            Self::Repository(err) => write!(formatter, "Repository error: {err:?}"),
            Self::Branch(err) => write!(formatter, "Branch error: {err:?}"),
            Self::Diff(err) => write!(formatter, "Diff error: {err:?}"),
            Self::History(err) => write!(formatter, "History error: {err:?}"),
            Self::Conflict(err) => write!(formatter, "Conflict error: {err:?}"),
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

impl From<HistoryError> for EngineError {
    fn from(value: HistoryError) -> Self {
        Self::History(value)
    }
}

impl From<ConflictError> for EngineError {
    fn from(value: ConflictError) -> Self {
        Self::Conflict(value)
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

/// Old and new image bytes for visual image diff comparison.
#[derive(Clone, Debug)]
pub struct ImageDiffPair {
    pub path: String,
    pub media_type: String,
    pub old_bytes: Option<Vec<u8>>,
    pub new_bytes: Option<Vec<u8>>,
}

/// Result of in-process AI (or smart local heuristic) commit message generation.
#[derive(Clone, Debug)]
pub struct CommitMessageSuggestion {
    pub text: String,
    pub source: String,
    pub model: String,
    pub file_count: usize,
}

/// In-process GitCrest core runtime with zero HTTP/Axum/TCP loopback overhead.
pub struct CoreEngine {
    state: AppState,
    // Keep only the parent of the most recently inspected commit. The NSH
    // inspector immediately requests a patch through a new scoped handle.
    inspected_commit: Mutex<Option<InspectedCommit>>,
    watcher_shutdown: watch::Sender<bool>,
    watcher_task: Mutex<Option<JoinHandle<()>>>,
}

struct InspectedCommit {
    repo_id: String,
    path: PathBuf,
    oid: String,
    first_parent: Option<String>,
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
            inspected_commit: Mutex::new(None),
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

    /// Once the host has committed to closing its last window, prevent new writes
    /// from racing a restart. A busy Git or pipeline worker leaves admission open.
    pub fn prepare_update_restart(&self) -> bool {
        self.state.tasks.close_admission_if_idle()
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

    fn require_conflict_session(&self, repo_id: &str, task_id: &str) -> Result<(), EngineError> {
        match &self.capability {
            WindowCapability::MainReadWrite => Ok(()),
            WindowCapability::ConflictSession {
                repo_id: allowed_repo,
                task_id: allowed_task,
            } if allowed_repo == repo_id && allowed_task == task_id => Ok(()),
            WindowCapability::ConflictSession { .. } => Err(EngineError::PermissionDenied(
                "ConflictSession window does not match this repository/task session",
            )),
            WindowCapability::DiffReadOnly { .. } => Err(EngineError::PermissionDenied(
                "DiffReadOnly window cannot access conflict resolution sessions",
            )),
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

    pub async fn initialize_repository(&self, path: &str) -> Result<Repository, EngineError> {
        self.require_main_write()?;
        Ok(self.engine.state.repositories.initialize_path(path).await?)
    }

    pub async fn set_repository_favorite(
        &self,
        repo_id: &str,
        favorite: bool,
    ) -> Result<Option<Repository>, EngineError> {
        self.require_main_write()?;
        Ok(self
            .engine
            .state
            .repositories
            .set_favorite(repo_id.to_owned(), favorite)
            .await?)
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

    /// Submit a staging operation (stage/unstage single file, path batch, or all).
    pub async fn submit_staging(
        &self,
        repo_id: &str,
        request: StagingRequest,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        Ok(crate::features::staging::handlers::submit_staging_request(
            self.engine.state.clone(),
            repo_id.to_owned(),
            request,
        )
        .await?)
    }

    /// Read an indexed commit history page directly in-process (backed by SQLite FTS when filtering).
    pub async fn list_commit_history(
        &self,
        repo_id: &str,
        offset: usize,
        limit: usize,
        filters: &HistoryFilters,
    ) -> Result<CommitPage, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .history_target(repo_id)
            .await?;
        Ok(history::read_page_indexed(
            repo_id.to_owned(),
            &target.repository_path,
            offset,
            limit.clamp(1, 500),
            target.head.as_deref(),
            filters,
            self.engine.state.history_search_index.clone(),
        )
        .await?)
    }

    /// Read full commit detail (message + changed file stats) for a single commit OID.
    pub async fn read_commit_detail(
        &self,
        repo_id: &str,
        oid: &str,
    ) -> Result<CommitDetail, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        self.inspect_at(repo_id, target.repository_path, oid).await
    }

    async fn inspect_at(
        &self,
        repo_id: &str,
        path: PathBuf,
        oid: &str,
    ) -> Result<CommitDetail, EngineError> {
        let detail = history::read_commit(repo_id.to_owned(), &path, oid).await?;
        *self
            .engine
            .inspected_commit
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(InspectedCommit {
            repo_id: repo_id.to_owned(),
            path,
            oid: detail.oid.clone(),
            first_parent: detail.parents.first().cloned(),
        });
        Ok(detail)
    }

    /// Read lightweight refs snapshot (HEAD, branches, tags) for commit graph decoration.
    pub async fn read_refs(&self, repo_id: &str) -> Result<RefSnapshot, EngineError> {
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
        Ok(history::read_refs(
            repo_id.to_owned(),
            &target.repository_path,
            metadata.head,
            metadata.branch,
            metadata.detached,
        )
        .await?)
    }

    /// Read a 3-way conflict file for a waiting workflow task (capability-scoped to `ConflictSession` or `MainReadWrite`).
    pub async fn read_conflict_file(
        &self,
        repo_id: &str,
        task_id: &str,
        relative_path: &str,
    ) -> Result<ConflictFile, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        conflicts::validate_relative_path(relative_path)?;
        let task = self
            .engine
            .state
            .tasks
            .get(task_id)
            .await
            .ok_or_else(|| EngineError::Api {
                status: 404,
                message: "The workflow task is no longer available.".to_owned(),
            })?;
        let Some(_task_operation) =
            crate::features::workflows::recovery::workflow_operation_for_task(&task.operation)
        else {
            return Err(EngineError::Api {
                status: 409,
                message: "Conflict review requires a merge, cherry-pick, or revert task."
                    .to_owned(),
            });
        };
        if task.repo_id.as_deref() != Some(repo_id) || task.status != TaskStatus::WaitingForInput {
            return Err(EngineError::Api {
                status: 409,
                message: "Conflict review requires a waiting workflow task for this repository."
                    .to_owned(),
            });
        }
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let preview = crate::features::workflows::recovery::read_task_recovery_preflight(
            &self.engine.state.git_commands,
            repo_id,
            task_id,
            &task.operation,
            &target.repository_path,
        )
        .await?;
        if !crate::features::workflows::recovery::task_matches_operation(
            &task.operation,
            preview.operation,
        ) || !preview.conflicted_paths.iter().any(|p| p == relative_path)
        {
            return Err(EngineError::Conflict(ConflictError::NotConflicted));
        }
        Ok(conflicts::read_file(
            &self.engine.state.git_commands,
            self.engine.state.conflict_worktree.as_ref(),
            &target.repository_path,
            ReadConflictCommand {
                repo_id: repo_id.to_owned(),
                task_id: task_id.to_owned(),
                operation: preview.operation,
                head_oid: preview.head_oid,
                relative_path: relative_path.to_owned(),
            },
        )
        .await?)
    }

    pub async fn list_tasks(&self) -> Result<Vec<TaskSnapshot>, EngineError> {
        self.require_main_write()?;
        let _ =
            crate::features::workflows::recovery::reconcile_stale_waiting_tasks(&self.engine.state)
                .await;
        Ok(self.engine.state.tasks.list().await)
    }

    pub async fn get_task(&self, task_id: &str) -> Result<Option<TaskSnapshot>, EngineError> {
        match &self.capability {
            WindowCapability::MainReadWrite => Ok(self.engine.state.tasks.get(task_id).await),
            WindowCapability::ConflictSession {
                task_id: allowed_task,
                ..
            } if allowed_task == task_id => Ok(self.engine.state.tasks.get(task_id).await),
            _ => Err(EngineError::PermissionDenied(
                "Window capability does not grant access to this task",
            )),
        }
    }

    // -------------------------------------------------------------------------
    // Phase 3: Diff / Image / Blame / Patch (allowed for MainReadWrite & DiffReadOnly)
    // -------------------------------------------------------------------------

    /// Read a commit file diff directly in-process (allowed for Main and DiffReadOnly windows).
    pub async fn read_commit_file_diff(
        &self,
        repo_id: &str,
        oid: &str,
        relative_path: &str,
        context: DiffContext,
    ) -> Result<DiffDocument, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        // Check the capability and resolve the current repository first. Only
        // reuse a parent read by the core, never one supplied by the UI.
        // Some(None) is a cached root commit. Release the lock before Git I/O.
        let cached = self
            .engine
            .inspected_commit
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|entry| {
                entry.repo_id == repo_id && entry.path == target.repository_path && entry.oid == oid
            })
            .map(|entry| entry.first_parent.clone());
        let parent = match cached {
            Some(parent) => parent,
            None => self
                .inspect_at(repo_id, target.repository_path.clone(), oid)
                .await?
                .parents
                .into_iter()
                .next(),
        };
        Ok(diff::read_commit_file(
            &self.engine.state.git_commands,
            repo_id.to_owned(),
            &target.repository_path,
            oid,
            parent.as_deref(),
            relative_path,
            context,
        )
        .await?)
    }

    /// Read a range file diff (`from_oid..to_oid` or `from_oid..WORKTREE`) in-process.
    pub async fn read_range_file_diff(
        &self,
        repo_id: &str,
        from_oid: &str,
        to_oid: Option<&str>,
        relative_path: &str,
        context: DiffContext,
    ) -> Result<DiffDocument, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        Ok(diff::read_range_file(
            &self.engine.state.git_commands,
            repo_id.to_owned(),
            &target.repository_path,
            from_oid,
            to_oid,
            relative_path,
            context,
        )
        .await?)
    }

    /// Read old & new image bytes for side-by-side / swipe / onion-skin image diffing.
    pub async fn read_image_diff(
        &self,
        repo_id: &str,
        relative_path: &str,
        scope: DiffScope,
        commit_oid: Option<&str>,
        original_path: Option<&str>,
    ) -> Result<ImageDiffPair, EngineError> {
        self.require_repo_read(repo_id)?;
        let media = images::media_type(relative_path)
            .ok_or(EngineError::Diff(DiffError::InvalidPath))?
            .to_owned();
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let image_scope = match scope {
            DiffScope::WorkingTree => ImageScope::WorkingTree,
            DiffScope::Index => ImageScope::Index,
            DiffScope::Commit => ImageScope::Commit,
        };
        let old_query = ImageQuery {
            path: relative_path.to_owned(),
            scope: image_scope,
            side: ImageSide::Old,
            commit_oid: commit_oid.map(str::to_owned),
            original_path: original_path.map(str::to_owned),
        };
        let new_query = ImageQuery {
            path: relative_path.to_owned(),
            scope: image_scope,
            side: ImageSide::New,
            commit_oid: commit_oid.map(str::to_owned),
            original_path: original_path.map(str::to_owned),
        };
        let (old_res, new_res) = tokio::join!(
            images::read_image(&target.repository_path, &old_query),
            images::read_image(&target.repository_path, &new_query),
        );
        Ok(ImageDiffPair {
            path: relative_path.to_owned(),
            media_type: media,
            old_bytes: old_res.ok().map(|(bytes, _)| bytes),
            new_bytes: new_res.ok().map(|(bytes, _)| bytes),
        })
    }

    /// Read line-by-line Git blame annotations for a file (allowed for Main and DiffReadOnly).
    pub async fn read_file_blame(
        &self,
        repo_id: &str,
        relative_path: &str,
        revision: Option<&str>,
    ) -> Result<BlameDocument, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        Ok(history::read_blame(
            repo_id.to_owned(),
            &target.repository_path,
            relative_path,
            revision,
        )
        .await?)
    }

    /// Generate a Git format-patch / unified patch for a commit.
    pub async fn read_commit_patch(
        &self,
        repo_id: &str,
        oid: &str,
        parent: Option<u32>,
    ) -> Result<CommitPatch, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        Ok(
            history::read_commit_patch(repo_id.to_owned(), &target.repository_path, oid, parent)
                .await?,
        )
    }

    // -------------------------------------------------------------------------
    // Phase 3: Changes, Discard, Partial Staging, Ignore, Shelve, AI Assistant
    // -------------------------------------------------------------------------

    /// Stage or unstage specific hunk/row selections for interactive line staging.
    pub async fn stage_diff_patch(
        &self,
        repo_id: &str,
        path: &str,
        scope: DiffScope,
        hunk_rows: Vec<(usize, Option<usize>)>,
        unstage: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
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
            .snapshot_paths_cached(repo_id, &[path.to_owned()])
            .await?;
        let file = snapshot
            .files
            .iter()
            .find(|f| f.path == path)
            .ok_or(EngineError::Diff(DiffError::PathNotFound))?;
        let current = diff::read_with_patch(
            &self.engine.state.git_commands,
            self.engine.state.diff_worktree.as_ref(),
            repo_id.to_owned(),
            &target.repository_path,
            file,
            scope,
        )
        .await?;
        let selections = hunk_rows
            .into_iter()
            .map(|(hunk_index, row_index)| StagingDiffSelection {
                hunk_index,
                row_index,
                side: None,
            })
            .collect();
        let req = StagingPatchRequest {
            action: if unstage {
                StagingPatchAction::Unstage
            } else {
                StagingPatchAction::Stage
            },
            path: path.to_owned(),
            scope: match scope {
                DiffScope::Index => StagingDiffScope::Index,
                DiffScope::WorkingTree | DiffScope::Commit => StagingDiffScope::WorkingTree,
            },
            revision: current.document.revision,
            selections,
        };
        let (_, axum::Json(task)) = staging::handlers::stage_repository_patch(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    /// Discard working-tree changes for a tracked file (all hunks) or remove an untracked file inside the repo.
    pub async fn discard_file_changes(
        &self,
        repo_id: &str,
        path: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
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
            .snapshot_paths_cached(repo_id, &[path.to_owned()])
            .await?;
        let file = snapshot
            .files
            .iter()
            .find(|f| f.path == path)
            .ok_or(EngineError::Diff(DiffError::PathNotFound))?;

        if file.categories.contains(&ChangeCategory::Untracked)
            && !file.categories.contains(&ChangeCategory::Staged)
            && !file.categories.contains(&ChangeCategory::Unstaged)
        {
            // Safely delete untracked file inside repository root (verify canonical ancestor containment
            // so intermediate symlinks/junctions cannot escape the repository root).
            let rel = std::path::Path::new(path);
            if rel.is_absolute()
                || rel
                    .components()
                    .any(|c| !matches!(c, std::path::Component::Normal(_)))
            {
                return Err(EngineError::Diff(DiffError::InvalidPath));
            }
            let repo_root_canonical = tokio::fs::canonicalize(&target.repository_path)
                .await
                .map_err(|_| EngineError::Diff(DiffError::InvalidPath))?;
            let full_path = target.repository_path.join(rel);
            let parent = full_path
                .parent()
                .ok_or(EngineError::Diff(DiffError::InvalidPath))?;
            let parent_canonical = tokio::fs::canonicalize(parent)
                .await
                .map_err(|_| EngineError::Diff(DiffError::InvalidPath))?;
            if !parent_canonical.starts_with(&repo_root_canonical) {
                return Err(EngineError::Diff(DiffError::InvalidPath));
            }
            let status_service = self.engine.state.status.clone();
            let task_repo_id = repo_id.to_owned();
            let task = self
                .engine
                .state
                .tasks
                .submit(
                    Some(repo_id.to_owned()),
                    None,
                    target.resource_key,
                    "discardUntracked",
                    move |_| async move {
                        if let Ok(meta) = tokio::fs::symlink_metadata(&full_path).await {
                            let file_type = meta.file_type();
                            if file_type.is_symlink() {
                                // Remove symlink/junction link itself without traversing into target.
                                if tokio::fs::remove_file(&full_path).await.is_err() {
                                    tokio::fs::remove_dir(&full_path).await.map_err(|e| {
                                        crate::execution::TaskFailure::Failed(format!(
                                            "Failed to remove untracked symlink: {e}"
                                        ))
                                    })?;
                                }
                            } else if meta.is_dir() {
                                tokio::fs::remove_dir_all(&full_path).await.map_err(|e| {
                                    crate::execution::TaskFailure::Failed(format!(
                                        "Failed to remove untracked folder: {e}"
                                    ))
                                })?;
                            } else {
                                tokio::fs::remove_file(&full_path).await.map_err(|e| {
                                    crate::execution::TaskFailure::Failed(format!(
                                        "Failed to remove untracked file: {e}"
                                    ))
                                })?;
                            }
                        }
                        status_service.invalidate(&task_repo_id);
                        Ok(None)
                    },
                )
                .await
                .map_err(ApiError::task_submit)?;
            return Ok(task);
        }

        let current = diff::read_with_patch(
            &self.engine.state.git_commands,
            self.engine.state.diff_worktree.as_ref(),
            repo_id.to_owned(),
            &target.repository_path,
            file,
            DiffScope::WorkingTree,
        )
        .await?;
        let selections: Vec<StagingDiffSelection> = (0..current.document.hunks.len())
            .map(|hunk_index| StagingDiffSelection {
                hunk_index,
                row_index: None,
                side: None,
            })
            .collect();
        if selections.is_empty() {
            if !file.categories.contains(&ChangeCategory::Unstaged) {
                return Err(EngineError::Api {
                    status: 400,
                    message: "No working-tree changes available to discard for this file."
                        .to_owned(),
                });
            }
            // Binary, mode-only (`chmod`), or empty tracked file change: restore via Git directly.
            let git_commands = self.engine.state.git_commands.clone();
            let status_service = self.engine.state.status.clone();
            let repo_path = target.repository_path.clone();
            let rel_path = path.to_owned();
            let task_repo_id = repo_id.to_owned();
            let task = self
                .engine
                .state
                .tasks
                .submit(
                    Some(repo_id.to_owned()),
                    None,
                    target.resource_key,
                    "discard",
                    move |context| async move {
                        git_commands
                            .restore_worktree_path(&repo_path, &rel_path, context)
                            .await?;
                        status_service.invalidate(&task_repo_id);
                        Ok(None)
                    },
                )
                .await
                .map_err(ApiError::task_submit)?;
            return Ok(task);
        }
        let req = DiscardPatchRequest {
            path: path.to_owned(),
            revision: current.document.revision,
            selections,
            confirm_discard: true,
        };
        let (_, axum::Json(task)) = staging::handlers::discard_repository_patch(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    /// Undo the most recent staging, discard, or shelf operation.
    pub async fn undo_recent_operation(&self, repo_id: &str) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = staging::handlers::undo_recent_operation(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
        )
        .await?;
        Ok(task)
    }

    /// Preview an ignore rule line for `.gitignore` or `.git/info/exclude`.
    pub async fn preview_ignore_rule(
        &self,
        repo_id: &str,
        path: &str,
        mode: IgnoreMode,
        target: IgnoreTarget,
    ) -> Result<IgnoreRule, EngineError> {
        self.require_repo_read(repo_id)?;
        let line = ignore::service::build_line(path, mode).map_err(|e| EngineError::Api {
            status: 400,
            message: format!("Invalid ignore rule: {e:?}"),
        })?;
        let repo_target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let (file, name) = ignore::service::target_file(&repo_target.repository_path, target)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not resolve ignore target: {e:?}"),
            })?;
        let already_present = ignore::service::is_present(&file, &line)
            .await
            .unwrap_or(false);
        Ok(IgnoreRule {
            repo_id: repo_id.to_owned(),
            line,
            file: name.to_owned(),
            already_present,
        })
    }

    /// Append an ignore rule to `.gitignore` or `.git/info/exclude` and invalidate status cache.
    pub async fn add_ignore_rule(
        &self,
        repo_id: &str,
        path: &str,
        mode: IgnoreMode,
        target: IgnoreTarget,
    ) -> Result<IgnoreRule, EngineError> {
        self.require_main_write()?;
        let rule = self
            .preview_ignore_rule(repo_id, path, mode, target)
            .await?;
        let repo_target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let (file, _) = ignore::service::target_file(&repo_target.repository_path, target)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not resolve ignore target: {e:?}"),
            })?;
        ignore::service::append_line(&file, &rule.line)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not write ignore rule: {e:?}"),
            })?;
        self.engine.state.status.invalidate(repo_id);
        Ok(rule)
    }

    /// Quickly shelve one or more working-tree changed files into GitCrest's shelf store.
    pub async fn quick_shelve_paths(
        &self,
        repo_id: &str,
        name: &str,
        paths: Vec<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let repo = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let snapshot = self
            .engine
            .state
            .status
            .snapshot_fast_cached(repo_id)
            .await?;
        let mut seen_paths = std::collections::HashSet::new();
        let mut items = Vec::new();
        let mut chosen_scope: Option<DiffScope> = None;
        for rel in paths {
            if !seen_paths.insert(rel.clone()) {
                continue;
            }
            let Some(file) = snapshot.files.iter().find(|f| f.path == rel) else {
                continue;
            };
            let scope = if file.categories.contains(&ChangeCategory::Unstaged) {
                DiffScope::WorkingTree
            } else if file.categories.contains(&ChangeCategory::Staged) {
                DiffScope::Index
            } else {
                continue;
            };
            if let Some(prev) = chosen_scope {
                if prev != scope {
                    return Err(EngineError::Api {
                        status: 400,
                        message: "Selected files mix staged-only and unstaged changes. Shelve staged and working-tree files separately so no edits are skipped.".to_owned(),
                    });
                }
            } else {
                chosen_scope = Some(scope);
            }
            if let Ok(read) = diff::read_with_patch(
                &self.engine.state.git_commands,
                self.engine.state.diff_worktree.as_ref(),
                repo_id.to_owned(),
                &target.repository_path,
                file,
                scope,
            )
            .await
            {
                items.push(ShelfSelectionRequest {
                    path: rel,
                    scope: match scope {
                        DiffScope::Index => ShelfDiffScope::Index,
                        DiffScope::WorkingTree | DiffScope::Commit => ShelfDiffScope::WorkingTree,
                    },
                    revision: read.document.revision,
                    selections: Vec::new(),
                });
            }
        }
        if items.is_empty() {
            return Err(EngineError::Api {
                status: 400,
                message: "No tracked diff changes available to shelve.".to_owned(),
            });
        }
        let req = ShelfCreateRequest {
            name: if name.trim().is_empty() {
                "Quick Shelf".to_owned()
            } else {
                name.trim().to_owned()
            },
            description: String::new(),
            expected_head_oid: repo.head,
            items,
        };
        let (_, axum::Json(task)) = shelves::handlers::create_repository_shelf(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    /// Generate a commit message or change summary using the configured AI provider (or local diff heuristic fallback).
    pub async fn generate_commit_message(
        &self,
        repo_id: &str,
        paths: Vec<String>,
        summary_mode: bool,
    ) -> Result<CommitMessageSuggestion, EngineError> {
        self.require_repo_read(repo_id)?;
        let snapshot = self
            .engine
            .state
            .status
            .snapshot_fast_cached(repo_id)
            .await?;
        let target_paths: Vec<String> = if !paths.is_empty() {
            paths
        } else {
            snapshot
                .files
                .iter()
                .filter(|f| !f.categories.contains(&ChangeCategory::Conflicted))
                .take(20)
                .map(|f| f.path.clone())
                .collect()
        };
        if target_paths.is_empty() {
            return Err(EngineError::Api {
                status: 400,
                message: "Select or stage at least one file before generating a commit message."
                    .to_owned(),
            });
        }

        // Build compact diff summary for AI or local fallback.
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let mut diff_excerpt = String::new();
        let mut added = 0usize;
        let mut removed = 0usize;
        for rel in target_paths.iter().take(12) {
            if let Some(file) = snapshot.files.iter().find(|f| &f.path == rel) {
                let scope = if file.categories.contains(&ChangeCategory::Staged) {
                    DiffScope::Index
                } else {
                    DiffScope::WorkingTree
                };
                if let Ok(doc) = diff::read_with_context(
                    &self.engine.state.git_commands,
                    self.engine.state.diff_worktree.as_ref(),
                    repo_id.to_owned(),
                    &target.repository_path,
                    file,
                    scope,
                    DiffContext::Hunks,
                )
                .await
                {
                    diff_excerpt.push_str(&format!("File: {rel}\n"));
                    for hunk in doc.hunks.iter().take(4) {
                        for row in hunk.rows.iter().take(24) {
                            if row.kind == crate::domain::diff::DiffRowKind::Change {
                                if let Some(ref old) = row.old_text {
                                    removed += 1;
                                    if diff_excerpt.len() < 6000 {
                                        diff_excerpt.push_str(&format!("-{old}\n"));
                                    }
                                }
                                if let Some(ref new) = row.new_text {
                                    added += 1;
                                    if diff_excerpt.len() < 6000 {
                                        diff_excerpt.push_str(&format!("+{new}\n"));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Try configured AI provider first if available.
        if let Ok(provider) = settings::load_ai_provider(&self.engine.state).await {
            let prompt = if summary_mode {
                format!(
                    "Summarize these Git changes in 3 concise bullet points (plain text):\n\n{diff_excerpt}"
                )
            } else {
                format!(
                    "Write a concise Conventional Commit message (subject + optional short body, no markdown fences) for:\n\n{diff_excerpt}"
                )
            };
            if let Ok(reply) = settings::request_provider(&provider, &prompt).await {
                let trimmed = reply.trim().to_owned();
                if !trimmed.is_empty() {
                    return Ok(CommitMessageSuggestion {
                        text: trimmed,
                        source: "ai".to_owned(),
                        model: provider.model,
                        file_count: target_paths.len(),
                    });
                }
            }
        }

        // Fast zero-network local smart heuristic fallback when no AI provider is configured.
        let scope_hint = target_paths
            .first()
            .and_then(|p| p.split('/').find(|seg| *seg != "src" && *seg != "crates"))
            .unwrap_or("workspace");
        let all_docs = target_paths
            .iter()
            .all(|p| p.ends_with(".md") || p.starts_with("doc/"));
        let all_tests = target_paths
            .iter()
            .all(|p| p.contains("test") || p.contains("spec"));
        let prefix = if all_docs {
            "docs"
        } else if all_tests {
            "test"
        } else if added > removed * 2 {
            "feat"
        } else {
            "refactor"
        };
        let file_preview = target_paths
            .iter()
            .take(3)
            .map(|p| p.rsplit('/').next().unwrap_or(p))
            .collect::<Vec<_>>()
            .join(", ");
        let suffix = if target_paths.len() > 3 {
            format!(" (+{} more)", target_paths.len() - 3)
        } else {
            String::new()
        };
        let text = if summary_mode {
            format!(
                "- Updated {} file(s): {}{}\n- Diff delta: +{} / -{} lines\n- Primary area: {}",
                target_paths.len(),
                file_preview,
                suffix,
                added,
                removed,
                scope_hint
            )
        } else {
            format!(
                "{prefix}({scope_hint}): update {file_preview}{suffix}\n\nChanged {} file(s) (+{added}/-{removed}).",
                target_paths.len()
            )
        };
        Ok(CommitMessageSuggestion {
            text,
            source: "local".to_owned(),
            model: "local-diff-analyzer".to_owned(),
            file_count: target_paths.len(),
        })
    }

    // -------------------------------------------------------------------------
    // Phase 3: Remotes (Fetch / Push / Pull)
    // -------------------------------------------------------------------------

    pub async fn fetch_repository(
        &self,
        repo_id: &str,
        prune: bool,
        all: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = remotes::handlers::fetch_repository(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(FetchRequest {
                prune,
                all,
                background: false,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn push_current_branch(&self, repo_id: &str) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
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
        let preflight = push::read_push_preflight_for_target(
            repo_id.to_owned(),
            &target.repository_path,
            metadata.branch.as_deref(),
            metadata.detached,
            None,
            self.engine.state.branch_git.as_ref(),
            self.engine.state.remote_git.as_ref(),
        )
        .await
        .map_err(ApiError::from_push_error)?;
        let req = PushRequest {
            expected_local_oid: preflight.local_oid,
            expected_remote_oid: preflight.expected_remote_oid,
            force_with_lease: false,
            remote_name: preflight.remote_name,
            remote_branch: preflight.remote_branch,
            tags: PushTags::None,
        };
        let (_, axum::Json(task)) = remotes::handlers::push_repository(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn pull_current_branch(&self, repo_id: &str) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let preview =
            remotes::handlers::read_pull_preview(&self.engine.state, repo_id.to_owned()).await?;
        let req = PullRequest {
            expected_local_oid: preview.local_oid,
            expected_tracking_oid: preview.tracking_oid,
            strategy: PullStrategy::Merge,
            preserve_changes: true,
        };
        let (_, axum::Json(task)) = remotes::handlers::pull_repository(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    // -------------------------------------------------------------------------
    // Phase 3: Branches, Worktrees, Tags, Reflog, Submodules, Compare & Commit Workflows
    // -------------------------------------------------------------------------

    pub async fn switch_branch(
        &self,
        repo_id: &str,
        name: &str,
        remote: bool,
        commit: bool,
        carry_changes: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = branches::handlers::switch_repository_branch(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(SwitchBranchRequest {
                name: name.to_owned(),
                remote,
                commit,
                carry_changes,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn create_branch(
        &self,
        repo_id: &str,
        name: &str,
        checkout: bool,
        start_point: Option<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = branches::handlers::create_repository_branch(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(CreateBranchRequest {
                name: name.to_owned(),
                checkout,
                worktree_path: None,
                start_point,
                copy_files: Vec::new(),
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn delete_branch(
        &self,
        repo_id: &str,
        name: &str,
        allow_unmerged: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = branches::handlers::delete_repository_branch(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(DeleteBranchRequest {
                name: name.to_owned(),
                allow_unmerged,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn set_branch_favorite(
        &self,
        repo_id: &str,
        full_name: &str,
        favorite: bool,
    ) -> Result<(), EngineError> {
        self.require_main_write()?;
        let _ = branches::handlers::set_branch_favorite(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(BranchFavoriteRequest {
                full_name: full_name.to_owned(),
                favorite,
            })),
        )
        .await?;
        Ok(())
    }

    pub async fn list_worktrees(&self, repo_id: &str) -> Result<Vec<WorktreeInfo>, EngineError> {
        self.require_repo_read(repo_id)?;
        let axum::Json(snapshot) = branches::handlers::repository_worktrees(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
        )
        .await?;
        Ok(snapshot.worktrees)
    }

    pub async fn add_worktree(
        &self,
        repo_id: &str,
        branch: &str,
        path: &str,
        from_remote: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = branches::handlers::add_repository_worktree(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(AddWorktreeRequest {
                branch: branch.to_owned(),
                path: path.to_owned(),
                from_remote,
                copy_files: Vec::new(),
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn remove_worktree(
        &self,
        repo_id: &str,
        path: &str,
        force: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = branches::handlers::remove_repository_worktree(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(RemoveWorktreeRequest {
                path: path.to_owned(),
                force,
                delete_branch: false,
                allow_unmerged: false,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn list_tags(
        &self,
        repo_id: &str,
        filter: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<TagPage, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        Ok(tag_listing::list(
            repo_id.to_owned(),
            &target.repository_path,
            offset,
            limit.clamp(1, 500),
            filter,
            None,
        )
        .await
        .map_err(ApiError::from_tag_error)?)
    }

    pub async fn create_tag(
        &self,
        repo_id: &str,
        oid: &str,
        name: &str,
        message: &str,
    ) -> Result<CreatedTag, EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        Ok(tag_service::create(
            repo_id.to_owned(),
            &target.repository_path,
            CreateTagRequest {
                name: name.to_owned(),
                oid: oid.to_owned(),
                message: message.to_owned(),
            },
            self.engine.state.tag_git.as_ref(),
        )
        .await
        .map_err(ApiError::from_tag_error)?)
    }

    pub async fn delete_tag(
        &self,
        repo_id: &str,
        name: &str,
        expected_target_oid: &str,
    ) -> Result<(), EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        tag_management::delete_local(&target.repository_path, name, expected_target_oid)
            .await
            .map_err(ApiError::from_tag_error)?;
        Ok(())
    }

    pub async fn read_reflog(
        &self,
        repo_id: &str,
        reference: &str,
        offset: usize,
        limit: usize,
    ) -> Result<ReflogPage, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let capped = limit.clamp(1, 500);
        let ref_name = if reference.trim().is_empty() {
            "HEAD".to_owned()
        } else {
            reference.trim().to_owned()
        };
        let (entries, more) =
            reflog::service::read_page(&target.repository_path, &ref_name, offset, capped)
                .await
                .map_err(|e| EngineError::Api {
                    status: 400,
                    message: format!("Could not read reflog: {e:?}"),
                })?;
        let backups = if offset == 0 {
            reflog::service::read_backups(&target.repository_path)
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        Ok(ReflogPage {
            repo_id: repo_id.to_owned(),
            r#ref: ref_name,
            offset,
            limit: capped,
            entries,
            next_offset: more.then_some(offset + capped),
            backups,
        })
    }

    pub async fn list_submodules(&self, repo_id: &str) -> Result<Vec<SubmoduleEntry>, EngineError> {
        self.require_repo_read(repo_id)?;
        let axum::Json(list) = submodules::handlers::list_repository_submodules(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
        )
        .await?;
        Ok(list.items)
    }

    pub async fn update_submodules(
        &self,
        repo_id: &str,
        paths: Vec<String>,
        init: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, axum::Json(task)) = submodules::handlers::update_repository_submodules(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(SubmoduleUpdateRequest { paths, init })),
        )
        .await?;
        Ok(task)
    }

    pub async fn compare_revisions(
        &self,
        repo_id: &str,
        base: &str,
        head: Option<String>,
        two_dot: bool,
        offset: usize,
        limit: usize,
    ) -> Result<CompareResult, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let query = CompareQuery {
            base: base.to_owned(),
            head,
            mode: if two_dot {
                CompareMode::TwoDot
            } else {
                CompareMode::ThreeDot
            },
            offset,
            limit: Some(limit.clamp(1, 500)),
        };
        compare::service::compare(
            repo_id.to_owned(),
            &target.repository_path,
            query,
            limit.clamp(1, 500),
        )
        .await
        .map_err(|e| EngineError::Api {
            status: 400,
            message: format!("Compare failed: {e:?}"),
        })
    }

    /// Start a merge, cherry-pick, or revert workflow on a commit OID using reviewed HEAD identity.
    pub async fn start_commit_workflow(
        &self,
        repo_id: &str,
        action: &str,
        target_oid: &str,
        mainline: Option<u32>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let action_dto = match action {
            "merge" => WorkflowActionDto::Merge,
            "cherryPick" => WorkflowActionDto::CherryPick,
            "revert" => WorkflowActionDto::Revert,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported workflow action: {other}"),
                })
            }
        };
        let repo = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let head_oid = repo.head.ok_or_else(|| EngineError::Api {
            status: 409,
            message: "HEAD is unborn; cannot run commit workflow.".to_owned(),
        })?;
        let expected_head_identity = if repo.detached {
            Some(crate::features::workflows::dto::WorkflowHeadIdentityDto::Detached)
        } else {
            repo.branch.as_deref().map(|b| {
                let full_ref = if b.starts_with("refs/") {
                    b.to_owned()
                } else {
                    format!("refs/heads/{b}")
                };
                crate::features::workflows::dto::WorkflowHeadIdentityDto::Branch { full_ref }
            })
        };
        let req = WorkflowRequest {
            action: action_dto,
            target_oid: target_oid.to_owned(),
            expected_head_oid: head_oid,
            expected_head_identity,
            no_fast_forward: false,
            mainline,
        };
        let (_, axum::Json(task)) = workflows::handlers::start_repository_workflow(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
    }

    /// Perform a Git reset (`soft | mixed | hard`) to `target_oid` using a user-reviewed preflight.
    pub async fn start_reset(
        &self,
        repo_id: &str,
        target_oid: &str,
        mode: &str,
        expected_head_oid: &str,
        preview_revision: &str,
        confirm_reset: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let reset_mode = match mode {
            "soft" => ResetMode::Soft,
            "mixed" => ResetMode::Mixed,
            "hard" => ResetMode::Hard,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported reset mode: {other}"),
                })
            }
        };
        if expected_head_oid.trim().is_empty() || preview_revision.trim().is_empty() {
            return Err(EngineError::Api {
                status: 409,
                message: "Reviewed reset preview (expected_head_oid and preview_revision) is required; refresh reset preview before starting.".to_owned(),
            });
        }
        let req = ResetRequest {
            expected_head_oid: expected_head_oid.to_owned(),
            target_oid: target_oid.to_owned(),
            mode: reset_mode,
            preview_revision: preview_revision.to_owned(),
            confirm_reset,
        };
        let (_, axum::Json(task)) = workflows::handlers::start_repository_reset(
            axum::extract::State(self.engine.state.clone()),
            axum::extract::Path(repo_id.to_owned()),
            Ok(axum::Json(req)),
        )
        .await?;
        Ok(task)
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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn live_workspace_tracks_external_saves_merge_and_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("live");
        std::fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        git(&root, &["config", "user.name", "Watcher Test"]);
        git(&root, &["config", "user.email", "test@example.invalid"]);
        std::fs::write(root.join(".gitignore"), "target/\n").unwrap();
        std::fs::create_dir(root.join("target")).unwrap();
        std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "base"]);
        git(&root, &["remote", "add", "origin", "."]);
        git(&root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        git(&root, &["branch", "-u", "origin/main"]);
        git(&root, &["switch", "-qc", "topic"]);
        std::fs::write(root.join("topic.txt"), "new\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "topic"]);
        git(&root, &["switch", "-q", "main"]);

        let engine = CoreEngine::start(CoreEngineConfig {
            database_path: dir.path().join("live.sqlite"),
            operation_creation_enabled: false,
            start_watcher: true,
        })
        .await
        .unwrap();
        let main = engine.scoped(WindowCapability::MainReadWrite);
        let mut events = main.subscribe_events();
        // Let the initial (empty) catalog scan finish before opening a new repo.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let first = main
            .open_and_first_snapshot(root.to_str().unwrap())
            .await
            .unwrap();
        let id = first.repository.repo_id;
        assert!(first.status.files.is_empty());
        let current = first
            .branches
            .branches
            .iter()
            .find(|b| b.is_current)
            .unwrap();
        assert_eq!((current.ahead, current.behind), (Some(0), Some(0)));

        // Only read in response to events, using the same cached path as the desktop.
        for step in ["save", "restore", "merge", "remote", "switch", "detach"] {
            while events.try_recv().is_ok() {}
            match step {
                "save" => std::fs::write(root.join("tracked.txt"), "saved\n").unwrap(),
                "restore" => git(&root, &["restore", "tracked.txt"]),
                "merge" => git(&root, &["merge", "--ff-only", "topic"]),
                "remote" => git(&root, &["update-ref", "refs/remotes/origin/main", "HEAD"]),
                "switch" => git(&root, &["switch", "-q", "topic"]),
                _ => git(&root, &["switch", "-q", "--detach", "HEAD"]),
            }
            let started = std::time::Instant::now();
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                loop {
                    let ev = events.recv().await.unwrap();
                    if ev.repo_id.as_deref() != Some(&id) {
                        continue;
                    }
                    if matches!(step, "save" | "restore") {
                        if ev.event_type != "status.changed" {
                            continue;
                        }
                        let status = main.status_snapshot_fast(&id, false).await.unwrap();
                        if status.files.iter().any(|f| f.path == "tracked.txt") == (step == "save")
                        {
                            break;
                        }
                    } else if ev.event_type == "repository.updated"
                        || ev.event_type == "log.refsChanged"
                    {
                        let branches = main.list_branches_fast(&id).await.unwrap();
                        let current = branches.branches.iter().find(|b| b.is_current);
                        let expected = match step {
                            "merge" => Some(("main", Some(1), Some(0))),
                            "remote" => Some(("main", Some(0), Some(0))),
                            "switch" => Some(("topic", None, None)),
                            _ => None,
                        };
                        if current.map(|b| (b.name.as_str(), b.ahead, b.behind)) == expected {
                            break;
                        }
                    }
                }
            })
            .await
            .unwrap_or_else(|_| panic!("missing live update for {step}"));
            eprintln!("{step} -> refreshed in {:?}", started.elapsed());
        }
        engine.shutdown().await;
    }

    #[tokio::test]
    async fn core_engine_enforces_window_capabilities_and_opens_repository_in_process() {
        let dir = tempfile::tempdir().unwrap();
        let repo_root = dir.path().join("sample-repo");
        std::fs::create_dir(&repo_root).unwrap();
        git(&repo_root, &["init", "--quiet"]);
        git(&repo_root, &["config", "user.name", "Engine Test"]);
        git(
            &repo_root,
            &["config", "user.email", "engine@example.invalid"],
        );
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

        // History paging, refs, and favorite toggle work directly in-process.
        let history = main
            .list_commit_history(&first.repository.repo_id, 0, 20, &HistoryFilters::default())
            .await
            .unwrap();
        assert_eq!(history.commits.len(), 1);
        assert_eq!(history.commits[0].subject, "init");

        let refs = main.read_refs(&first.repository.repo_id).await.unwrap();
        assert!(!refs.refs.is_empty());

        let fav = main
            .set_repository_favorite(&first.repository.repo_id, true)
            .await
            .unwrap()
            .expect("repository should exist");
        assert!(fav.is_favorite);

        // Phase 3 in-process operations & DiffReadOnly capability enforcement.
        let init_oid = history.commits[0].oid.clone();
        let detail = main
            .read_commit_detail(&first.repository.repo_id, &init_oid)
            .await
            .unwrap();
        assert!(detail.parents.is_empty());
        assert!(matches!(
            diff_win
                .read_commit_file_diff("other-repo", &init_oid, "README.md", DiffContext::Hunks)
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            diff_win
                .read_commit_file_diff(
                    &first.repository.repo_id,
                    "not-an-oid",
                    "README.md",
                    DiffContext::Hunks
                )
                .await,
            Err(EngineError::History(HistoryError::InvalidCommit))
        ));
        let commit_diff = diff_win
            .read_commit_file_diff(
                &first.repository.repo_id,
                &init_oid,
                "README.md",
                DiffContext::Hunks,
            )
            .await
            .unwrap();
        assert_eq!(commit_diff.path, "README.md");

        let patch = diff_win
            .read_commit_patch(&first.repository.repo_id, &init_oid, None)
            .await
            .unwrap();
        assert!(patch.content.contains("README.md"));
        assert!(patch.suggested_filename.ends_with(".patch"));

        let blame = diff_win
            .read_file_blame(&first.repository.repo_id, "README.md", None)
            .await
            .unwrap();
        assert_eq!(blame.lines.len(), 1);

        let suggestion = main
            .generate_commit_message(&first.repository.repo_id, vec!["README.md".into()], false)
            .await
            .unwrap();
        assert!(!suggestion.text.is_empty());

        let tag = main
            .create_tag(&first.repository.repo_id, &init_oid, "v0.1.0-test", "")
            .await
            .unwrap();
        assert_eq!(tag.name, "v0.1.0-test");
        let tags = diff_win
            .list_tags(&first.repository.repo_id, None, 0, 20)
            .await
            .unwrap();
        assert!(tags.tags.iter().any(|t| t.name == "v0.1.0-test"));

        let reflog = diff_win
            .read_reflog(&first.repository.repo_id, "HEAD", 0, 20)
            .await
            .unwrap();
        assert!(!reflog.entries.is_empty());

        let cmp = diff_win
            .compare_revisions(&first.repository.repo_id, &init_oid, None, false, 0, 50)
            .await
            .unwrap();
        assert!(cmp.files.items.iter().any(|f| f.path == "README.md"));

        let preview = main
            .preview_ignore_rule(
                &first.repository.repo_id,
                "secret.log",
                IgnoreMode::Extension,
                IgnoreTarget::Exclude,
            )
            .await
            .unwrap();
        assert_eq!(preview.line, "*.log");

        // DiffReadOnly must strictly reject write operations.
        assert!(matches!(
            diff_win
                .add_ignore_rule(
                    &first.repository.repo_id,
                    "secret.log",
                    IgnoreMode::File,
                    IgnoreTarget::Exclude,
                )
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            diff_win
                .discard_file_changes(&first.repository.repo_id, "README.md")
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            diff_win
                .create_tag(&first.repository.repo_id, &init_oid, "v-denied", "")
                .await,
            Err(EngineError::PermissionDenied(_))
        ));

        // ConflictSession capability isolation: blocks other repos, other tasks, and main writes.
        let conflict_win = engine.scoped(WindowCapability::ConflictSession {
            repo_id: first.repository.repo_id.clone(),
            task_id: "task-1".to_owned(),
        });
        assert!(matches!(
            conflict_win.list_tasks().await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            conflict_win.get_task("task-2").await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(conflict_win.get_task("task-1").await.is_ok());
        assert!(matches!(
            conflict_win
                .read_conflict_file(&first.repository.repo_id, "task-2", "README.md")
                .await,
            Err(EngineError::PermissionDenied(_))
        ));

        // Phase 4: Workflow/Reset/Rebase preflight, Remotes, Shelves, Stashes, Operations,
        // Pipelines, Identity, Signing, AI settings, and strict ConflictSession capability isolation.
        let wf_pre = main
            .preflight_workflow(&first.repository.repo_id, "merge", &init_oid)
            .await
            .unwrap();
        assert_eq!(wf_pre.target_oid, init_oid);
        assert_eq!(wf_pre.merge_kind.as_deref(), Some("upToDate"));

        let rst_pre = main
            .preflight_reset(&first.repository.repo_id, &init_oid, "mixed")
            .await
            .unwrap();
        assert_eq!(rst_pre.target_oid, init_oid);
        assert_eq!(rst_pre.mode, "mixed");

        let remotes = main.list_remotes(&first.repository.repo_id).await.unwrap();
        assert!(remotes.remotes.is_empty());

        let shelves = main.list_shelves(&first.repository.repo_id).await.unwrap();
        assert!(shelves.is_empty());

        let stashes = main.list_stashes(&first.repository.repo_id).await.unwrap();
        assert!(stashes.is_empty());

        let active_ops = main
            .list_active_operations(&first.repository.repo_id)
            .await
            .unwrap();
        assert!(active_ops.is_empty());

        // Local repository identity round-trip + clear_repo_identity (never mutates global gitconfig).
        let set_id = main
            .set_identity(
                Some(&first.repository.repo_id),
                "Phase4 Tester",
                "phase4@example.test",
            )
            .await
            .unwrap();
        assert_eq!(set_id.name.as_deref(), Some("Phase4 Tester"));
        assert_eq!(set_id.email.as_deref(), Some("phase4@example.test"));
        main.clear_repo_identity(&first.repository.repo_id)
            .await
            .unwrap();

        let signing = main
            .get_signing_config(&first.repository.repo_id)
            .await
            .unwrap();
        assert!(!signing.format.is_empty());

        // Pipeline rules persistence round-trip on repository scope.
        let saved_rules = main
            .save_pipeline_rules(
                Some(&first.repository.repo_id),
                vec![PipelineRuleSummary {
                    rule_id: "rule-p4".to_owned(),
                    name: "Auto merge feature".to_owned(),
                    enabled: true,
                    trigger_kind: "afterPush".to_owned(),
                    branch_pattern: "feature/*".to_owned(),
                    targets: vec![PipelineTargetSummary {
                        branch: "develop".to_owned(),
                        remote: "origin".to_owned(),
                    }],
                    commands: Vec::new(),
                    merge_mode: "noFastForward".to_owned(),
                    commit_message_template: "Merge branch '{source}' into {target}".to_owned(),
                    push_after_merge: true,
                    on_conflict: "openResolver".to_owned(),
                    after_conflict_resolved: "ask".to_owned(),
                    confirmation: "ask".to_owned(),
                }],
            )
            .await
            .unwrap();
        assert_eq!(saved_rules.len(), 1);
        let listed_rules = main
            .list_pipeline_rules(Some(&first.repository.repo_id))
            .await
            .unwrap();
        assert_eq!(listed_rules.len(), 1);
        assert_eq!(listed_rules[0].rule_id, "rule-p4");

        // ConflictSession capability must strictly block non-conflict writes & mismatched taskIds.
        assert!(matches!(
            conflict_win
                .read_workflow_recovery_preflight(&first.repository.repo_id, "task-2")
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            conflict_win
                .save_conflict_file(
                    &first.repository.repo_id,
                    "task-2",
                    "README.md",
                    "merge",
                    &init_oid,
                    "0".repeat(64).as_str(),
                    "content".to_owned(),
                )
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            conflict_win
                .set_identity(Some(&first.repository.repo_id), "X", "x@y.z")
                .await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            conflict_win.list_accounts().await,
            Err(EngineError::PermissionDenied(_))
        ));
        assert!(matches!(
            diff_win
                .recover_workflow(
                    &first.repository.repo_id,
                    "task-1",
                    "continue",
                    "merge",
                    &init_oid,
                    Vec::new(),
                )
                .await,
            Err(EngineError::PermissionDenied(_))
        ));

        engine.shutdown().await;
    }

    #[tokio::test]
    async fn engine_auto_closes_resolved_conflict_tasks_and_allows_cancelling_waiting_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let repo_dir = dir.path().join("conflict-reconcile");
        std::fs::create_dir_all(&repo_dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(&repo_dir)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "--quiet", "--initial-branch=main"]);
        git(&["config", "user.name", "GitCrest Test"]);
        git(&["config", "user.email", "test@example.test"]);
        std::fs::write(repo_dir.join("shared.txt"), "base\n").unwrap();
        git(&["add", "shared.txt"]);
        git(&["commit", "--quiet", "-m", "base"]);
        git(&["switch", "-qc", "incoming"]);
        std::fs::write(repo_dir.join("shared.txt"), "incoming\n").unwrap();
        git(&["commit", "--quiet", "-am", "incoming"]);
        git(&["switch", "-q", "main"]);
        std::fs::write(repo_dir.join("shared.txt"), "local\n").unwrap();
        git(&["commit", "--quiet", "-am", "local"]);

        // Trigger a real merge conflict so MERGE_HEAD is present.
        let merge_out = std::process::Command::new("git")
            .arg("-C")
            .arg(&repo_dir)
            .args(["merge", "incoming"])
            .output()
            .unwrap();
        assert!(!merge_out.status.success());

        let db_path = dir.path().join("reconcile.sqlite");
        let engine = CoreEngine::start(CoreEngineConfig {
            database_path: db_path,
            operation_creation_enabled: false,
            start_watcher: false,
        })
        .await
        .unwrap();
        let main = engine.scoped(WindowCapability::MainReadWrite);
        let first = main
            .open_and_first_snapshot(repo_dir.to_str().unwrap())
            .await
            .unwrap();
        let repo_id = first.repository.repo_id;

        // Adopt the active merge conflict -> creates a WaitingForInput merge task.
        let adopted = main.adopt_workflow(&repo_id).await.unwrap();
        let task = adopted.task.expect("adopted waiting conflict task");
        assert_eq!(task.status, TaskStatus::WaitingForInput);

        // Even if the file is resolved and staged, MERGE_HEAD still exists so list_tasks keeps it waiting.
        std::fs::write(repo_dir.join("shared.txt"), "resolved\n").unwrap();
        git(&["add", "shared.txt"]);
        let listed = main.list_tasks().await.unwrap();
        let still_waiting = listed
            .iter()
            .find(|item| item.task_id == task.task_id)
            .unwrap();
        assert_eq!(still_waiting.status, TaskStatus::WaitingForInput);

        // Once the merge commit completes externally, MERGE_HEAD is gone -> list_tasks auto-closes it.
        git(&["commit", "--quiet", "--no-edit"]);
        let listed_after = main.list_tasks().await.unwrap();
        let auto_closed = listed_after
            .iter()
            .find(|item| item.task_id == task.task_id)
            .unwrap();
        assert_eq!(auto_closed.status, TaskStatus::Succeeded);

        // A second waiting task whose merge is already gone is also auto-closed on preflight.
        let stale = engine
            .state
            .tasks
            .register_waiting_conflict(
                repo_id.clone(),
                None,
                "merge".into(),
                "Stale merge conflict.".into(),
            )
            .await
            .unwrap();
        assert!(main
            .read_workflow_recovery_preflight(&repo_id, &stale.task_id)
            .await
            .is_err());
        let reconciled = main.get_task(&stale.task_id).await.unwrap().unwrap();
        assert_eq!(reconciled.status, TaskStatus::Succeeded);

        // A waiting task can also be cancelled directly via cancel_task.
        let manual = engine
            .state
            .tasks
            .register_waiting_conflict(
                repo_id.clone(),
                None,
                "resolveConflicts".into(),
                "Waiting task to cancel.".into(),
            )
            .await
            .unwrap();
        let cancelled = main.cancel_task(&manual.task_id).await.unwrap().unwrap();
        assert_eq!(cancelled.status, TaskStatus::Cancelled);

        engine.shutdown().await;
    }
}
