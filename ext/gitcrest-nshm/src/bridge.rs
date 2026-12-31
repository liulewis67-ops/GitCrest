use std::{
    cell::RefCell,
    rc::Rc,
    sync::{Arc, LazyLock, OnceLock},
    time::Instant,
};

use gitcrest_core::{
    BranchKind, ChangeCategory, CommitRequest, CoreEngine, DiffContext, DiffScope, EngineError,
    GitFailureCode, HistoryFilters, IgnoreMode, IgnoreTarget, Repository, ScopedCoreHandle,
    StagingAction, StagingRequest, TaskErrorCategory, TaskSnapshot, TaskStatus, WindowCapability,
};
use nsh_core::prelude::*;
use tokio::sync::{oneshot, watch};

use crate::{
    handles::{
        conflict_handle::{ConflictSessionMetaDto, open_conflict_file_session},
        diff_handle::{StructureOutlineItemDto, read_diff_structure_outline},
        events_bridge::{EVENT_BRIDGE, RepoEventDto, spawn_event_bus_bridge},
        history_handle::{
            CommitRowDto, HistoryPageMetaDto, load_real_history_page, read_commit_slice,
        },
        phase3_dtos::{
            BlameLineDto, CommitDetailDto, CommitPatchDto, CommitSuggestionDto, CompareResultDto,
            DiffOpenResultDto, IgnoreRuleDto, ImageDiffDto, ReflogPageDto, SubmoduleDto, TagDto,
            WorktreeDto, blame_to_dtos, commit_detail_to_dto, commit_patch_to_dto,
            compare_result_to_dto, created_tag_to_dto, ignore_rule_to_dto, image_diff_to_dto,
            reflog_page_to_dto, submodule_to_dto, suggestion_to_dto, tag_page_to_dtos,
            worktree_to_dto,
        },
        phase4_dtos::{
            AccountItemDto, AiProviderTestDto, AiSettingsDto, BranchSwitchPreflightDto,
            ConflictActionStateDto, ConflictSuggestionDto, CredentialStatusDto, DeviceFlowDto,
            DurableOperationDto, IdentityDto, OperationActionResultDto, PipelineImportDto,
            PipelineRuleDto, PipelineRunDto, PullPreflightDto, PushPreflightDto, RebasePreviewDto,
            RemoteBranchDeletePreviewDto, RemoteListDto, RemoteTagPreviewDto, ResetPreviewDto,
            ShelfApplyPreviewDto, ShelfDetailDto, ShelfItemDto, SigningDto, SigningTestDto,
            StashImportDto, StashItemDto, StashPreviewDto, WorkflowAdoptionDto,
            WorkflowPreflightDto, WorkflowRecoveryDto, account_to_dto, ai_provider_test_to_dto,
            ai_settings_to_dto, branch_switch_preflight_to_dto, conflict_suggestion_to_dto,
            credential_to_dto, device_flow_to_dto, durable_operation_to_dto, identity_to_dto,
            opt_task_to_action_result, pipeline_import_to_dto, pipeline_rule_to_dto,
            pipeline_run_to_dto, pull_preflight_to_dto, push_preflight_to_dto,
            rebase_preview_to_dto, remote_branch_delete_preview_to_dto, remote_list_to_dto,
            remote_tag_preview_to_dto, reset_preview_to_dto, shelf_apply_preview_to_dto,
            shelf_detail_to_dto, shelf_to_dto, signing_test_to_dto, signing_to_dto,
            stash_import_to_dto, stash_preview_to_dto, stash_to_dto, workflow_adoption_to_dto,
            workflow_preflight_to_dto, workflow_recovery_to_dto,
        },
        status_handle::{STATUS_HANDLE, StatusSummaryDto, VirtualStatusRow},
    },
    host_commands::{
        ConflictWindowOpenRequest, DiffWindowOpenRequest, HostCommand, send_host_command,
    },
    sessions::{
        SESSIONS, apply_conflict_action, build_benchmark_diff, build_benchmark_graph,
        build_diff_session_from_document, build_sample_conflict, describe_eol,
    },
};

struct CoreHostRuntime {
    engine: Arc<CoreEngine>,
    tokio_handle: tokio::runtime::Handle,
}

