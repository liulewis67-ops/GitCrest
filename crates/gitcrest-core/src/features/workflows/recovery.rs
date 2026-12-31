use std::path::Path;

use crate::api::error::ApiError;

use super::service as workflows;
use crate::{
    domain::task::{TaskSnapshot, TaskStatus},
    domain::workflow::{WorkflowOperation, WorkflowRecoveryAction},
    ports::git::GitReadPort,
    state::AppState,
};

pub(crate) fn workflow_operation_for_task(operation: &str) -> Option<WorkflowOperation> {
    match operation {
        "resolveConflicts" | "stashApply" | "stashPop" | "branchSwitch" | "branchSwitchCommit"
        | "branchSwitchRemote" => Some(WorkflowOperation::ResolveConflicts),
        "merge" | "pullMerge" | "pullMergeCarry" => Some(WorkflowOperation::Merge),
        "cherryPick" => Some(WorkflowOperation::CherryPick),
        "revert" => Some(WorkflowOperation::Revert),
        "rebase" | "pullRebase" | "pullRebaseCarry" => Some(WorkflowOperation::Rebase),
        value if shelf_apply_shelf_id(value).is_some() => Some(WorkflowOperation::ShelfApply),
        value if stash_apply_recovery(value).is_some() => Some(WorkflowOperation::ResolveConflicts),
        _ => None,
    }
}

pub(crate) fn task_matches_operation(task_operation: &str, operation: WorkflowOperation) -> bool {
    workflow_operation_for_task(task_operation) == Some(operation)
        || (matches!(task_operation, "pullMergeCarry" | "pullRebaseCarry")
            && operation == WorkflowOperation::ResolveConflicts)
}

pub(crate) fn stash_apply_recovery(operation: &str) -> Option<(&str, &str)> {
    let (oid, tree) = operation
        .strip_prefix("stashApply:")
        .or_else(|| operation.strip_prefix("stashPop:"))?
        .split_once(':')?;
    [oid, tree]
        .into_iter()
        .all(|value| {
            matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .then_some((oid, tree))
}

pub(crate) fn shelf_apply_shelf_id(operation: &str) -> Option<&str> {
    let value = operation.strip_prefix("shelfApply:")?;
    let shelf_id = value
        .split_once(':')
        .map_or(value, |(shelf_id, _)| shelf_id);
    (!shelf_id.is_empty()).then_some(shelf_id)
}

pub(crate) fn shelf_apply_before_tree(operation: &str) -> Option<&str> {
    let (_, tree) = operation.strip_prefix("shelfApply:")?.split_once(':')?;
    let tree = tree.strip_suffix(":local").unwrap_or(tree);
    (matches!(tree.len(), 40 | 64) && tree.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then_some(tree)
}

pub(crate) async fn read_task_recovery_preflight<G: GitReadPort>(
    git: &G,
    repo_id: &str,
    task_id: &str,
    task_operation: &str,
    repository_path: &Path,
) -> Result<workflows::WorkflowRecoveryPreflight, ApiError> {
    let operation = workflow_operation_for_task(task_operation);
    let is_carry_pull = matches!(task_operation, "pullMergeCarry" | "pullRebaseCarry");
    let preflight = if matches!(
        operation,
        Some(WorkflowOperation::ShelfApply | WorkflowOperation::ResolveConflicts)
    ) {
        workflows::read_shelf_apply_preflight(
            git,
            repo_id.to_owned(),
            task_id.to_owned(),
            repository_path,
        )
        .await
    } else {
        match workflows::read_recovery_preflight(
            git,
            repo_id.to_owned(),
            task_id.to_owned(),
            repository_path,
        )
        .await
        {
            Err(crate::domain::error::WorkflowError::NoActiveOperation) if is_carry_pull => {
                workflows::read_shelf_apply_preflight(
                    git,
                    repo_id.to_owned(),
                    task_id.to_owned(),
                    repository_path,
                )
                .await
                .map(|mut preview| {
                    preview.operation = WorkflowOperation::ResolveConflicts;
                    preview
                })
            }
            other => other,
        }
    };
    preflight
        .map(|mut preview| {
            if operation == Some(WorkflowOperation::ResolveConflicts) {
                preview.operation = WorkflowOperation::ResolveConflicts;
            }
            preview
        })
        .map_err(ApiError::from_workflow_error)
}

pub(crate) fn workflow_recovery_action_allowed(
    preview: &workflows::WorkflowRecoveryPreflight,
    action: WorkflowRecoveryAction,
) -> bool {
    match action {
        WorkflowRecoveryAction::Continue => preview.can_continue,
        WorkflowRecoveryAction::Skip => preview.can_skip,
        WorkflowRecoveryAction::Abort => preview.can_abort,
    }
}

/// Cancelling the task alone cannot abort an active Git operation. Keep its recovery
/// controls available until the user continues, skips or explicitly aborts it.
pub(crate) async fn cancel_task(
    state: &AppState,
    id: &str,
) -> Result<Option<TaskSnapshot>, String> {
    let Some(task) = state.tasks.get(id).await else {
        return Ok(None);
    };
    let expected = workflow_operation_for_task(&task.operation);
    if task.status != TaskStatus::WaitingForInput
        || !matches!(
            expected,
            Some(
                WorkflowOperation::Merge
                    | WorkflowOperation::CherryPick
                    | WorkflowOperation::Rebase
                    | WorkflowOperation::Revert
            )
        )
    {
        return state.tasks.cancel(id).await;
    }
    let Some(repo_id) = task.repo_id.as_deref() else {
        return state.tasks.cancel(id).await;
    };
    let target = state
        .repository_targets
        .task_target(repo_id)
        .await
        .map_err(|_| "Cannot verify the current Git operation.")?;
    let actual = state
        .git_commands
        .read_operation(&target.repository_path)
        .await
        .map_err(|_| "Cannot verify the current Git operation.")?;
    if actual == expected || state.tasks.has_active_recovery(repo_id).await {
        return Ok(state.tasks.get(id).await);
    }
    state.tasks.cancel(id).await
}

/// Checks whether a `WaitingForInput` workflow conflict task is already resolved or superseded
/// in Git (e.g. finished/aborted externally or before a restart) and closes it automatically.
pub(crate) async fn reconcile_stale_waiting_task(state: &AppState, task: &TaskSnapshot) -> bool {
    if task.status != TaskStatus::WaitingForInput {
        return false;
    }
    let Some(repo_id) = task.repo_id.as_deref() else {
        return false;
    };
    let Some(expected_op) = workflow_operation_for_task(&task.operation) else {
        return false;
    };
    if state.tasks.has_active_recovery(repo_id).await {
        return false;
    }
    let Ok(target) = state.repository_targets.task_target(repo_id).await else {
        return false;
    };
    let Ok(actual_op) = state
        .git_commands
        .read_operation(&target.repository_path)
        .await
    else {
        return false;
    };
    let is_carry_pull = matches!(
        task.operation.as_str(),
        "pullMergeCarry" | "pullRebaseCarry"
    );
    let stale_outcome = match expected_op {
        WorkflowOperation::Merge
        | WorkflowOperation::CherryPick
        | WorkflowOperation::Revert
        | WorkflowOperation::Rebase => {
            if actual_op == Some(expected_op) {
                None
            } else if actual_op.is_none() && is_carry_pull {
                // Carry-pull transitions from merge/rebase into local restore conflicts without a Git head marker.
                None
            } else if actual_op.is_none() {
                Some((
                    TaskStatus::Succeeded,
                    "The Git conflict operation is no longer in progress; this task was closed automatically.",
                ))
            } else {
                Some((
                    TaskStatus::Cancelled,
                    "Another Git operation is now active; this waiting task was closed automatically.",
                ))
            }
        }
        WorkflowOperation::ShelfApply | WorkflowOperation::ResolveConflicts => {
            if actual_op.is_some() {
                Some((
                    TaskStatus::Cancelled,
                    "Another Git operation is now active; this waiting conflict task was closed automatically.",
                ))
            } else {
                None
            }
        }
    };
    let Some((status, message)) = stale_outcome else {
        return false;
    };
    // Git removes operation markers before the recovery task publishes the final
    // outcome. A concurrent task-list read must not turn an abort into success.
    if state.tasks.has_active_recovery(repo_id).await {
        return false;
    }
    let resolved = state
        .tasks
        .resolve_waiting_for_input(&task.task_id, status, message)
        .await
        .unwrap_or(false);
    if resolved {
        let _ = state.repositories.refresh_metadata(repo_id).await;
    }
    resolved
}

/// Reconciles all `WaitingForInput` workflow conflict tasks whose underlying Git operation is
/// already finished or superseded, returning the closed `(repo_id, task_id)` pairs.
pub(crate) async fn reconcile_stale_waiting_tasks(state: &AppState) -> Vec<(String, String)> {
    let waiting = state.tasks.waiting_tasks().await;
    let mut closed = Vec::new();
    for task in waiting {
        if reconcile_stale_waiting_task(state, &task).await {
            if let Some(repo_id) = task.repo_id {
                closed.push((repo_id, task.task_id));
            }
        }
    }
    closed
}