static HOST_RUNTIME: OnceLock<CoreHostRuntime> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DesktopState {
    pub revision: u32,
    pub repo_id: String,
    pub repo_path: String,
    pub branch: String,
    pub total_files: u32,
    pub total_branches: u32,
    pub open_ms: f64,
    pub active_diff_session: String,
    pub active_diff_path: String,
    pub active_diff_rows: u32,
    pub active_diff_build_ms: f64,
    pub active_graph_id: String,
    pub active_graph_commits: u32,
    pub active_graph_layout_ms: f64,
    pub active_conflict_session: String,
    pub active_conflict_blocks: u32,
    pub active_conflict_dirty: bool,
    pub active_conflict_eol: String,
    pub cold_start_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StatusRowDto {
    pub path: String,
    pub status_code: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepositoryDto {
    pub repo_id: String,
    pub path: String,
    pub name: String,
    pub head: String,
    pub branch: String,
    pub detached: bool,
    pub is_favorite: bool,
    pub state: String,
    pub availability: String,
    pub last_accessed_at: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BranchDto {
    pub name: String,
    pub full_name: String,
    pub kind: String,
    pub oid: String,
    pub is_current: bool,
    pub is_favorite: bool,
    pub ahead: u32,
    pub behind: u32,
    pub upstream: String,
    pub worktree_path: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct TaskDto {
    pub task_id: String,
    pub repo_id: String,
    pub target_path: String,
    pub result_repo_id: String,
    pub operation: String,
    pub status: String,
    pub phase: String,
    pub has_progress: bool,
    pub progress: u32,
    pub message: String,
    pub error_category: String,
    pub failure_code: String,
    pub has_exit_code: bool,
    pub command_exit_code: i32,
    pub diagnostics_truncated: bool,
    pub logs: Vec<String>,
    pub created_at_ms: f64,
    pub updated_at_ms: f64,
    pub cancel_requested: bool,
}

fn repo_to_dto(repo: Repository) -> RepositoryDto {
    let name = repo
        .path
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or(&repo.path)
        .to_owned();
    RepositoryDto {
        repo_id: repo.repo_id,
        path: repo.path,
        name,
        head: repo.head.unwrap_or_default(),
        branch: repo.branch.unwrap_or_else(|| "HEAD".to_owned()),
        detached: repo.detached,
        is_favorite: repo.is_favorite,
        state: repo.state,
        availability: repo.availability,
        last_accessed_at: repo.last_accessed_at as f64,
    }
}

fn task_error_category_str(category: TaskErrorCategory) -> &'static str {
    match category {
        TaskErrorCategory::Authentication => "authentication",
        TaskErrorCategory::Network => "network",
        TaskErrorCategory::GitUnavailable => "gitUnavailable",
        TaskErrorCategory::CommandFailed => "commandFailed",
        TaskErrorCategory::PushRejected => "pushRejected",
        TaskErrorCategory::OutcomeUnknown => "outcomeUnknown",
    }
}

fn git_failure_code_str(code: GitFailureCode) -> &'static str {
    match code {
        GitFailureCode::LocalChangesWouldBeOverwritten => "LOCAL_CHANGES_WOULD_BE_OVERWRITTEN",
        GitFailureCode::UntrackedFilesWouldBeOverwritten => "UNTRACKED_FILES_WOULD_BE_OVERWRITTEN",
        GitFailureCode::HistoryConflict => "HISTORY_CONFLICT",
        GitFailureCode::RestoreConflict => "RESTORE_CONFLICT",
        GitFailureCode::GitOperationPaused => "GIT_OPERATION_PAUSED",
        GitFailureCode::AuthenticationFailed => "AUTHENTICATION_FAILED",
        GitFailureCode::RemotePolicyRejected => "REMOTE_POLICY_REJECTED",
        GitFailureCode::LeaseStale => "LEASE_STALE",
        GitFailureCode::PushRejected => "PUSH_REJECTED",
        GitFailureCode::PreconditionChanged => "PRECONDITION_CHANGED",
        GitFailureCode::OutcomeUnknown => "OUTCOME_UNKNOWN",
        GitFailureCode::GitUnavailable => "GIT_UNAVAILABLE",
        GitFailureCode::Network => "NETWORK",
        GitFailureCode::TimedOut => "TIMED_OUT",
        GitFailureCode::CommandFailed => "COMMAND_FAILED",
    }
}

fn task_to_dto(task: TaskSnapshot) -> TaskDto {
    let status = match task.status {
        TaskStatus::Queued => "queued",
        TaskStatus::Running => "running",
        TaskStatus::WaitingForInput => "waitingForInput",
        TaskStatus::Succeeded => "succeeded",
        TaskStatus::Failed => "failed",
        TaskStatus::Cancelled => "cancelled",
    };
    TaskDto {
        task_id: task.task_id,
        repo_id: task.repo_id.unwrap_or_default(),
        target_path: task.target_path.unwrap_or_default(),
        result_repo_id: task.result_repo_id.unwrap_or_default(),
        operation: task.operation,
        status: status.to_owned(),
        phase: task.phase,
        has_progress: task.progress.is_some(),
        progress: task.progress.unwrap_or(0) as u32,
        message: task.message.unwrap_or_default(),
        error_category: task
            .error_category
            .map(task_error_category_str)
            .unwrap_or("")
            .to_owned(),
        failure_code: task
            .failure_code
            .map(git_failure_code_str)
            .unwrap_or("")
            .to_owned(),
        has_exit_code: task.command_exit_code.is_some(),
        command_exit_code: task.command_exit_code.unwrap_or(0),
        diagnostics_truncated: task.diagnostics_truncated,
        logs: task.logs,
        created_at_ms: task.created_at_ms as f64,
        updated_at_ms: task.updated_at_ms as f64,
        cancel_requested: task.cancel_requested,
    }
}

static STATE: LazyLock<watch::Sender<DesktopState>> = LazyLock::new(|| {
    watch::Sender::new(DesktopState {
        revision: 1,
        repo_id: String::new(),
        repo_path: String::new(),
        branch: String::new(),
        total_files: 0,
        total_branches: 0,
        open_ms: 0.0,
        active_diff_session: String::new(),
        active_diff_path: String::new(),
        active_diff_rows: 0,
        active_diff_build_ms: 0.0,
        active_graph_id: String::new(),
        active_graph_commits: 0,
        active_graph_layout_ms: 0.0,
        active_conflict_session: String::new(),
        active_conflict_blocks: 0,
        active_conflict_dirty: false,
        active_conflict_eol: String::new(),
        cold_start_ms: 0.0,
    })
});

/// Initialize the in-process `CoreEngine` binding and fine-grained `EventBus` bridge before mounting any NSH `AppView`.
pub fn init_host_runtime(
    engine: Arc<CoreEngine>,
    tokio_handle: tokio::runtime::Handle,
    started_at: Instant,
) {
    spawn_event_bus_bridge(Arc::clone(&engine), &tokio_handle);
    let _ = HOST_RUNTIME.set(CoreHostRuntime {
        engine,
        tokio_handle,
    });

    // Seed lightweight initial sessions so cold startup stays instantaneous (<10ms);
    // users can open real repositories or trigger 10k/50k Diff & 100k Graph stress tests on demand.
    let diff = build_benchmark_diff("bench-diff-500".to_owned(), 500, &SESSIONS.syntax);
    let diff_rows = diff.rows.len() as u32;
    let diff_path = diff.path.clone();
    let diff_ms = diff.build_ms;
    SESSIONS.put_diff(diff);

    let graph = build_benchmark_graph("bench-graph-2k".to_owned(), 2_000);
    let graph_commits = graph.nodes.len() as u32;
    let graph_ms = graph.layout_ms;
    SESSIONS.put_graph(graph);

    let conflict = build_sample_conflict("sample-conflict-1".to_owned());
    let conflict_blocks = conflict.buffer.blocks().len() as u32;
    let conflict_eol = describe_eol(&conflict.buffer.serialize_for_disk());
    SESSIONS.put_conflict(conflict);

    STATE.send_modify(|s| {
        s.revision += 1;
        s.active_diff_session = "bench-diff-500".to_owned();
        s.active_diff_path = diff_path;
        s.active_diff_rows = diff_rows;
        s.active_diff_build_ms = diff_ms;
        s.active_graph_id = "bench-graph-2k".to_owned();
        s.active_graph_commits = graph_commits;
        s.active_graph_layout_ms = graph_ms;
        s.active_conflict_session = "sample-conflict-1".to_owned();
        s.active_conflict_blocks = conflict_blocks;
        s.active_conflict_dirty = false;
        s.active_conflict_eol = conflict_eol;
        s.cold_start_ms = started_at.elapsed().as_secs_f64() * 1000.0;
    });
}

/// Acquire a capability-scoped `ScopedCoreHandle` for secondary native windows (`DiffReadOnly` / `ConflictSession`).
pub fn scoped_core_handle(capability: WindowCapability) -> Option<ScopedCoreHandle> {
    HOST_RUNTIME.get().map(|rt| rt.engine.scoped(capability))
}

pub fn record_first_frame_ms(ms: f64) {
    STATE.send_modify(|s| {
        s.revision += 1;
        s.cold_start_ms = ms;
    });
}

pub fn notify_conflict_changed(session_id: &str) {
    if let Some(arc) = SESSIONS.get_conflict(session_id) {
        let guard = arc.read().unwrap();
        let blocks = guard.buffer.blocks().len() as u32;
        let dirty = guard.buffer.is_dirty();
        let eol = describe_eol(&guard.buffer.serialize_for_disk());
        STATE.send_modify(|s| {
            if s.active_conflict_session == session_id {
                s.revision += 1;
                s.active_conflict_blocks = blocks;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol;
            }
        });
    }
}

fn require_runtime() -> Result<&'static CoreHostRuntime, String> {
    HOST_RUNTIME
        .get()
        .ok_or_else(|| "CoreEngine host runtime is not initialized".to_owned())
}

/// Read the calling NSH window's authoritative `WindowCapability` injected by the native host
/// via `AppOptions::context` (`nsh_core::element::EngineContext`).
/// Denies by default whenever no native capability is bound on the calling thread.
fn caller_capability() -> Result<WindowCapability, String> {
    nsh_core::element::engine_context::<WindowCapability>()
        .map(|cap| (*cap).clone())
        .ok_or_else(|| {
            "Permission denied: calling context has no bound native WindowCapability".to_owned()
        })
}

fn caller_handle(runtime: &CoreHostRuntime) -> Result<ScopedCoreHandle, String> {
    let cap = caller_capability()?;
    Ok(runtime.engine.scoped(cap))
}

fn require_main_capability() -> Result<(), String> {
    match caller_capability()? {
        WindowCapability::MainReadWrite => Ok(()),
        WindowCapability::DiffReadOnly { .. } => Err(
            "Permission denied: DiffReadOnly window cannot perform main-window operations"
                .to_owned(),
        ),
        WindowCapability::ConflictSession { .. } => Err(
            "Permission denied: ConflictSession window cannot perform main-window operations"
                .to_owned(),
        ),
    }
}

fn require_repo_read_capability(repo_id: &str) -> Result<WindowCapability, String> {
    let cap = caller_capability()?;
    match &cap {
        WindowCapability::MainReadWrite => Ok(cap),
        WindowCapability::DiffReadOnly { repo_id: allowed }
        | WindowCapability::ConflictSession {
            repo_id: allowed, ..
        } if allowed == repo_id => Ok(cap),
        WindowCapability::DiffReadOnly { .. } | WindowCapability::ConflictSession { .. } => Err(
            "Permission denied: WindowCapability does not grant access to this repository"
                .to_owned(),
        ),
    }
}

fn require_conflict_capability(repo_id: &str, task_id: &str) -> Result<WindowCapability, String> {
    let cap = caller_capability()?;
    match &cap {
        WindowCapability::MainReadWrite => Ok(cap),
        WindowCapability::ConflictSession {
            repo_id: allowed_repo,
            task_id: allowed_task,
        } if allowed_repo == repo_id && allowed_task == task_id => Ok(cap),
        WindowCapability::ConflictSession { .. } => Err(
            "Permission denied: ConflictSession capability does not match this repository/task"
                .to_owned(),
        ),
        WindowCapability::DiffReadOnly { .. } => Err(
            "Permission denied: DiffReadOnly window cannot access conflict resolution sessions"
                .to_owned(),
        ),
    }
}

fn verify_conflict_session_access(
    session_id: &str,
    expected_repo_task: Option<(&str, &str)>,
) -> Result<(), String> {
    let arc = SESSIONS
        .get_conflict(session_id)
        .ok_or_else(|| "Conflict session not found".to_owned())?;
    let (session_repo, session_task) = {
        let guard = arc.read().unwrap_or_else(|e| e.into_inner());
        (guard.repo_id.clone(), guard.task_id.clone())
    };
    if let Some((exp_repo, exp_task)) = expected_repo_task
        && (session_repo != exp_repo || session_task != exp_task)
    {
        return Err(
            "Permission denied: conflict session does not belong to this repository/task"
                .to_owned(),
        );
    }
    require_conflict_capability(&session_repo, &session_task).map(|_| ())
}

fn is_main_capability_soft() -> bool {
    matches!(
        nsh_core::element::engine_context::<WindowCapability>().as_deref(),
        Some(WindowCapability::MainReadWrite)
    )
}

fn can_read_repo_soft(repo_id: &str) -> bool {
    match nsh_core::element::engine_context::<WindowCapability>().as_deref() {
        Some(WindowCapability::MainReadWrite) => true,
        Some(WindowCapability::DiffReadOnly { repo_id: allowed })
        | Some(WindowCapability::ConflictSession {
            repo_id: allowed, ..
        }) => allowed == repo_id,
        None => false,
    }
}

/// Host-only entry point for opening a CLI-supplied repository during desktop startup
/// outside any QuickJS `AppView` thread.
pub async fn open_repo_from_host(path: String) -> Result<DesktopState, String> {
    let runtime = require_runtime()?;
    let handle = runtime.engine.scoped(WindowCapability::MainReadWrite);
    open_repo_with_handle(runtime, handle, path).await
}

async fn open_repo_with_handle(
    runtime: &'static CoreHostRuntime,
    handle: ScopedCoreHandle,
    path: String,
) -> Result<DesktopState, String> {
    let started = Instant::now();
    let first = runtime
        .tokio_handle
        .spawn(async move { handle.open_and_first_snapshot(&path).await })
        .await
        .map_err(|e| format!("Core worker failed: {e}"))?
        .map_err(|e| e.to_string())?;
    let open_ms = started.elapsed().as_secs_f64() * 1000.0;

    let repo_id = first.repository.repo_id.clone();
    let total_files = first.status.files.len() as u32;
    let total_branches = first.branches.branches.len() as u32;

    SESSIONS.set_status_files(first.status.files.clone());
    STATUS_HANDLE.set_files(&repo_id, first.status.files);

    let branch = first
        .repository
        .branch
        .unwrap_or_else(|| "HEAD (detached)".to_owned());
    STATE.send_modify(|s| {
        s.revision += 1;
        s.repo_id = repo_id;
        s.repo_path = first.repository.path.clone();
        s.branch = branch;
        s.total_files = total_files;
        s.total_branches = total_branches;
        s.open_ms = open_ms;
    });
    Ok(STATE.borrow().clone())
}

/// Native module exposed to NSH TSX via `nativeModule("gitcrest/core")`.
#[module]
pub struct GitCrest;

#[module]
impl GitCrest {
    /// Current lightweight desktop snapshot (metadata + session IDs only; bulk buffers stay in Rust).
    /// Non-main windows receive a sanitized shell snapshot with zero cross-repo metadata leakage.
    pub fn snapshot() -> DesktopState {
        let full = STATE.borrow().clone();
        if is_main_capability_soft() {
            return full;
        }
        DesktopState {
            revision: full.revision,
            repo_id: String::new(),
            repo_path: String::new(),
            branch: String::new(),
            total_files: 0,
            total_branches: 0,
            open_ms: 0.0,
            active_diff_session: String::new(),
            active_diff_path: String::new(),
            active_diff_rows: 0,
            active_diff_build_ms: 0.0,
            active_graph_id: String::new(),
            active_graph_commits: 0,
            active_graph_layout_ms: 0.0,
            active_conflict_session: String::new(),
            active_conflict_blocks: 0,
            active_conflict_dirty: false,
            active_conflict_eol: String::new(),
            cold_start_ms: full.cold_start_ms,
        }
    }

    /// List all persisted repositories in the catalog.
    pub async fn list_repositories() -> Result<Vec<RepositoryDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let repos = runtime
            .tokio_handle
            .spawn(async move { handle.list_repositories().await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(repos.into_iter().map(repo_to_dto).collect())
    }

    /// Initialize a new local Git repository and add it to the catalog.
    pub async fn initialize_repo(path: String) -> Result<RepositoryDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let repo = runtime
            .tokio_handle
            .spawn(async move { handle.initialize_repository(&path).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(repo_to_dto(repo))
    }

    /// Remove a repository from the catalog (does not delete files on disk).
    pub async fn remove_repo(repo_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let id_clone = repo_id.clone();
        let removed = runtime
            .tokio_handle
            .spawn(async move { handle.remove_repository(&id_clone).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        if removed {
            STATUS_HANDLE.remove_repo(&repo_id);
            SESSIONS.remove_repo_sessions(&repo_id);
        }
        Ok(removed)
    }

    /// Toggle favorite status on a catalog repository.
    pub async fn set_repo_favorite(repo_id: String, favorite: bool) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let updated = runtime
            .tokio_handle
            .spawn(async move { handle.set_repository_favorite(&repo_id, favorite).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(updated.is_some())
    }

    /// Open a local Git repository directly via in-process `CoreEngine::open_and_first_snapshot`.
    pub async fn open_repo(path: String) -> Result<DesktopState, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        open_repo_with_handle(runtime, handle, path).await
    }

    /// Refresh fast status snapshot for a repository into `StatusTableHandle`.
    pub async fn refresh_status(repo_id: String, force: bool) -> Result<StatusSummaryDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let id_clone = repo_id.clone();
        let snapshot = runtime
            .tokio_handle
            .spawn(async move { handle.status_snapshot_fast(&id_clone, force).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        if force {
            SESSIONS.invalidate_repo_worktree_diffs(&repo_id);
        }
        SESSIONS.set_status_files(snapshot.files.clone());
        let summary = STATUS_HANDLE.set_files(&repo_id, snapshot.files);
        STATE.send_modify(|s| {
            if s.repo_id == repo_id {
                s.revision += 1;
                s.total_files = summary.total_files;
            }
        });
        Ok(summary)
    }

    /// Read current pure-memory status summary for `repo_id`.
    pub fn status_summary(repo_id: String) -> StatusSummaryDto {
        if !can_read_repo_soft(&repo_id) {
            return StatusSummaryDto {
                repo_id,
                rows_revision: 0,
                total_files: 0,
                visible_rows: 0,
                staged_count: 0,
                unstaged_count: 0,
                untracked_count: 0,
                conflicted_count: 0,
                selected_count: 0,
                has_sensitive_selected: false,
                tree_mode: true,
                filter_query: String::new(),
            };
        }
        STATUS_HANDLE.summary(&repo_id)
    }

    pub fn status_diff_scope(repo_id: String, path: String, preferred: String) -> String {
        if !can_read_repo_soft(&repo_id) {
            return String::new();
        }
        STATUS_HANDLE
            .diff_scope(&repo_id, &path, &preferred)
            .to_owned()
    }

    /// Zero-copy viewport-sliced virtual file tree rows (`group | dir | file`).
    pub fn read_visible_status_rows(
        repo_id: String,
        start: u32,
        count: u32,
    ) -> Vec<VirtualStatusRow> {
        if !can_read_repo_soft(&repo_id) {
            return Vec::new();
        }
        STATUS_HANDLE.read_visible_rows(&repo_id, start as usize, count as usize)
    }

    /// Current pure-memory commit selection paths for `repo_id`.
    pub fn selected_commit_paths(repo_id: String) -> Vec<String> {
        if !can_read_repo_soft(&repo_id) {
            return Vec::new();
        }
        STATUS_HANDLE.selected_paths(&repo_id)
    }

    /// Non-ignored, non-conflicted status files eligible to be stashed.
    pub fn list_stashable_files(repo_id: String) -> Vec<StatusRowDto> {
        if !can_read_repo_soft(&repo_id) {
            return Vec::new();
        }
        STATUS_HANDLE
            .stashable_files(&repo_id)
            .into_iter()
            .map(|f| StatusRowDto {
                path: f.path,
                status_code: if f.worktree_status != "." {
                    f.worktree_status
                } else {
                    f.index_status
                },
                staged: f.categories.contains(&ChangeCategory::Staged),
                unstaged: f.categories.contains(&ChangeCategory::Unstaged),
                untracked: f.categories.contains(&ChangeCategory::Untracked),
            })
            .collect()
    }

    /// Legacy Phase 1 flat status slice helper (kept for compatibility).
    pub fn read_status_slice(start: u32, count: u32) -> Vec<StatusRowDto> {
        if !is_main_capability_soft() {
            return Vec::new();
        }
        SESSIONS
            .read_status_slice(start as usize, count as usize)
            .into_iter()
            .map(|f| StatusRowDto {
                path: f.path,
                status_code: if f.worktree_status != "." {
                    f.worktree_status
                } else {
                    f.index_status
                },
                staged: f.categories.contains(&ChangeCategory::Staged),
                unstaged: f.categories.contains(&ChangeCategory::Unstaged),
                untracked: f.categories.contains(&ChangeCategory::Untracked),
            })
            .collect()
    }

    /// Pure-memory O(1) commit selection toggle (zero Git/disk/SQLite I/O).
    pub fn toggle_commit_selection(repo_id: String, path: String) -> StatusSummaryDto {
        if !is_main_capability_soft() {
            return Self::status_summary(repo_id);
        }
        STATUS_HANDLE.toggle_commit_selection(&repo_id, &path)
    }

    /// Pure-memory group or directory bulk selection toggle.
    pub fn toggle_group_selection(
        repo_id: String,
        group: String,
        dir_prefix: String,
        selected: bool,
    ) -> StatusSummaryDto {
        if !is_main_capability_soft() {
            return Self::status_summary(repo_id);
        }
        STATUS_HANDLE.toggle_group_or_dir_selection(&repo_id, &group, &dir_prefix, selected)
    }

    /// Pure-memory select/deselect all non-conflicted files for commit.
    pub fn select_all_for_commit(repo_id: String, selected: bool) -> StatusSummaryDto {
        if !is_main_capability_soft() {
            return Self::status_summary(repo_id);
        }
        STATUS_HANDLE.select_all_for_commit(&repo_id, selected)
    }

    /// Toggle expand/collapse on a group or directory row in the virtual file tree.
    pub fn toggle_status_row_expanded(repo_id: String, row_id: String) -> StatusSummaryDto {
        if !is_main_capability_soft() {
            return Self::status_summary(repo_id);
        }
        STATUS_HANDLE.toggle_row_expanded(&repo_id, &row_id)
    }

    /// Update file filter query & tree/flat mode inside `StatusTableHandle`.
    pub fn set_status_filter(repo_id: String, query: String, tree_mode: bool) -> StatusSummaryDto {
        if !is_main_capability_soft() {
            return Self::status_summary(repo_id);
        }
        STATUS_HANDLE.set_filter(&repo_id, query, tree_mode)
    }

    /// Submit a selective commit directly from `StatusTableHandle`'s pure-memory selection set.
    pub async fn submit_commit(
        repo_id: String,
        message: String,
        amend: bool,
        sign_off: bool,
        sign: bool,
        expected_head: String,
        request_id: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let expected = if expected_head.is_empty() {
            None
        } else {
            Some(Some(expected_head))
        };
        let intent = STATUS_HANDLE.build_selection_commit_intent(&repo_id, expected, request_id);
        let request = CommitRequest {
            message,
            amend,
            sign_off,
            sign,
            selections: Vec::new(),
            intent: if intent.files.is_empty() {
                None
            } else {
                Some(intent)
            },
        };
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.submit_commit(&repo_id, request).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    /// Stage or unstage paths (`action`: `"stagePaths" | "unstagePaths" | "stageAll" | "unstageAll"`).
    pub async fn run_staging(
        repo_id: String,
        action: String,
        paths: Vec<String>,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let staging_action = match action.as_str() {
            "stageAll" => StagingAction::StageAll,
            "unstageAll" => StagingAction::UnstageAll,
            "stagePaths" => StagingAction::StagePaths,
            "unstagePaths" => StagingAction::UnstagePaths,
            "stageFile" => StagingAction::StageFile,
            "unstageFile" => StagingAction::UnstageFile,
            other => return Err(format!("Unsupported staging action: {other}")),
        };
        let request = StagingRequest {
            action: staging_action,
            path: if paths.len() == 1 {
                Some(paths[0].clone())
            } else {
                None
            },
            paths: if paths.is_empty() { None } else { Some(paths) },
        };
        let repo_id_for_inval = repo_id.clone();
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.submit_staging(&repo_id, request).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        SESSIONS.invalidate_repo_worktree_diffs(&repo_id_for_inval);
        Ok(task_to_dto(task))
    }

    /// Open a real file diff in the specified (or currently active) repository.
    pub async fn open_file_diff(path: String) -> Result<DesktopState, String> {
        let repo_id = STATE.borrow().repo_id.clone();
        Self::open_repo_file_diff(repo_id, path, false).await
    }

    /// Open a real file diff for a specific `repo_id` with hunk or full-file context.
    pub async fn open_repo_file_diff(
        repo_id: String,
        path: String,
        full_file: bool,
    ) -> Result<DesktopState, String> {
        let runtime = require_runtime()?;
        if repo_id.is_empty() {
            return Err("No repository is currently open".to_owned());
        }
        let handle = caller_handle(runtime)?;
        let repo_id_clone = repo_id.clone();
        let path_clone = path.clone();
        let context = if full_file {
            DiffContext::FullFile
        } else {
            DiffContext::Hunks
        };
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_file_diff(&repo_id_clone, &path_clone, DiffScope::WorkingTree, context)
                    .await
            })
            .await
            .map_err(|e| format!("Diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let session_id = format!("diff:{repo_id}:{path}");
        let session_id_bg = session_id.clone();
        let repo_id_bg = repo_id.clone();
        let session = runtime
            .tokio_handle
            .spawn_blocking(move || {
                build_diff_session_from_document(session_id_bg, repo_id_bg, &doc, &SESSIONS.syntax)
            })
            .await
            .map_err(|e| format!("Diff syntax worker failed: {e}"))?;
        let rows = session.rows.len() as u32;
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_diff_session = session_id;
            s.active_diff_path = path;
            s.active_diff_rows = rows;
            s.active_diff_build_ms = build_ms;
        });
        Ok(STATE.borrow().clone())
    }

    /// Read Tree-sitter AST structure outline for an active Rust diff session (synchronous fallback).
    pub fn read_diff_outline(session_id: String) -> Vec<StructureOutlineItemDto> {
        let Some(arc) = SESSIONS.get_diff(&session_id) else {
            return Vec::new();
        };
        let repo_id = arc
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .repo_id
            .clone();
        if !can_read_repo_soft(&repo_id) {
            return Vec::new();
        }
        read_diff_structure_outline(&session_id)
    }

    /// Read Tree-sitter AST structure outline asynchronously on a background worker thread so
    /// switching files never blocks the 120Hz GPUI main render loop.
    pub async fn read_diff_outline_async(
        session_id: String,
    ) -> Result<Vec<StructureOutlineItemDto>, String> {
        let Some(arc) = SESSIONS.get_diff(&session_id) else {
            return Ok(Vec::new());
        };
        {
            let guard = arc.read().unwrap_or_else(|e| e.into_inner());
            if !can_read_repo_soft(&guard.repo_id) {
                return Ok(Vec::new());
            }
            if let Some(ref cached) = guard.cached_outline {
                return Ok(cached.clone());
            }
            if guard.language.is_none() {
                return Ok(Vec::new());
            }
        }
        let runtime = require_runtime()?;
        let items = runtime
            .tokio_handle
            .spawn_blocking(move || read_diff_structure_outline(&session_id))
            .await
            .map_err(|e| format!("Diff outline worker failed: {e}"))?;
        Ok(items)
    }

    /// List branches for a repository using fast zero-subprocess libgit2 listing (B-03).
    pub async fn list_branches(repo_id: String) -> Result<Vec<BranchDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let snapshot = runtime
            .tokio_handle
            .spawn(async move { handle.list_branches_fast(&repo_id).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(snapshot
            .branches
            .into_iter()
            .map(|b| BranchDto {
                name: b.name,
                full_name: b.full_name,
                kind: match b.kind {
                    BranchKind::Local => "local".to_owned(),
                    BranchKind::Remote => "remote".to_owned(),
                },
                oid: b.oid,
                is_current: b.is_current,
                is_favorite: b.is_favorite,
                ahead: b.ahead.unwrap_or(0) as u32,
                behind: b.behind.unwrap_or(0) as u32,
                upstream: b.upstream.unwrap_or_default(),
                worktree_path: b.worktree_path.unwrap_or_default(),
            })
            .collect())
    }

    /// Load a real repository's commit history page & refs into `NativeCommitGraph` Rust memory.
    pub async fn load_history(
        repo_id: String,
        offset: u32,
        limit: u32,
        branch_filter: String,
        search_query: String,
    ) -> Result<HistoryPageMetaDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let id_clone = repo_id.clone();
        let filters = HistoryFilters {
            branch: if branch_filter.is_empty() {
                None
            } else {
                Some(branch_filter)
            },
            message: if search_query.is_empty() {
                None
            } else {
                Some(search_query)
            },
            ..Default::default()
        };
        let (page, refs) = runtime
            .tokio_handle
            .spawn(async move {
                let page_fut = handle.list_commit_history(
                    &id_clone,
                    offset as usize,
                    (limit as usize).clamp(1, 100),
                    &filters,
                );
                let refs_fut = handle.read_refs(&id_clone);
                tokio::join!(page_fut, refs_fut)
            })
            .await
            .map_err(|e| format!("History worker failed: {e}"))?;
        let page = page.map_err(|e| e.to_string())?;
        let refs = refs.ok();
        let repo_id_bg = repo_id.clone();
        let append = offset > 0;
        let meta = runtime
            .tokio_handle
            .spawn_blocking(move || {
                load_real_history_page(&repo_id_bg, &page, refs.as_ref(), append)
            })
            .await
            .map_err(|e| format!("History layout worker failed: {e}"))?;
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_graph_id = meta.graph_id.clone();
            s.active_graph_commits = meta.total_loaded;
            s.active_graph_layout_ms = meta.layout_ms;
        });
        Ok(meta)
    }

    /// Read a viewport slice of loaded commits from a `CommitGraphData` handle.
    pub fn read_commit_slice(graph_id: String, start: u32, count: u32) -> Vec<CommitRowDto> {
        if !is_main_capability_soft() {
            return Vec::new();
        }
        read_commit_slice(&graph_id, start as usize, count as usize)
    }

    /// Open a real 3-way conflict file for a waiting workflow task into `NativeConflictView`.
    pub async fn open_conflict_session(
        repo_id: String,
        task_id: String,
        path: String,
    ) -> Result<ConflictSessionMetaDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let file = runtime
            .tokio_handle
            .spawn(async move { handle.read_conflict_file(&repo_id, &task_id, &path).await })
            .await
            .map_err(|e| format!("Conflict worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let meta = runtime
            .tokio_handle
            .spawn_blocking(move || open_conflict_file_session(&file))
            .await
            .map_err(|e| format!("Conflict parse worker failed: {e}"))?;
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_conflict_session = meta.session_id.clone();
            s.active_conflict_blocks = meta.remaining_blocks;
            s.active_conflict_dirty = meta.dirty;
            s.active_conflict_eol = meta.eol_summary.clone();
        });
        Ok(meta)
    }

    /// List active & recent background tasks directly in-process.
    pub async fn list_tasks() -> Result<Vec<TaskDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let tasks = runtime
            .tokio_handle
            .spawn(async move { handle.list_tasks().await })
            .await
            .map_err(|e| format!("Task worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(tasks.into_iter().map(task_to_dto).collect())
    }

    /// Generate a fresh N-line Rust diff benchmark session (`10_000` or `50_000` lines).
    pub fn load_benchmark_diff(lines: u32) -> DesktopState {
        if !is_main_capability_soft() {
            return Self::snapshot();
        }
        let count = (lines as usize).clamp(100, 100_000);
        let session_id = format!("bench-diff-{count}");
        let session = build_benchmark_diff(session_id.clone(), count, &SESSIONS.syntax);
        let rows = session.rows.len() as u32;
        let path = session.path.clone();
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_diff_session = session_id;
            s.active_diff_path = path;
            s.active_diff_rows = rows;
            s.active_diff_build_ms = build_ms;
        });
        STATE.borrow().clone()
    }

    /// Generate an N-commit synthetic DAG benchmark session (`100_000` commits).
    pub fn load_benchmark_graph(commits: u32) -> DesktopState {
        if !is_main_capability_soft() {
            return Self::snapshot();
        }
        let count = (commits as usize).clamp(100, 200_000);
        let graph_id = format!("bench-graph-{count}");
        let graph = build_benchmark_graph(graph_id.clone(), count);
        let total = graph.nodes.len() as u32;
        let layout_ms = graph.layout_ms;
        SESSIONS.put_graph(graph);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_graph_id = graph_id;
            s.active_graph_commits = total;
            s.active_graph_layout_ms = layout_ms;
        });
        STATE.borrow().clone()
    }

    /// Apply a conflict resolution action (`ours`, `theirs`, `both`, `smartMerge`, `undo`, `redo`).
    pub fn conflict_action(action: String, block_index: u32) -> DesktopState {
        if !is_main_capability_soft() {
            return Self::snapshot();
        }
        let session_id = STATE.borrow().active_conflict_session.clone();
        if let Some((blocks, dirty, _undo, _redo, eol)) =
            apply_conflict_action(&session_id, &action, block_index as usize)
        {
            STATE.send_modify(|s| {
                s.revision += 1;
                s.active_conflict_blocks = blocks as u32;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol;
            });
        }
        STATE.borrow().clone()
    }

    /// Subscribe to fine-grained desktop state revision updates.
    pub fn on(
        event: String,
        listener: Callback<DesktopState>,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        if event != "change" {
            return Err(format!("Unknown GitCrest event: `{event}`"));
        }
        let is_main = matches!(caller_capability()?, WindowCapability::MainReadWrite);
        let listener = Rc::new(RefCell::new(Some(listener)));
        let held = listener.clone();
        let sanitize = move |full: DesktopState| {
            if is_main {
                full
            } else {
                DesktopState {
                    revision: full.revision,
                    repo_id: String::new(),
                    repo_path: String::new(),
                    branch: String::new(),
                    total_files: 0,
                    total_branches: 0,
                    open_ms: 0.0,
                    active_diff_session: String::new(),
                    active_diff_path: String::new(),
                    active_diff_rows: 0,
                    active_diff_build_ms: 0.0,
                    active_graph_id: String::new(),
                    active_graph_commits: 0,
                    active_graph_layout_ms: 0.0,
                    active_conflict_session: String::new(),
                    active_conflict_blocks: 0,
                    active_conflict_dirty: false,
                    active_conflict_eol: String::new(),
                    cold_start_ms: full.cold_start_ms,
                }
            }
        };
        cx.start(async move {
            let mut rx = STATE.subscribe();
            let initial = sanitize(rx.borrow_and_update().clone());
            if let Some(cb) = held.borrow().as_ref() {
                cb.post(initial);
            }
            while rx.changed().await.is_ok() {
                let next = sanitize(rx.borrow_and_update().clone());
                if let Some(cb) = held.borrow().as_ref() {
                    cb.post(next);
                } else {
                    break;
                }
            }
        });
        Ok(Stop::new(move || {
            listener.borrow_mut().take();
        }))
    }

    /// Subscribe to fine-grained `EventBus` domain events scoped to a single `repo_id`.
    /// Only fires when `event.repo_id == repo_id` (or `events.resync`), eliminating cross-tab storms.
    pub fn on_repo_event(
        repo_id: String,
        listener: Callback<RepoEventDto>,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        let _ = require_repo_read_capability(&repo_id)?;
        let listener = Rc::new(RefCell::new(Some(listener)));
        let held = listener.clone();
        cx.start(async move {
            let mut rx = EVENT_BRIDGE.subscribe();
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        if ev.repo_id == repo_id || ev.event_type == "events.resync" {
                            if let Some(cb) = held.borrow().as_ref() {
                                cb.post(ev);
                            } else {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        if let Some(cb) = held.borrow().as_ref() {
                            cb.post(EVENT_BRIDGE.make_resync_event(repo_id.clone(), skipped));
                        } else {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        Ok(Stop::new(move || {
            listener.borrow_mut().take();
        }))
    }

    /// Subscribe to global / task / account `EventBus` notifications.
    pub fn on_global_event(
        listener: Callback<RepoEventDto>,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        require_main_capability()?;
        let listener = Rc::new(RefCell::new(Some(listener)));
        let held = listener.clone();
        cx.start(async move {
            let mut rx = EVENT_BRIDGE.subscribe();
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        if let Some(cb) = held.borrow().as_ref() {
                            cb.post(ev);
                        } else {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        if let Some(cb) = held.borrow().as_ref() {
                            cb.post(EVENT_BRIDGE.make_resync_event(String::new(), skipped));
                        } else {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        Ok(Stop::new(move || {
            listener.borrow_mut().take();
        }))
    }

    // -------------------------------------------------------------------------
    // Phase 3: Native Host Windowing, File Dialogs, Clipboard, Reveal & Theme
    // -------------------------------------------------------------------------

    /// Open or reuse a standalone read-only GPUI `DiffWindow` scoped to `repo_id`.
    pub fn open_diff_window(
        repo_id: String,
        path: String,
        scope: String,
        commit_oid: String,
        from_oid: String,
        to_oid: String,
    ) -> Result<bool, String> {
        require_main_capability()?;
        send_host_command(HostCommand::OpenDiffWindow(DiffWindowOpenRequest {
            repo_id,
            path,
            scope,
            commit_oid,
            from_oid,
            to_oid,
        }))?;
        Ok(true)
    }

    /// Synchronize native GPUI theme (`ThemeMode::Dark` / `Light`) across all open windows.
    pub fn set_native_theme(dark: bool) -> Result<bool, String> {
        require_main_capability()?;
        crate::theme::set_default_for_mode(dark);
        send_host_command(HostCommand::SetThemeDark(dark))?;
        Ok(true)
    }

    /// Read persisted `appearance.json` preferences (empty string when unset).
    pub fn read_appearance_json() -> Result<String, String> {
        let _ = caller_capability()?;
        Ok(crate::theme::read_appearance_json())
    }

    /// Persist `appearance.json` preferences atomically beside `gitcrest.sqlite`.
    pub fn write_appearance_json(json: String) -> Result<bool, String> {
        require_main_capability()?;
        crate::theme::write_appearance_json(&json)
    }

    /// Apply a full resolved theme palette to all 120Hz GPUI views and broadcast to secondary windows.
    pub fn sync_native_appearance(payload_json: String) -> Result<bool, String> {
        require_main_capability()?;
        let dark = crate::theme::apply_native_palette_json(&payload_json)?;
        send_host_command(HostCommand::SyncAppearance { dark, payload_json })?;
        Ok(true)
    }

    /// Broadcast active UI locale (`"en"` | `"zh"`) to all secondary windows (`DiffWindow`, `ConflictWindow`).
    pub fn sync_locale(locale: String) -> Result<bool, String> {
        require_main_capability()?;
        crate::theme::set_native_locale(&locale);
        send_host_command(HostCommand::SyncLocale(locale))?;
        Ok(true)
    }

    /// Notify native GPUI views whether an NSH overlay/popover/dialog is currently open so
    /// hosted native views do not intercept clicks meant for overlays drawn above them.
    pub fn set_overlay_active(active: bool) -> Result<bool, String> {
        require_main_capability()?;
        crate::set_overlay_active(active);
        Ok(active)
    }

    /// Window-scoped overlay state (`"main"` | `"diff"` | `"conflict"`) so a modal in one OS window
    /// never freezes pointer/scroll input in another.
    pub fn set_overlay_active_for(role: String, active: bool) -> Result<bool, String> {
        match (caller_capability()?, role.as_str()) {
            (WindowCapability::MainReadWrite, _) => {}
            (WindowCapability::DiffReadOnly { .. }, "diff") => {}
            (WindowCapability::ConflictSession { .. }, "conflict") => {}
            _ => {
                return Err(
                    "Permission denied: window cannot mutate another window role's overlay state"
                        .to_owned(),
                );
            }
        }
        crate::set_overlay_active_for(&role, active);
        Ok(active)
    }

    /// Read versioned `preferences.json` (runs one-time read-only Electron v0.1.13 migration).
    pub fn read_preferences_json() -> Result<String, String> {
        let _ = caller_capability()?;
        Ok(crate::preferences::read_preferences_json())
    }

    /// Atomically persist versioned `preferences.json` beside `gitcrest.sqlite`.
    pub fn write_preferences_json(json: String) -> Result<bool, String> {
        require_main_capability()?;
        crate::preferences::write_preferences_json(&json)
    }

    pub async fn get_task_retention_days() -> Result<u32, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.get_task_retention_days().await })
            .await
            .map_err(|e| format!("Task settings worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    pub async fn set_task_retention_days(days: u32) -> Result<u32, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.set_task_retention_days(days).await })
            .await
            .map_err(|e| format!("Task settings worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    /// Open a native OS directory picker dialog (returns chosen path or empty string if cancelled).
    pub async fn choose_folder(title: String) -> Result<String, String> {
        require_main_capability()?;
        let (tx, rx) = oneshot::channel();
        send_host_command(HostCommand::ChooseFolder { title, reply: tx })?;
        Ok(rx.await.ok().flatten().unwrap_or_default())
    }

    /// Open a native OS save dialog and write text content (e.g., exported `.patch` file).
    pub async fn save_text_file(suggested_name: String, content: String) -> Result<String, String> {
        require_main_capability()?;
        let (tx, rx) = oneshot::channel();
        send_host_command(HostCommand::SaveTextFile {
            suggested_name,
            content,
            reply: tx,
        })?;
        match rx.await {
            Ok(Ok(Some(path))) => Ok(path),
            Ok(Ok(None)) => Ok(String::new()),
            Ok(Err(err)) => Err(err),
            Err(_) => Err("Save dialog did not respond".to_owned()),
        }
    }

    pub fn copy_to_clipboard(text: String) -> Result<bool, String> {
        let _ = caller_capability()?;
        send_host_command(HostCommand::CopyToClipboard(text))?;
        Ok(true)
    }

    pub fn reveal_in_folder(path: String) -> Result<bool, String> {
        require_main_capability()?;
        send_host_command(HostCommand::RevealInFolder(path))?;
        Ok(true)
    }

    pub fn open_external_url(url: String) -> Result<bool, String> {
        require_main_capability()?;
        send_host_command(HostCommand::OpenExternalUrl(url))?;
        Ok(true)
    }

    /// Launch a user-configured external editor or terminal for `target_path` (main window only).
    pub fn open_in_external_tool(command: String, target_path: String) -> Result<bool, String> {
        require_main_capability()?;
        if command.trim().is_empty() || target_path.trim().is_empty() {
            return Err("External tool command and target path are required".to_owned());
        }
        send_host_command(HostCommand::LaunchExternalTool {
            command,
            target_path,
        })?;
        Ok(true)
    }

    // -------------------------------------------------------------------------
    // Phase 3: Scoped Diff (WorkingTree / Index / Commit / Range), ImageDiff & Blame
    // -------------------------------------------------------------------------

    /// Open a working-tree or index file diff strictly validated against the caller window's native `WindowCapability`.
    pub async fn open_scoped_file_diff(
        repo_id: String,
        path: String,
        scope: String,
        full_file: bool,
        _read_only: bool,
    ) -> Result<DiffOpenResultDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let session_id = format!(
            "diff:{}:{}:{}:{}",
            repo_id,
            scope,
            if full_file { "full" } else { "hunks" },
            path
        );
        let current_rev = EVENT_BRIDGE.repo_revision(&repo_id);

        // Fast-path LRU cache hit for unchanged working-tree/index files (zero git spawn, zero re-highlight).
        if let Some(cached_arc) = SESSIONS.get_diff(&session_id) {
            let hit = {
                let guard = cached_arc.read().unwrap_or_else(|e| e.into_inner());
                if !guard.stale && guard.repo_revision == current_rev {
                    Some((
                        guard.rows.len() as u32,
                        guard.added_count as u32,
                        guard.removed_count as u32,
                    ))
                } else {
                    None
                }
            };
            if let Some((rows, added_count, removed_count)) = hit {
                SESSIONS.touch_diff(&session_id);
                return Ok(DiffOpenResultDto {
                    session_id,
                    path,
                    scope,
                    rows,
                    added_count,
                    removed_count,
                    build_ms: 0.0,
                });
            }
        }

        let handle = runtime.engine.scoped(cap);
        let diff_scope = match scope.as_str() {
            "index" => DiffScope::Index,
            "commit" => DiffScope::Commit,
            _ => DiffScope::WorkingTree,
        };
        let context = if full_file {
            DiffContext::FullFile
        } else {
            DiffContext::Hunks
        };
        let repo_id_clone = repo_id.clone();
        let path_clone = path.clone();
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_file_diff(&repo_id_clone, &path_clone, diff_scope, context)
                    .await
            })
            .await
            .map_err(|e| format!("Diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let session_id_bg = session_id.clone();
        let repo_id_bg = repo_id.clone();
        let mut session = runtime
            .tokio_handle
            .spawn_blocking(move || {
                build_diff_session_from_document(session_id_bg, repo_id_bg, &doc, &SESSIONS.syntax)
            })
            .await
            .map_err(|e| format!("Diff syntax worker failed: {e}"))?;
        session.repo_revision = current_rev;
        let stored = SESSIONS.put_diff(session);
        let session = stored.read().unwrap_or_else(|e| e.into_inner());
        let rows = session.rows.len() as u32;
        let added_count = session.added_count as u32;
        let removed_count = session.removed_count as u32;
        let build_ms = session.build_ms;
        Ok(DiffOpenResultDto {
            session_id,
            path,
            scope,
            rows,
            added_count,
            removed_count,
            build_ms,
        })
    }

    /// Open a commit file diff in Rust memory (used by History CommitInspector and DiffWindow).
    pub async fn open_commit_file_diff(
        repo_id: String,
        oid: String,
        path: String,
        full_file: bool,
        _read_only: bool,
    ) -> Result<DiffOpenResultDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let session_id = format!(
            "commit-diff:{}:{}:{}:{}",
            repo_id,
            oid,
            if full_file { "full" } else { "hunks" },
            path
        );

        // Commit objects are immutable — reuse cached highlighted session in < 0.1ms.
        if let Some(cached_arc) = SESSIONS.get_diff(&session_id) {
            let (rows, added_count, removed_count) = {
                let guard = cached_arc.read().unwrap_or_else(|e| e.into_inner());
                (
                    guard.rows.len() as u32,
                    guard.added_count as u32,
                    guard.removed_count as u32,
                )
            };
            SESSIONS.touch_diff(&session_id);
            return Ok(DiffOpenResultDto {
                session_id,
                path,
                scope: "commit".to_owned(),
                rows,
                added_count,
                removed_count,
                build_ms: 0.0,
            });
        }

        let handle = runtime.engine.scoped(cap);
        let context = if full_file {
            DiffContext::FullFile
        } else {
            DiffContext::Hunks
        };
        let repo_id_clone = repo_id.clone();
        let oid_clone = oid.clone();
        let path_clone = path.clone();
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_commit_file_diff(&repo_id_clone, &oid_clone, &path_clone, context)
                    .await
            })
            .await
            .map_err(|e| format!("Commit diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let session_id_bg = session_id.clone();
        let repo_id_bg = repo_id.clone();
        let session = runtime
            .tokio_handle
            .spawn_blocking(move || {
                build_diff_session_from_document(session_id_bg, repo_id_bg, &doc, &SESSIONS.syntax)
            })
            .await
            .map_err(|e| format!("Commit diff syntax worker failed: {e}"))?;
        let rows = session.rows.len() as u32;
        let added_count = session.added_count as u32;
        let removed_count = session.removed_count as u32;
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        Ok(DiffOpenResultDto {
            session_id,
            path,
            scope: "commit".to_owned(),
            rows,
            added_count,
            removed_count,
            build_ms,
        })
    }

    /// Open a range file diff (`from_oid..to_oid` or `from_oid..WORKTREE`) in Rust memory.
    pub async fn open_range_file_diff(
        repo_id: String,
        from_oid: String,
        to_oid: String,
        path: String,
        full_file: bool,
        _read_only: bool,
    ) -> Result<DiffOpenResultDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let session_id = format!(
            "range-diff:{}:{}:{}:{}:{}",
            repo_id,
            from_oid,
            to_oid,
            if full_file { "full" } else { "hunks" },
            path
        );

        // Commit-to-commit ranges are immutable — hit LRU cache directly.
        if !to_oid.is_empty()
            && let Some(cached_arc) = SESSIONS.get_diff(&session_id)
        {
            let (rows, added_count, removed_count) = {
                let guard = cached_arc.read().unwrap_or_else(|e| e.into_inner());
                (
                    guard.rows.len() as u32,
                    guard.added_count as u32,
                    guard.removed_count as u32,
                )
            };
            SESSIONS.touch_diff(&session_id);
            return Ok(DiffOpenResultDto {
                session_id,
                path,
                scope: "range".to_owned(),
                rows,
                added_count,
                removed_count,
                build_ms: 0.0,
            });
        }

        let handle = runtime.engine.scoped(cap);
        let context = if full_file {
            DiffContext::FullFile
        } else {
            DiffContext::Hunks
        };
        let repo_id_clone = repo_id.clone();
        let from_clone = from_oid.clone();
        let to_clone = if to_oid.is_empty() {
            None
        } else {
            Some(to_oid.clone())
        };
        let path_clone = path.clone();
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_range_file_diff(
                        &repo_id_clone,
                        &from_clone,
                        to_clone.as_deref(),
                        &path_clone,
                        context,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Range diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let session_id_bg = session_id.clone();
        let repo_id_bg = repo_id.clone();
        let session = runtime
            .tokio_handle
            .spawn_blocking(move || {
                build_diff_session_from_document(session_id_bg, repo_id_bg, &doc, &SESSIONS.syntax)
            })
            .await
            .map_err(|e| format!("Range diff syntax worker failed: {e}"))?;
        let rows = session.rows.len() as u32;
        let added_count = session.added_count as u32;
        let removed_count = session.removed_count as u32;
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        Ok(DiffOpenResultDto {
            session_id,
            path,
            scope: "range".to_owned(),
            rows,
            added_count,
            removed_count,
            build_ms,
        })
    }

    /// Load old and new image versions as base64 data URIs for GPUI `<Image>` comparison.
    pub async fn read_image_diff(
        repo_id: String,
        path: String,
        scope: String,
        commit_oid: String,
        _read_only: bool,
    ) -> Result<ImageDiffDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let handle = runtime.engine.scoped(cap);
        let diff_scope = match scope.as_str() {
            "index" => DiffScope::Index,
            "commit" => DiffScope::Commit,
            _ => DiffScope::WorkingTree,
        };
        let oid_opt = if commit_oid.is_empty() {
            None
        } else {
            Some(commit_oid)
        };
        let pair = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_image_diff(&repo_id, &path, diff_scope, oid_opt.as_deref(), None)
                    .await
            })
            .await
            .map_err(|e| format!("Image diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(image_diff_to_dto(pair))
    }

    /// Read Git blame annotations for a file (capability-checked for Main & DiffReadOnly).
    pub async fn read_file_blame(
        repo_id: String,
        path: String,
        revision: String,
        _read_only: bool,
    ) -> Result<Vec<BlameLineDto>, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let handle = runtime.engine.scoped(cap);
        let rev_opt = if revision.is_empty() {
            None
        } else {
            Some(revision)
        };
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_file_blame(&repo_id, &path, rev_opt.as_deref())
                    .await
            })
            .await
            .map_err(|e| format!("Blame worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(blame_to_dtos(doc))
    }

    /// Read sibling status file paths for a repository (validated against caller `WindowCapability`).
    pub async fn list_diff_window_status_paths(repo_id: String) -> Result<Vec<String>, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let handle = runtime.engine.scoped(cap);
        let snapshot = runtime
            .tokio_handle
            .spawn(async move { handle.status_snapshot_fast(&repo_id, false).await })
            .await
            .map_err(|e| format!("Status worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(snapshot.files.into_iter().map(|f| f.path).collect())
    }

    // -------------------------------------------------------------------------
    // Phase 3: Interactive Line Staging, Discard, Undo, Ignore, Shelve, AI Assistant
    // -------------------------------------------------------------------------

    /// Stage or unstage the rows currently selected inside `<NativeDiffView />`.
    pub async fn stage_selected_diff_lines(
        repo_id: String,
        session_id: String,
        scope: String,
        unstage: bool,
    ) -> Result<TaskDto, String> {
        require_main_capability()?;
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let (path, hunk_rows) = {
            let Some(arc) = SESSIONS.get_diff(&session_id) else {
                return Err("Diff session not found".to_owned());
            };
            let guard = arc.read().unwrap();
            let mut pairs: Vec<(usize, Option<usize>)> = guard
                .selected_rows
                .iter()
                .filter_map(|&idx| guard.rows.get(idx))
                .filter(|r| !r.is_hunk_header && r.is_change)
                .map(|r| (r.hunk_index, r.hunk_row_index))
                .collect();
            pairs.sort();
            pairs.dedup();
            (guard.path.clone(), pairs)
        };
        if hunk_rows.is_empty() {
            return Err("Click changed lines in the diff viewer to select them first.".to_owned());
        }
        let diff_scope = if scope == "index" {
            DiffScope::Index
        } else {
            DiffScope::WorkingTree
        };
        let repo_id_for_inval = repo_id.clone();
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .stage_diff_patch(&repo_id, &path, diff_scope, hunk_rows, unstage)
                    .await
            })
            .await
            .map_err(|e| format!("Partial staging worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        SESSIONS.invalidate_repo_worktree_diffs(&repo_id_for_inval);
        if let Some(arc) = SESSIONS.get_diff(&session_id) {
            arc.write()
                .unwrap_or_else(|e| e.into_inner())
                .selected_rows
                .clear();
        }
        Ok(task_to_dto(task))
    }

    /// Stage or unstage an entire hunk (`hunk_index`) directly from a `<NativeDiffView />` hunk header.
    pub async fn stage_diff_hunk(
        repo_id: String,
        session_id: String,
        scope: String,
        hunk_index: u32,
        unstage: bool,
    ) -> Result<TaskDto, String> {
        require_main_capability()?;
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let target_hunk = hunk_index as usize;
        let (path, hunk_rows) = {
            let Some(arc) = SESSIONS.get_diff(&session_id) else {
                return Err("Diff session not found".to_owned());
            };
            let guard = arc.read().unwrap_or_else(|e| e.into_inner());
            let mut pairs: Vec<(usize, Option<usize>)> = guard
                .rows
                .iter()
                .filter(|r| r.hunk_index == target_hunk && !r.is_hunk_header && r.is_change)
                .map(|r| (r.hunk_index, r.hunk_row_index))
                .collect();
            pairs.sort();
            pairs.dedup();
            (guard.path.clone(), pairs)
        };
        if hunk_rows.is_empty() {
            return Err("No stageable changes found in this hunk.".to_owned());
        }
        let diff_scope = if scope == "index" {
            DiffScope::Index
        } else {
            DiffScope::WorkingTree
        };
        let repo_id_for_inval = repo_id.clone();
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .stage_diff_patch(&repo_id, &path, diff_scope, hunk_rows, unstage)
                    .await
            })
            .await
            .map_err(|e| format!("Hunk staging worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        SESSIONS.invalidate_repo_worktree_diffs(&repo_id_for_inval);
        if let Some(arc) = SESSIONS.get_diff(&session_id) {
            let mut guard = arc.write().unwrap_or_else(|e| e.into_inner());
            let target_indices: std::collections::HashSet<usize> = guard
                .rows
                .iter()
                .enumerate()
                .filter(|(_, r)| r.hunk_index == target_hunk)
                .map(|(i, _)| i)
                .collect();
            guard
                .selected_rows
                .retain(|idx| !target_indices.contains(idx));
        }
        Ok(task_to_dto(task))
    }

    pub async fn discard_file_changes(repo_id: String, path: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let repo_id_for_inval = repo_id.clone();
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.discard_file_changes(&repo_id, &path).await })
            .await
            .map_err(|e| format!("Discard worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        SESSIONS.invalidate_repo_worktree_diffs(&repo_id_for_inval);
        Ok(task_to_dto(task))
    }

    pub async fn undo_recent_operation(repo_id: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let repo_id_for_inval = repo_id.clone();
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.undo_recent_operation(&repo_id).await })
            .await
            .map_err(|e| format!("Undo worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        SESSIONS.invalidate_repo_worktree_diffs(&repo_id_for_inval);
        Ok(task_to_dto(task))
    }

    pub async fn preview_ignore_rule(
        repo_id: String,
        path: String,
        mode: String,
        target: String,
    ) -> Result<IgnoreRuleDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let ignore_mode = match mode.as_str() {
            "extension" => IgnoreMode::Extension,
            "folder" => IgnoreMode::Folder,
            _ => IgnoreMode::File,
        };
        let ignore_target = if target == "exclude" {
            IgnoreTarget::Exclude
        } else {
            IgnoreTarget::Gitignore
        };
        let rule = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .preview_ignore_rule(&repo_id, &path, ignore_mode, ignore_target)
                    .await
            })
            .await
            .map_err(|e| format!("Ignore preview worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ignore_rule_to_dto(rule))
    }

    pub async fn add_ignore_rule(
        repo_id: String,
        path: String,
        mode: String,
        target: String,
    ) -> Result<IgnoreRuleDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let ignore_mode = match mode.as_str() {
            "extension" => IgnoreMode::Extension,
            "folder" => IgnoreMode::Folder,
            _ => IgnoreMode::File,
        };
        let ignore_target = if target == "exclude" {
            IgnoreTarget::Exclude
        } else {
            IgnoreTarget::Gitignore
        };
        let rule = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .add_ignore_rule(&repo_id, &path, ignore_mode, ignore_target)
                    .await
            })
            .await
            .map_err(|e| format!("Ignore write worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ignore_rule_to_dto(rule))
    }

    pub async fn quick_shelve(
        repo_id: String,
        name: String,
        paths: Vec<String>,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let effective_paths = if paths.is_empty() {
            STATUS_HANDLE.selected_paths(&repo_id)
        } else {
            paths
        };
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .quick_shelve_paths(&repo_id, &name, effective_paths)
                    .await
            })
            .await
            .map_err(|e| format!("Shelve worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn generate_commit_message(
        repo_id: String,
        summary_mode: bool,
    ) -> Result<CommitSuggestionDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let selected = STATUS_HANDLE.selected_paths(&repo_id);
        let suggestion = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .generate_commit_message(&repo_id, selected, summary_mode)
                    .await
            })
            .await
            .map_err(|e| format!("AI assistant worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(suggestion_to_dto(suggestion))
    }

    // -------------------------------------------------------------------------
    // Phase 3: Remotes (Fetch / Push / Pull)
    // -------------------------------------------------------------------------

    pub async fn fetch_repo(repo_id: String, prune: bool, all: bool) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.fetch_repository(&repo_id, prune, all).await })
            .await
            .map_err(|e| format!("Fetch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn push_repo(repo_id: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.push_current_branch(&repo_id).await })
            .await
            .map_err(|e| format!("Push worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn pull_repo(repo_id: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.pull_current_branch(&repo_id).await })
            .await
            .map_err(|e| format!("Pull worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    // -------------------------------------------------------------------------
    // Phase 3: History Search (FTS), Commit Inspector, Patch, Branches, Worktrees,
    // Tags, Reflog, Submodules, Compare & Commit Actions
    // -------------------------------------------------------------------------

    pub async fn load_history_filtered(
        repo_id: String,
        offset: u32,
        limit: u32,
        branch_filter: String,
        message_query: String,
        author_query: String,
        path_query: String,
    ) -> Result<HistoryPageMetaDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let id_clone = repo_id.clone();
        let filters = HistoryFilters {
            branch: (!branch_filter.trim().is_empty()).then(|| branch_filter.trim().to_owned()),
            message: (!message_query.trim().is_empty()).then(|| message_query.trim().to_owned()),
            author: (!author_query.trim().is_empty()).then(|| author_query.trim().to_owned()),
            path: (!path_query.trim().is_empty()).then(|| path_query.trim().to_owned()),
            ..Default::default()
        };
        let (page, refs) = runtime
            .tokio_handle
            .spawn(async move {
                let page_fut = handle.list_commit_history(
                    &id_clone,
                    offset as usize,
                    (limit as usize).clamp(1, 100),
                    &filters,
                );
                let refs_fut = handle.read_refs(&id_clone);
                tokio::join!(page_fut, refs_fut)
            })
            .await
            .map_err(|e| format!("History worker failed: {e}"))?;
        let page = page.map_err(|e| e.to_string())?;
        let refs = refs.ok();
        let repo_id_bg = repo_id.clone();
        let append = offset > 0;
        let meta = runtime
            .tokio_handle
            .spawn_blocking(move || {
                load_real_history_page(&repo_id_bg, &page, refs.as_ref(), append)
            })
            .await
            .map_err(|e| format!("History layout worker failed: {e}"))?;
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_graph_id = meta.graph_id.clone();
            s.active_graph_commits = meta.total_loaded;
            s.active_graph_layout_ms = meta.layout_ms;
        });
        Ok(meta)
    }

    pub async fn read_commit_detail(
        repo_id: String,
        oid: String,
        _read_only: bool,
    ) -> Result<CommitDetailDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let handle = runtime.engine.scoped(cap);
        let detail = runtime
            .tokio_handle
            .spawn(async move { handle.read_commit_detail(&repo_id, &oid).await })
            .await
            .map_err(|e| format!("Commit detail worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(commit_detail_to_dto(detail))
    }

    pub async fn read_commit_patch(repo_id: String, oid: String) -> Result<CommitPatchDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let patch = runtime
            .tokio_handle
            .spawn(async move { handle.read_commit_patch(&repo_id, &oid, None).await })
            .await
            .map_err(|e| format!("Commit patch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(commit_patch_to_dto(patch))
    }

    pub async fn switch_branch(
        repo_id: String,
        name: String,
        remote: bool,
        commit: bool,
        carry_changes: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .switch_branch(&repo_id, &name, remote, commit, carry_changes)
                    .await
            })
            .await
            .map_err(|e| format!("Branch switch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn create_branch(
        repo_id: String,
        name: String,
        checkout: bool,
        start_point: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let sp = (!start_point.trim().is_empty()).then(|| start_point.trim().to_owned());
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.create_branch(&repo_id, &name, checkout, sp).await })
            .await
            .map_err(|e| format!("Create branch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn delete_branch(
        repo_id: String,
        name: String,
        allow_unmerged: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.delete_branch(&repo_id, &name, allow_unmerged).await })
            .await
            .map_err(|e| format!("Delete branch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn set_branch_favorite(
        repo_id: String,
        full_name: String,
        favorite: bool,
    ) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .set_branch_favorite(&repo_id, &full_name, favorite)
                    .await
            })
            .await
            .map_err(|e| format!("Branch favorite worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn list_worktrees(repo_id: String) -> Result<Vec<WorktreeDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let list = runtime
            .tokio_handle
            .spawn(async move { handle.list_worktrees(&repo_id).await })
            .await
            .map_err(|e| format!("Worktree worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(list.into_iter().map(worktree_to_dto).collect())
    }

    pub async fn add_worktree(
        repo_id: String,
        branch: String,
        path: String,
        from_remote: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .add_worktree(&repo_id, &branch, &path, from_remote)
                    .await
            })
            .await
            .map_err(|e| format!("Add worktree worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn remove_worktree(
        repo_id: String,
        path: String,
        force: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.remove_worktree(&repo_id, &path, force).await })
            .await
            .map_err(|e| format!("Remove worktree worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn list_tags(repo_id: String, filter: String) -> Result<Vec<TagDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let page = runtime
            .tokio_handle
            .spawn(async move {
                let f = (!filter.trim().is_empty()).then_some(filter.trim());
                handle.list_tags(&repo_id, f, 0, 200).await
            })
            .await
            .map_err(|e| format!("Tag list worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(tag_page_to_dtos(page))
    }

    pub async fn create_tag(
        repo_id: String,
        oid: String,
        name: String,
        message: String,
    ) -> Result<TagDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let created = runtime
            .tokio_handle
            .spawn(async move { handle.create_tag(&repo_id, &oid, &name, &message).await })
            .await
            .map_err(|e| format!("Create tag worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(created_tag_to_dto(created))
    }

    pub async fn delete_tag(
        repo_id: String,
        name: String,
        expected_target_oid: String,
    ) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .delete_tag(&repo_id, &name, &expected_target_oid)
                    .await
            })
            .await
            .map_err(|e| format!("Delete tag worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn read_reflog(
        repo_id: String,
        reference: String,
        offset: u32,
        limit: u32,
    ) -> Result<ReflogPageDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let page = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_reflog(&repo_id, &reference, offset as usize, limit as usize)
                    .await
            })
            .await
            .map_err(|e| format!("Reflog worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(reflog_page_to_dto(page))
    }

    pub async fn list_submodules(repo_id: String) -> Result<Vec<SubmoduleDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let items = runtime
            .tokio_handle
            .spawn(async move { handle.list_submodules(&repo_id).await })
            .await
            .map_err(|e| format!("Submodule worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(items.into_iter().map(submodule_to_dto).collect())
    }

    pub async fn update_submodules(
        repo_id: String,
        paths: Vec<String>,
        init: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.update_submodules(&repo_id, paths, init).await })
            .await
            .map_err(|e| format!("Submodule update worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn compare_revisions(
        repo_id: String,
        base: String,
        head: String,
        two_dot: bool,
        _read_only: bool,
    ) -> Result<CompareResultDto, String> {
        let runtime = require_runtime()?;
        let cap = require_repo_read_capability(&repo_id)?;
        let handle = runtime.engine.scoped(cap);
        let head_opt = (!head.trim().is_empty()).then(|| head.trim().to_owned());
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .compare_revisions(&repo_id, &base, head_opt, two_dot, 0, 200)
                    .await
            })
            .await
            .map_err(|e| format!("Compare worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(compare_result_to_dto(res))
    }

    pub async fn start_commit_workflow(
        repo_id: String,
        action: String,
        target_oid: String,
        mainline: u32,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let ml = if mainline > 0 { Some(mainline) } else { None };
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .start_commit_workflow(&repo_id, &action, &target_oid, ml)
                    .await
            })
            .await
            .map_err(|e| format!("Workflow worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn start_reset(
        repo_id: String,
        target_oid: String,
        mode: String,
        expected_head_oid: String,
        preview_revision: String,
        confirm_reset: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .start_reset(
                        &repo_id,
                        &target_oid,
                        &mode,
                        &expected_head_oid,
                        &preview_revision,
                        confirm_reset,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Reset worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    // -------------------------------------------------------------------------
    // Phase 4: ConflictWindow, NativeLogConsole, Workflows, Remotes, Shelves,
    //          Stash, Pipelines, Identity, Signing, Accounts, Credentials & AI
    // -------------------------------------------------------------------------

    /// Open or reuse a standalone GPUI `ConflictWindow` bound to `(repo_id, task_id)`.
    pub fn open_conflict_window(
        repo_id: String,
        task_id: String,
        path: String,
    ) -> Result<bool, String> {
        require_main_capability()?;
        send_host_command(HostCommand::OpenConflictWindow(ConflictWindowOpenRequest {
            repo_id,
            task_id,
            path,
        }))?;
        Ok(true)
    }

    /// Focus the main GitCrest window and highlight `task_id` in the Task Center drawer.
    pub fn return_to_task_center(repo_id: String, task_id: String) -> Result<bool, String> {
        let _ = require_conflict_capability(&repo_id, &task_id)?;
        send_host_command(HostCommand::ReturnToTaskCenter { repo_id, task_id })?;
        Ok(true)
    }

    /// Close a standalone GPUI `ConflictWindow` bound to `(repo_id, task_id)` and notify the main
    /// window to refresh its task list.
    pub fn close_conflict_window(repo_id: String, task_id: String) -> Result<bool, String> {
        let _ = require_conflict_capability(&repo_id, &task_id)?;
        send_host_command(HostCommand::CloseConflictWindow { repo_id, task_id })?;
        Ok(true)
    }

    /// Update lines stored in a Rust-backed `<NativeLogConsole />` session and return its revision.
    pub fn set_log_console(console_id: String, title: String, lines: Vec<String>) -> u32 {
        if !is_main_capability_soft() {
            return 0;
        }
        SESSIONS.put_log_console(console_id, title, lines) as u32
    }

    pub async fn adopt_workflow(repo_id: String) -> Result<WorkflowAdoptionDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.adopt_workflow(&repo_id).await })
            .await
            .map_err(|e| format!("Adopt workflow worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(workflow_adoption_to_dto(res))
    }

    pub async fn read_workflow_recovery_preflight(
        repo_id: String,
        task_id: String,
        _scoped: bool,
    ) -> Result<WorkflowRecoveryDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        let handle = runtime.engine.scoped(cap);
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_workflow_recovery_preflight(&repo_id, &task_id)
                    .await
            })
            .await
            .map_err(|e| format!("Recovery preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(workflow_recovery_to_dto(res))
    }

    pub async fn open_conflict_session_scoped(
        repo_id: String,
        task_id: String,
        path: String,
        _scoped: bool,
    ) -> Result<ConflictSessionMetaDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        let handle = runtime.engine.scoped(cap);
        let file = runtime
            .tokio_handle
            .spawn(async move { handle.read_conflict_file(&repo_id, &task_id, &path).await })
            .await
            .map_err(|e| format!("Conflict worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let meta = runtime
            .tokio_handle
            .spawn_blocking(move || open_conflict_file_session(&file))
            .await
            .map_err(|e| format!("Conflict parse worker failed: {e}"))?;
        notify_conflict_changed(&meta.session_id);
        Ok(meta)
    }

    pub fn conflict_session_action(
        session_id: String,
        action: String,
        block_index: i32,
    ) -> Result<ConflictActionStateDto, String> {
        verify_conflict_session_access(&session_id, None)?;
        let block = if block_index < 0 {
            0usize
        } else {
            block_index as usize
        };
        let (remaining_blocks, dirty, _can_undo, _can_redo, eol_summary) =
            apply_conflict_action(&session_id, &action, block)
                .ok_or_else(|| "Conflict session not found".to_owned())?;
        STATE.send_modify(|s| {
            s.revision += 1;
            if s.active_conflict_session == session_id {
                s.active_conflict_blocks = remaining_blocks as u32;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol_summary.clone();
            }
        });
        let revision = STATE.borrow().revision;
        Ok(ConflictActionStateDto {
            session_id,
            remaining_blocks: remaining_blocks as u32,
            dirty,
            eol_summary,
            revision,
        })
    }

    pub fn apply_conflict_session_text(
        session_id: String,
        text: String,
    ) -> Result<ConflictActionStateDto, String> {
        verify_conflict_session_access(&session_id, None)?;
        let arc = SESSIONS
            .get_conflict(&session_id)
            .ok_or_else(|| "Conflict session not found".to_owned())?;
        let (remaining_blocks, dirty, eol_summary) = {
            let mut guard = arc.write().unwrap();
            guard.buffer.apply_text(text);
            (
                guard.buffer.blocks().len(),
                guard.buffer.is_dirty(),
                describe_eol(&guard.buffer.serialize_for_disk()),
            )
        };
        STATE.send_modify(|s| {
            s.revision += 1;
            if s.active_conflict_session == session_id {
                s.active_conflict_blocks = remaining_blocks as u32;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol_summary.clone();
            }
        });
        let revision = STATE.borrow().revision;
        Ok(ConflictActionStateDto {
            session_id,
            remaining_blocks: remaining_blocks as u32,
            dirty,
            eol_summary,
            revision,
        })
    }

    pub fn read_conflict_session_text(session_id: String) -> Result<String, String> {
        verify_conflict_session_access(&session_id, None)?;
        let arc = SESSIONS
            .get_conflict(&session_id)
            .ok_or_else(|| "Conflict session not found".to_owned())?;
        let text = arc.read().unwrap().buffer.serialize_for_disk();
        Ok(text)
    }

    pub async fn save_conflict_session(
        repo_id: String,
        task_id: String,
        path: String,
        session_id: String,
        expected_operation: String,
        expected_head_oid: String,
        expected_result_revision: String,
        _scoped: bool,
    ) -> Result<TaskDto, String> {
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        verify_conflict_session_access(&session_id, Some((&repo_id, &task_id)))?;
        let content = {
            let arc = SESSIONS
                .get_conflict(&session_id)
                .ok_or_else(|| "Conflict session not found".to_owned())?;
            let guard = arc.read().unwrap();
            guard.buffer.serialize_for_disk()
        };
        let runtime = require_runtime()?;
        let handle = runtime.engine.scoped(cap);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .save_conflict_file(
                        &repo_id,
                        &task_id,
                        &path,
                        &expected_operation,
                        &expected_head_oid,
                        &expected_result_revision,
                        content,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Save conflict worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn choose_conflict_side(
        repo_id: String,
        task_id: String,
        path: String,
        expected_operation: String,
        expected_head_oid: String,
        expected_result_revision: String,
        side: String,
        _scoped: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        let handle = runtime.engine.scoped(cap);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .choose_conflict_side(
                        &repo_id,
                        &task_id,
                        &path,
                        &expected_operation,
                        &expected_head_oid,
                        &expected_result_revision,
                        &side,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Choose conflict side worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn mark_conflict_resolved(
        repo_id: String,
        task_id: String,
        path: String,
        expected_operation: String,
        expected_head_oid: String,
        expected_result_revision: String,
        _scoped: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        let handle = runtime.engine.scoped(cap);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .mark_conflict_resolved(
                        &repo_id,
                        &task_id,
                        &path,
                        &expected_operation,
                        &expected_head_oid,
                        &expected_result_revision,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Mark conflict resolved worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn request_conflict_suggestion(
        repo_id: String,
        task_id: String,
        path: String,
        session_id: String,
        expected_operation: String,
        expected_head_oid: String,
        expected_result_revision: String,
        _scoped: bool,
    ) -> Result<ConflictSuggestionDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        verify_conflict_session_access(&session_id, Some((&repo_id, &task_id)))?;
        let handle = runtime.engine.scoped(cap);
        let head_opt = (!expected_head_oid.trim().is_empty()).then_some(expected_head_oid);
        let ai_result = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .request_conflict_suggestion(
                        &repo_id,
                        &task_id,
                        &path,
                        &expected_operation,
                        head_opt,
                        &expected_result_revision,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Conflict suggestion worker failed: {e}"))?;

        match ai_result {
            Ok(res) => Ok(conflict_suggestion_to_dto(res)),
            Err(EngineError::PermissionDenied(reason)) => {
                Err(format!("Permission denied: {reason}"))
            }
            Err(_ai_err) => {
                // Offline/unconfigured AI fallback: compute deterministic 3-way smart merge in Rust.
                let arc = SESSIONS.get_conflict(&session_id).ok_or_else(|| {
                    "No AI provider configured and conflict session is closed.".to_owned()
                })?;
                let mut cloned_buf = arc.read().unwrap_or_else(|e| e.into_inner()).buffer.clone();
                let mut idx = 1usize;
                while idx <= cloned_buf.blocks().len() {
                    let before = cloned_buf.blocks().len();
                    let _ = cloned_buf.smart_merge_block_at(idx);
                    if cloned_buf.blocks().len() == before {
                        idx += 1;
                    }
                }
                Ok(ConflictSuggestionDto {
                    provider: "Local 3-Way Smart Merge".to_owned(),
                    model: "deterministic-fallback".to_owned(),
                    response: cloned_buf.serialize_for_disk(),
                    used_fallback: true,
                })
            }
        }
    }

    pub async fn recover_workflow(
        repo_id: String,
        task_id: String,
        action: String,
        expected_operation: String,
        expected_head_oid: String,
        expected_conflicted_paths: Vec<String>,
        _scoped: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &task_id)?;
        let handle = runtime.engine.scoped(cap);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .recover_workflow(
                        &repo_id,
                        &task_id,
                        &action,
                        &expected_operation,
                        &expected_head_oid,
                        expected_conflicted_paths,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Workflow recovery worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn wait_conflict_task(
        repo_id: String,
        session_task_id: String,
        action_task_id: String,
        timeout_ms: Option<u32>,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let cap = require_conflict_capability(&repo_id, &session_task_id)?;
        let handle = runtime.engine.scoped(cap);
        let timeout = u64::from(timeout_ms.unwrap_or(30_000));
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .wait_conflict_action_task(&repo_id, &session_task_id, &action_task_id, timeout)
                    .await
            })
            .await
            .map_err(|e| format!("Wait conflict task worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    // === Workflow / Rebase / Reset Preflights & Durable Operations ===

    pub async fn preflight_workflow(
        repo_id: String,
        action: String,
        target_oid: String,
    ) -> Result<WorkflowPreflightDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .preflight_workflow(&repo_id, &action, &target_oid)
                    .await
            })
            .await
            .map_err(|e| format!("Workflow preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(workflow_preflight_to_dto(res))
    }

    pub async fn start_commit_workflow_with_options(
        repo_id: String,
        action: String,
        target_oid: String,
        expected_head_oid: String,
        expected_head_identity_kind: String,
        expected_head_identity_ref: String,
        no_fast_forward: bool,
        mainline: u32,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let ml = if mainline > 0 { Some(mainline) } else { None };
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .start_commit_workflow_with_options(
                        &repo_id,
                        &action,
                        &target_oid,
                        &expected_head_oid,
                        &expected_head_identity_kind,
                        &expected_head_identity_ref,
                        no_fast_forward,
                        ml,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Workflow start worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preflight_rebase(
        repo_id: String,
        onto_oid: String,
    ) -> Result<RebasePreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.preflight_rebase(&repo_id, &onto_oid).await })
            .await
            .map_err(|e| format!("Rebase preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(rebase_preview_to_dto(res))
    }

    pub async fn start_interactive_rebase(
        repo_id: String,
        expected_head_oid: String,
        expected_onto_oid: String,
        preview_revision: String,
        todo_json: String,
        confirm_drop: bool,
        confirm_published_rewrite: bool,
    ) -> Result<TaskDto, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct TodoIn {
            oid: String,
            action: String,
            #[serde(default)]
            message: Option<String>,
        }
        let parsed: Vec<TodoIn> =
            serde_json::from_str(&todo_json).map_err(|e| format!("Invalid rebase todo: {e}"))?;
        let todo = parsed
            .into_iter()
            .map(|t| gitcrest_core::RebaseTodoEntry {
                oid: t.oid,
                action: t.action,
                message: t.message,
            })
            .collect();
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .start_interactive_rebase(
                        &repo_id,
                        &expected_head_oid,
                        &expected_onto_oid,
                        &preview_revision,
                        todo,
                        confirm_drop,
                        confirm_published_rewrite,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Rebase worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preflight_reset(
        repo_id: String,
        target_oid: String,
        mode: String,
    ) -> Result<ResetPreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.preflight_reset(&repo_id, &target_oid, &mode).await })
            .await
            .map_err(|e| format!("Reset preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(reset_preview_to_dto(res))
    }

    pub async fn list_active_operations(
        repo_id: String,
    ) -> Result<Vec<DurableOperationDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let ops = runtime
            .tokio_handle
            .spawn(async move { handle.list_active_operations(&repo_id).await })
            .await
            .map_err(|e| format!("Operations list worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ops.into_iter().map(durable_operation_to_dto).collect())
    }

    pub async fn submit_operation_action(
        repo_id: String,
        operation_id: String,
        expected_version: f64,
        action_kind: String,
    ) -> Result<OperationActionResultDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .submit_operation_action(
                        &repo_id,
                        &operation_id,
                        expected_version as i64,
                        &action_kind,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Operation action worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(opt_task_to_action_result(task.map(task_to_dto)))
    }

    // === Remotes, Pull/Push Preflight & Clone ===

    pub async fn preflight_pull(repo_id: String) -> Result<PullPreflightDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.preflight_pull(&repo_id).await })
            .await
            .map_err(|e| format!("Pull preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(pull_preflight_to_dto(res))
    }

    pub async fn pull_with_strategy(
        repo_id: String,
        strategy: String,
        expected_local_oid: String,
        expected_tracking_oid: String,
        preserve_changes: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .pull_with_strategy(
                        &repo_id,
                        &strategy,
                        &expected_local_oid,
                        &expected_tracking_oid,
                        preserve_changes,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Pull worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preflight_push(
        repo_id: String,
        remote_name: String,
        remote_branch: String,
    ) -> Result<PushPreflightDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                let rn = (!remote_name.trim().is_empty()).then_some(remote_name.as_str());
                let rb = (!remote_branch.trim().is_empty()).then_some(remote_branch.as_str());
                handle.preflight_push(&repo_id, rn, rb).await
            })
            .await
            .map_err(|e| format!("Push preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(push_preflight_to_dto(res))
    }

    pub async fn push_with_options(
        repo_id: String,
        remote_name: String,
        remote_branch: String,
        expected_local_oid: String,
        expected_remote_oid: String,
        force_with_lease: bool,
        tags_mode: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .push_with_options(
                        &repo_id,
                        &remote_name,
                        &remote_branch,
                        &expected_local_oid,
                        &expected_remote_oid,
                        force_with_lease,
                        &tags_mode,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Push worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn list_remotes(repo_id: String) -> Result<RemoteListDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.list_remotes(&repo_id).await })
            .await
            .map_err(|e| format!("List remotes worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(remote_list_to_dto(res))
    }

    pub async fn add_remote(repo_id: String, name: String, url: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.add_remote(&repo_id, &name, &url).await })
            .await
            .map_err(|e| format!("Add remote worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn set_remote_url(
        repo_id: String,
        name: String,
        url: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.set_remote_url(&repo_id, &name, &url).await })
            .await
            .map_err(|e| format!("Set remote URL worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn delete_remote(repo_id: String, name: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.delete_remote(&repo_id, &name).await })
            .await
            .map_err(|e| format!("Delete remote worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn set_default_remote(repo_id: String, name: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let opt = (!name.trim().is_empty()).then_some(name);
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.set_default_remote(&repo_id, opt).await })
            .await
            .map_err(|e| format!("Set default remote worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn clone_repository(
        remote_url: String,
        parent_path: String,
        directory_name: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .clone_repository(remote_url, parent_path, directory_name)
                    .await
            })
            .await
            .map_err(|e| format!("Clone worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    // === Shelves & Stashes ===

    pub async fn list_shelves(repo_id: String) -> Result<Vec<ShelfItemDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let shelves = runtime
            .tokio_handle
            .spawn(async move { handle.list_shelves(&repo_id).await })
            .await
            .map_err(|e| format!("List shelves worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(shelves.into_iter().map(shelf_to_dto).collect())
    }

    pub async fn get_shelf_detail(
        repo_id: String,
        shelf_id: String,
    ) -> Result<ShelfDetailDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let detail = runtime
            .tokio_handle
            .spawn(async move { handle.get_shelf_detail(&repo_id, &shelf_id).await })
            .await
            .map_err(|e| format!("Shelf detail worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(shelf_detail_to_dto(detail))
    }

    pub async fn preflight_apply_shelf(
        repo_id: String,
        shelf_id: String,
    ) -> Result<ShelfApplyPreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let preview = runtime
            .tokio_handle
            .spawn(async move { handle.preflight_apply_shelf(&repo_id, &shelf_id).await })
            .await
            .map_err(|e| format!("Shelf preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(shelf_apply_preview_to_dto(preview))
    }

    pub async fn apply_shelf(repo_id: String, shelf_id: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.apply_shelf(&repo_id, &shelf_id).await })
            .await
            .map_err(|e| format!("Apply shelf worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn apply_shelf_reviewed(
        repo_id: String,
        shelf_id: String,
        expected_head_oid: String,
        preview_revision: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let expected = (!expected_head_oid.trim().is_empty()).then_some(expected_head_oid);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .apply_shelf_reviewed(&repo_id, &shelf_id, expected, preview_revision)
                    .await
            })
            .await
            .map_err(|e| format!("Apply shelf worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn delete_shelf(repo_id: String, shelf_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.delete_shelf(&repo_id, &shelf_id).await })
            .await
            .map_err(|e| format!("Delete shelf worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn list_stashes(repo_id: String) -> Result<Vec<StashItemDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let stashes = runtime
            .tokio_handle
            .spawn(async move { handle.list_stashes(&repo_id).await })
            .await
            .map_err(|e| format!("List stashes worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(stashes.into_iter().map(stash_to_dto).collect())
    }

    pub async fn create_stash(
        repo_id: String,
        message: String,
        include_untracked: bool,
        paths: Vec<String>,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let msg = (!message.trim().is_empty()).then_some(message);
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .create_stash(&repo_id, msg, include_untracked, paths)
                    .await
            })
            .await
            .map_err(|e| format!("Create stash worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preview_stash(repo_id: String, oid: String) -> Result<StashPreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let preview = runtime
            .tokio_handle
            .spawn(async move { handle.preview_stash(&repo_id, &oid).await })
            .await
            .map_err(|e| format!("Preview stash worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(stash_preview_to_dto(preview))
    }

    pub async fn apply_stash(
        repo_id: String,
        oid: String,
        pop: bool,
        paths: Vec<String>,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.apply_stash(&repo_id, &oid, pop, paths).await })
            .await
            .map_err(|e| format!("Apply stash worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn drop_stash(repo_id: String, oid: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.drop_stash(&repo_id, &oid).await })
            .await
            .map_err(|e| format!("Drop stash worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn import_stash_to_shelf(
        repo_id: String,
        oid: String,
        name: String,
        drop_after: bool,
    ) -> Result<StashImportDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let name_opt = (!name.trim().is_empty()).then_some(name);
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .import_stash_to_shelf(&repo_id, &oid, name_opt, drop_after)
                    .await
            })
            .await
            .map_err(|e| format!("Import stash worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(stash_import_to_dto(res))
    }

    // === Pipelines / Automations & Task Cancellation ===

    pub async fn list_pipeline_rules(repo_id: String) -> Result<Vec<PipelineRuleDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let rules = runtime
            .tokio_handle
            .spawn(async move {
                let opt = (!repo_id.trim().is_empty()).then_some(repo_id.as_str());
                handle.list_pipeline_rules(opt).await
            })
            .await
            .map_err(|e| format!("List pipeline rules worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(rules.into_iter().map(pipeline_rule_to_dto).collect())
    }

    pub async fn save_pipeline_rules_json(
        repo_id: String,
        rules_json: String,
    ) -> Result<Vec<PipelineRuleDto>, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct TargetIn {
            branch: String,
            remote: String,
        }
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CmdIn {
            program: String,
            #[serde(default)]
            args: Vec<String>,
            #[serde(default = "default_timeout")]
            timeout_seconds: u64,
        }
        fn default_timeout() -> u64 {
            60
        }
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RuleIn {
            rule_id: String,
            name: String,
            enabled: bool,
            trigger_kind: String,
            branch_pattern: String,
            #[serde(default)]
            targets: Vec<TargetIn>,
            #[serde(default)]
            commands: Vec<CmdIn>,
            #[serde(default)]
            merge_mode: String,
            #[serde(default)]
            commit_message_template: String,
            #[serde(default)]
            push_after_merge: bool,
            #[serde(default)]
            on_conflict: String,
            #[serde(default)]
            after_conflict_resolved: String,
            #[serde(default)]
            confirmation: String,
        }
        let parsed: Vec<RuleIn> = serde_json::from_str(&rules_json)
            .map_err(|e| format!("Invalid pipeline rules JSON: {e}"))?;
        let summaries = parsed
            .into_iter()
            .map(|r| gitcrest_core::PipelineRuleSummary {
                rule_id: r.rule_id,
                name: r.name,
                enabled: r.enabled,
                trigger_kind: r.trigger_kind,
                branch_pattern: r.branch_pattern,
                targets: r
                    .targets
                    .into_iter()
                    .map(|t| gitcrest_core::PipelineTargetSummary {
                        branch: t.branch,
                        remote: t.remote,
                    })
                    .collect(),
                commands: r
                    .commands
                    .into_iter()
                    .map(|c| gitcrest_core::PipelineCommandSummary {
                        program: c.program,
                        args: c.args,
                        timeout_seconds: c.timeout_seconds,
                    })
                    .collect(),
                merge_mode: if r.merge_mode.is_empty() {
                    "noFastForward".to_owned()
                } else {
                    r.merge_mode
                },
                commit_message_template: if r.commit_message_template.is_empty() {
                    "Merge branch '{source}' into {target}".to_owned()
                } else {
                    r.commit_message_template
                },
                push_after_merge: r.push_after_merge,
                on_conflict: if r.on_conflict.is_empty() {
                    "openResolver".to_owned()
                } else {
                    r.on_conflict
                },
                after_conflict_resolved: if r.after_conflict_resolved.is_empty() {
                    "ask".to_owned()
                } else {
                    r.after_conflict_resolved
                },
                confirmation: if r.confirmation.is_empty() {
                    "ask".to_owned()
                } else {
                    r.confirmation
                },
            })
            .collect();
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let saved = runtime
            .tokio_handle
            .spawn(async move {
                let opt = (!repo_id.trim().is_empty()).then_some(repo_id.as_str());
                handle.save_pipeline_rules(opt, summaries).await
            })
            .await
            .map_err(|e| format!("Save pipeline rules worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(saved.into_iter().map(pipeline_rule_to_dto).collect())
    }

    pub async fn list_pipeline_runs(
        repo_id: String,
        limit: u32,
    ) -> Result<Vec<PipelineRunDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let runs = runtime
            .tokio_handle
            .spawn(async move { handle.list_pipeline_runs(&repo_id, limit as usize).await })
            .await
            .map_err(|e| format!("List pipeline runs worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(runs.into_iter().map(pipeline_run_to_dto).collect())
    }

    pub async fn start_pipeline_run(
        repo_id: String,
        rule_id: String,
        source_branch: String,
        source_oid: String,
        execution_mode: String,
    ) -> Result<PipelineRunDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let run = runtime
            .tokio_handle
            .spawn(async move {
                let mode = (!execution_mode.trim().is_empty()).then_some(execution_mode.as_str());
                handle
                    .start_pipeline_run(&repo_id, &rule_id, &source_branch, &source_oid, mode)
                    .await
            })
            .await
            .map_err(|e| format!("Start pipeline run worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(pipeline_run_to_dto(run))
    }

    pub async fn confirm_pipeline_run(
        repo_id: String,
        run_id: String,
        targets: Vec<String>,
    ) -> Result<PipelineRunDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let target_opt = (!targets.is_empty()).then_some(targets);
        let run = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .confirm_pipeline_run(&repo_id, &run_id, target_opt)
                    .await
            })
            .await
            .map_err(|e| format!("Confirm pipeline worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(pipeline_run_to_dto(run))
    }

    pub async fn get_pipeline_execution_mode(repo_id: String) -> Result<String, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.get_pipeline_execution_mode(&repo_id).await })
            .await
            .map_err(|e| format!("Pipeline mode worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    pub async fn export_pipeline_rules_json(repo_id: String) -> Result<String, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.export_pipeline_rules_json(&repo_id).await })
            .await
            .map_err(|e| format!("Export pipeline rules worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    pub async fn write_pipeline_rules_file(repo_id: String) -> Result<String, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.write_pipeline_rules_file(&repo_id).await })
            .await
            .map_err(|e| format!("Write pipeline rules worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    pub async fn import_pipeline_rules(
        repo_id: String,
        document_json: String,
        apply: bool,
    ) -> Result<PipelineImportDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let doc_opt = (!document_json.trim().is_empty()).then_some(document_json);
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.import_pipeline_rules(&repo_id, doc_opt, apply).await })
            .await
            .map_err(|e| format!("Import pipeline rules worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(pipeline_import_to_dto(res))
    }

    pub async fn act_pipeline_run(
        repo_id: String,
        run_id: String,
        action: String,
    ) -> Result<PipelineRunDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let run = runtime
            .tokio_handle
            .spawn(async move { handle.act_pipeline_run(&repo_id, &run_id, &action).await })
            .await
            .map_err(|e| format!("Pipeline action worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(pipeline_run_to_dto(run))
    }

    pub async fn cancel_task(task_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let cancel_id = task_id.clone();
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.cancel_task(&cancel_id).await })
            .await
            .map_err(|e| format!("Cancel task worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        if let Some(ref snapshot) = res
            && snapshot.status == gitcrest_core::TaskStatus::Cancelled
            && let Some(ref repo_id) = snapshot.repo_id
        {
            let _ = send_host_command(HostCommand::CloseConflictWindow {
                repo_id: repo_id.clone(),
                task_id: snapshot.task_id.clone(),
            });
        }
        Ok(res
            .is_some_and(|snapshot| snapshot.status != gitcrest_core::TaskStatus::WaitingForInput))
    }

    // === Settings: Identity, Signing, Accounts, Credentials & AI ===

    pub async fn get_identity(repo_id: String) -> Result<IdentityDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                let opt = (!repo_id.trim().is_empty()).then_some(repo_id.as_str());
                handle.get_identity(opt).await
            })
            .await
            .map_err(|e| format!("Identity worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(identity_to_dto(res))
    }

    pub async fn set_identity(
        repo_id: String,
        name: String,
        email: String,
    ) -> Result<IdentityDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                let opt = (!repo_id.trim().is_empty()).then_some(repo_id.as_str());
                handle.set_identity(opt, &name, &email).await
            })
            .await
            .map_err(|e| format!("Set identity worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(identity_to_dto(res))
    }

    pub async fn clear_repo_identity(repo_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.clear_repo_identity(&repo_id).await })
            .await
            .map_err(|e| format!("Clear identity worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn get_signing_config(repo_id: String) -> Result<SigningDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.get_signing_config(&repo_id).await })
            .await
            .map_err(|e| format!("Signing config worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(signing_to_dto(res))
    }

    pub async fn test_signing(repo_id: String) -> Result<SigningTestDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.test_signing(&repo_id).await })
            .await
            .map_err(|e| format!("Test signing worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(signing_test_to_dto(res))
    }

    pub async fn list_accounts() -> Result<Vec<AccountItemDto>, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let accounts = runtime
            .tokio_handle
            .spawn(async move { handle.list_accounts().await })
            .await
            .map_err(|e| format!("List accounts worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(accounts.into_iter().map(account_to_dto).collect())
    }

    pub async fn sign_in_account_token(
        provider: String,
        host: String,
        token: String,
    ) -> Result<AccountItemDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let account = runtime
            .tokio_handle
            .spawn(async move { handle.sign_in_account_token(&provider, &host, &token).await })
            .await
            .map_err(|e| format!("Sign in worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(account_to_dto(account))
    }

    pub async fn select_account(account_id: String) -> Result<AccountItemDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let account = runtime
            .tokio_handle
            .spawn(async move { handle.select_account(&account_id).await })
            .await
            .map_err(|e| format!("Select account worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(account_to_dto(account))
    }

    pub async fn sign_out_account(account_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.sign_out_account(&account_id).await })
            .await
            .map_err(|e| format!("Sign out worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn get_credential_status(host: String) -> Result<CredentialStatusDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.get_credential_status(&host).await })
            .await
            .map_err(|e| format!("Credential status worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(credential_to_dto(res))
    }

    pub async fn set_credential(
        host: String,
        username: String,
        token: String,
    ) -> Result<CredentialStatusDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.set_credential(&host, &username, &token).await })
            .await
            .map_err(|e| format!("Set credential worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(credential_to_dto(res))
    }

    pub async fn delete_credential(host: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.delete_credential(&host).await })
            .await
            .map_err(|e| format!("Delete credential worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn get_ai_settings() -> Result<AiSettingsDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.get_ai_settings().await })
            .await
            .map_err(|e| format!("AI settings worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ai_settings_to_dto(res))
    }

    pub async fn set_ai_settings_json(
        active_provider_id: String,
        providers_json: String,
    ) -> Result<AiSettingsDto, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ProviderIn {
            id: String,
            name: String,
            api_format: String,
            base_url: String,
            model: String,
            #[serde(default)]
            max_output_tokens: Option<u32>,
            #[serde(default)]
            api_key: Option<String>,
        }
        let parsed: Vec<ProviderIn> = serde_json::from_str(&providers_json)
            .map_err(|e| format!("Invalid AI providers JSON: {e}"))?;
        let providers = parsed
            .into_iter()
            .map(|p| gitcrest_core::AiProviderInputData {
                id: p.id,
                name: p.name,
                api_format: p.api_format,
                base_url: p.base_url,
                model: p.model,
                max_output_tokens: p.max_output_tokens.filter(|v| *v > 0),
                api_key: p.api_key,
            })
            .collect();
        let active = (!active_provider_id.trim().is_empty()).then_some(active_provider_id);
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.set_ai_settings(active, providers).await })
            .await
            .map_err(|e| format!("Save AI settings worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ai_settings_to_dto(res))
    }

    // === Phase 5: OAuth Device Flow, Account Validation, AI Test, Branch/Remote Parity ===

    pub async fn start_account_device_flow(
        provider: String,
        host: String,
    ) -> Result<DeviceFlowDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.start_account_device_flow(&provider, &host).await })
            .await
            .map_err(|e| format!("Start OAuth device flow worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(device_flow_to_dto(res))
    }

    pub async fn get_account_device_flow(flow_id: String) -> Result<DeviceFlowDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.get_account_device_flow(&flow_id).await })
            .await
            .map_err(|e| format!("Poll OAuth device flow worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(device_flow_to_dto(res))
    }

    pub async fn cancel_account_device_flow(flow_id: String) -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.cancel_account_device_flow(&flow_id).await })
            .await
            .map_err(|e| format!("Cancel OAuth device flow worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub async fn validate_account(account_id: String) -> Result<AccountItemDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.validate_account(&account_id).await })
            .await
            .map_err(|e| format!("Validate account worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(account_to_dto(res))
    }

    pub async fn test_ai_provider_json(provider_json: String) -> Result<AiProviderTestDto, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ProviderIn {
            id: String,
            name: String,
            api_format: String,
            base_url: String,
            model: String,
            #[serde(default)]
            max_output_tokens: Option<u32>,
            #[serde(default)]
            api_key: Option<String>,
        }
        let p: ProviderIn = serde_json::from_str(&provider_json)
            .map_err(|e| format!("Invalid AI provider JSON: {e}"))?;
        let input = gitcrest_core::AiProviderInputData {
            id: p.id,
            name: p.name,
            api_format: p.api_format,
            base_url: p.base_url,
            model: p.model,
            max_output_tokens: p.max_output_tokens.filter(|v| *v > 0),
            api_key: p.api_key,
        };
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move { handle.test_ai_provider(input).await })
            .await
            .map_err(|e| format!("Test AI provider worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(ai_provider_test_to_dto(res))
    }

    pub async fn rename_branch(
        repo_id: String,
        name: String,
        new_name: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.rename_branch(&repo_id, &name, &new_name).await })
            .await
            .map_err(|e| format!("Rename branch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preflight_branch_switch(
        repo_id: String,
        name: String,
        remote: bool,
        commit: bool,
    ) -> Result<BranchSwitchPreflightDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .preflight_branch_switch(&repo_id, &name, remote, commit)
                    .await
            })
            .await
            .map_err(|e| format!("Switch preflight worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(branch_switch_preflight_to_dto(res))
    }

    pub async fn prune_worktrees(repo_id: String) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.prune_worktrees(&repo_id).await })
            .await
            .map_err(|e| format!("Prune worktrees worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn set_branch_upstream(
        repo_id: String,
        local_branch: String,
        remote_name: String,
        remote_branch: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .set_branch_upstream(&repo_id, &local_branch, &remote_name, &remote_branch)
                    .await
            })
            .await
            .map_err(|e| format!("Set upstream worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preview_remote_branch_delete(
        repo_id: String,
        remote_name: String,
        remote_branch: String,
    ) -> Result<RemoteBranchDeletePreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let res = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .preview_remote_branch_delete(&repo_id, &remote_name, &remote_branch)
                    .await
            })
            .await
            .map_err(|e| format!("Remote delete preview worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(remote_branch_delete_preview_to_dto(res))
    }

    pub async fn delete_remote_branch(
        repo_id: String,
        remote_name: String,
        remote_branch: String,
        expected_remote_oid: String,
        preview_revision: String,
        confirm_delete: bool,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .delete_remote_branch(
                        &repo_id,
                        &remote_name,
                        &remote_branch,
                        &expected_remote_oid,
                        &preview_revision,
                        confirm_delete,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Delete remote branch worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn preview_remote_tag(
        repo_id: String,
        remote_name: String,
        name: String,
    ) -> Result<RemoteTagPreviewDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let preview = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .preview_remote_tag(&repo_id, &remote_name, &name)
                    .await
            })
            .await
            .map_err(|e| format!("Preview remote tag worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(remote_tag_preview_to_dto(preview))
    }

    pub async fn push_tag(
        repo_id: String,
        remote_name: String,
        name: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move { handle.push_tag(&repo_id, &remote_name, &name).await })
            .await
            .map_err(|e| format!("Push tag worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn delete_remote_tag(
        repo_id: String,
        remote_name: String,
        name: String,
        expected_remote_oid: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .delete_remote_tag(&repo_id, &remote_name, &name, &expected_remote_oid)
                    .await
            })
            .await
            .map_err(|e| format!("Delete remote tag worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn rollback_rebase_backup(
        repo_id: String,
        expected_head_oid: String,
        backup_reference: String,
        backup_oid: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .rollback_rebase_backup(
                        &repo_id,
                        &expected_head_oid,
                        &backup_reference,
                        &backup_oid,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Rollback rebase backup worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    pub async fn restore_reset_backup(
        repo_id: String,
        expected_head_oid: String,
        backup_reference: String,
        backup_oid: String,
    ) -> Result<TaskDto, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let task = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .restore_reset_backup(
                        &repo_id,
                        &expected_head_oid,
                        &backup_reference,
                        &backup_oid,
                    )
                    .await
            })
            .await
            .map_err(|e| format!("Restore reset backup worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        Ok(task_to_dto(task))
    }

    // === Phase 5: App Version, AI Availability & Cross-Platform Updater ===

    /// Lightweight capability-safe check for whether an active AI provider is configured
    /// (allowed for MainReadWrite and ConflictSession without exposing provider credentials/URLs).
    pub async fn is_ai_configured() -> Result<bool, String> {
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        runtime
            .tokio_handle
            .spawn(async move { handle.has_active_ai_provider().await })
            .await
            .map_err(|e| format!("AI status worker failed: {e}"))?
            .map_err(|e| e.to_string())
    }

    pub fn get_app_version() -> String {
        crate::updater::CURRENT_VERSION.to_owned()
    }

    pub fn get_update_status() -> crate::updater::UpdateStatusDto {
        crate::updater::get_cached_update_status()
    }

    pub fn subscribe_to_update_status(
        listener: Callback<crate::updater::UpdateStatusDto>,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        require_main_capability()?;
        let listener = Rc::new(RefCell::new(Some(listener)));
        let held = listener.clone();
        let mut rx = crate::updater::subscribe_update_status();
        cx.start(async move {
            loop {
                if let Some(cb) = held.borrow().as_ref() {
                    cb.post(rx.borrow_and_update().clone());
                } else {
                    break;
                }
                if rx.changed().await.is_err() {
                    break;
                }
            }
        });
        Ok(Stop::new(move || {
            listener.borrow_mut().take();
        }))
    }

    pub async fn install_update() -> Result<crate::updater::UpdateStatusDto, String> {
        require_main_capability()?;
        require_runtime()?
            .tokio_handle
            .spawn(crate::updater::install_update())
            .await
            .map_err(|e| format!("Update worker failed: {e}"))
    }

    pub fn cancel_update() -> Result<bool, String> {
        require_main_capability()?;
        Ok(crate::updater::cancel_update())
    }

    pub async fn restart_after_update(session: String) -> Result<bool, String> {
        require_main_capability()?;
        if crate::updater::get_cached_update_status().state != "ready" {
            return Err("No installed update.".into());
        }
        if session.len() > 16384 || session.contains('\0') {
            return Err("Invalid workspace session.".into());
        }
        let runtime = require_runtime()?;
        let handle = caller_handle(runtime)?;
        let busy = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .list_tasks()
                    .await
                    .map(|tasks| tasks.iter().any(|task| !task.status.is_terminal()))
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        if busy {
            return Err("UPDATE_TASKS_ACTIVE".into());
        }
        let (reply, result) = oneshot::channel();
        send_host_command(HostCommand::RestartAfterUpdate {
            session,
            engine: Arc::clone(&runtime.engine),
            reply,
        })?;
        result.await.map_err(|e| e.to_string())?
    }

    pub async fn check_for_updates(
        repository: String,
    ) -> Result<crate::updater::UpdateStatusDto, String> {
        require_main_capability()?;
        let runtime = require_runtime()?;
        let status = runtime
            .tokio_handle
            .spawn(async move {
                let repo = (!repository.trim().is_empty()).then_some(repository);
                crate::updater::check_for_updates(repo.as_deref()).await
            })
            .await
            .map_err(|e| format!("Update check worker failed: {e}"))?;
        Ok(status)
    }
}

/// Build the NSH UI module registry (`gitcrest/core`) registered via `set_ui_sets`.
pub fn registry() -> Registry {
    let mut registry = Registry::ui_set("gitcrest/core");
    registry.module::<GitCrest>();
    registry
}

#[cfg(test)]
mod capability_tests {
    use gitcrest_core::{WindowCapability, layout::ConflictBuffer};
    use nsh_core::element::EngineContext;

    use super::{
        GitCrest, STATE, caller_capability, can_read_repo_soft, require_conflict_capability,
        require_main_capability, require_repo_read_capability, verify_conflict_session_access,
    };
    use crate::sessions::{ConflictSessionData, SESSIONS};

    #[test]
    fn unbound_thread_is_denied_by_default() {
        assert!(caller_capability().is_err());
        assert!(require_main_capability().is_err());
        assert!(require_repo_read_capability("repo-a").is_err());
        assert!(require_conflict_capability("repo-a", "task-1").is_err());
        assert!(!can_read_repo_soft("repo-a"));
        assert!(
            GitCrest::open_diff_window(
                "repo-a".into(),
                "a.rs".into(),
                "workingTree".into(),
                String::new(),
                String::new(),
                String::new()
            )
            .is_err()
        );
        assert!(GitCrest::write_preferences_json("{}".into()).is_err());
        assert!(GitCrest::cancel_update().is_err());
        assert!(GitCrest::set_overlay_active_for("main".into(), true).is_err());
    }

    #[test]
    fn diff_read_only_enforces_repo_isolation_and_blocks_writes() {
        STATE.send_modify(|s| {
            s.repo_id = "repo-secret".to_owned();
            s.repo_path = "/secret/path".to_owned();
            s.branch = "main".to_owned();
        });

        let _guard = EngineContext::default()
            .with(WindowCapability::DiffReadOnly {
                repo_id: "repo-a".to_owned(),
            })
            .enter();

        assert!(require_repo_read_capability("repo-a").is_ok());
        assert!(require_repo_read_capability("repo-b").is_err());
        assert!(require_main_capability().is_err());
        assert!(require_conflict_capability("repo-a", "task-1").is_err());

        // Snapshot must not leak main window repository metadata to DiffReadOnly windows.
        let snap = GitCrest::snapshot();
        assert!(snap.repo_id.is_empty());
        assert!(snap.repo_path.is_empty());
        assert!(snap.branch.is_empty());

        // Overlay state is strictly restricted to own role.
        assert!(GitCrest::set_overlay_active_for("diff".into(), true).is_ok());
        assert!(GitCrest::set_overlay_active_for("main".into(), true).is_err());
        assert!(GitCrest::set_overlay_active_for("conflict".into(), true).is_err());

        // Main-only host commands and settings writes are rejected natively.
        assert!(GitCrest::write_preferences_json("{}".into()).is_err());
        assert!(GitCrest::open_conflict_window("repo-a".into(), "t1".into(), "f".into()).is_err());
        assert!(GitCrest::open_in_external_tool("code".into(), "/tmp".into()).is_err());
        assert!(GitCrest::return_to_task_center("repo-a".into(), "task-1".into()).is_err());
    }

    #[test]
    fn conflict_session_enforces_exact_repo_and_task_ownership() {
        let sid = "conflict:test-repo-a:task-42:src/lib.rs".to_owned();
        SESSIONS.put_conflict(ConflictSessionData {
            session_id: sid.clone(),
            repo_id: "test-repo-a".to_owned(),
            task_id: "task-42".to_owned(),
            path: "src/lib.rs".to_owned(),
            buffer: ConflictBuffer::new(
                "ours\n",
                "theirs\n",
                None,
                "<<<<<<< ours\nours\n=======\ntheirs\n>>>>>>> theirs\n",
            ),
        });

        let _guard = EngineContext::default()
            .with(WindowCapability::ConflictSession {
                repo_id: "test-repo-a".to_owned(),
                task_id: "task-42".to_owned(),
            })
            .enter();

        assert!(require_conflict_capability("test-repo-a", "task-42").is_ok());
        assert!(require_conflict_capability("test-repo-a", "task-99").is_err());
        assert!(require_conflict_capability("other-repo", "task-42").is_err());
        assert!(require_repo_read_capability("test-repo-a").is_ok());
        assert!(require_repo_read_capability("other-repo").is_err());
        assert!(require_main_capability().is_err());

        assert!(verify_conflict_session_access(&sid, Some(("test-repo-a", "task-42"))).is_ok());
        assert!(verify_conflict_session_access(&sid, Some(("test-repo-a", "task-99"))).is_err());
        assert!(GitCrest::read_conflict_session_text(sid.clone()).is_ok());
        assert!(GitCrest::set_overlay_active_for("conflict".into(), false).is_ok());
        assert!(GitCrest::set_overlay_active_for("main".into(), true).is_err());
        assert!(GitCrest::write_preferences_json("{}".into()).is_err());

        // Different ConflictSession window cannot read or mutate this session.
        let _other = EngineContext::default()
            .with(WindowCapability::ConflictSession {
                repo_id: "test-repo-a".to_owned(),
                task_id: "task-99".to_owned(),
            })
            .enter();
        assert!(GitCrest::read_conflict_session_text(sid.clone()).is_err());
        assert!(GitCrest::conflict_session_action(sid, "ours".into(), 0).is_err());
    }

    #[test]
    fn main_read_write_grants_full_native_authority() {
        let _guard = EngineContext::default()
            .with(WindowCapability::MainReadWrite)
            .enter();
        assert!(require_main_capability().is_ok());
        assert!(require_repo_read_capability("any-repo").is_ok());
        assert!(require_conflict_capability("any-repo", "any-task").is_ok());
        assert!(GitCrest::set_overlay_active(false).is_ok());
    }
}
