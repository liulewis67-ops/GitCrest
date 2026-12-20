use axum::{
    extract::{rejection::JsonRejection, Path, State},
    http::StatusCode,
    Json,
};

use crate::domain::diff::DiffScope;
use crate::domain::git_result::GitFailureCode;
use crate::domain::status::{ChangeCategory, StatusSnapshot};
use crate::git::command::PlannedCommitAction;
use crate::{
    api::error::{ApiError, ApiErrorCode},
    features::{
        commits,
        diff::{self, DiffError},
        tasks::{TaskFailure, TaskSnapshot},
    },
    ports::diff::{DiffGitPort, DiffWorktreePort},
    state::AppState,
};
enum CommitPatchError {
    Invalid,
    Stale,
    Diff(DiffError),
}

async fn selected_commit_patch(
    git: &impl DiffGitPort,
    worktree: &dyn DiffWorktreePort,
    repo_id: &str,
    repository_path: &std::path::Path,
    snapshot: &StatusSnapshot,
    selections: &[commits::CommitSelection],
) -> Result<Option<Vec<u8>>, CommitPatchError> {
    if selections.is_empty() {
        return Ok(None);
    }
    commits::validate_selection_shape(selections).map_err(|_| CommitPatchError::Invalid)?;
    let mut selected_patch = Vec::new();
    for selection in selections {
        let file = snapshot
            .files
            .iter()
            .find(|file| file.path == selection.path)
            .filter(|file| file.categories.contains(&ChangeCategory::Staged))
            .ok_or(CommitPatchError::Invalid)?;
        let current = diff::read_with_patch(
            git,
            worktree,
            repo_id.to_owned(),
            repository_path,
            file,
            DiffScope::Index,
        )
        .await
        .map_err(CommitPatchError::Diff)?;
        if current.document.revision != selection.revision {
            return Err(CommitPatchError::Stale);
        }
        let diff_selections = selection
            .selections
            .iter()
            .cloned()
            .map(Into::into)
            .collect::<Vec<_>>();
        selected_patch.extend(
            diff::select_changes(&current, &diff_selections)
                .map_err(|_| CommitPatchError::Invalid)?,
        );
    }
    Ok(Some(selected_patch))
}

fn map_commit_patch_error(error: CommitPatchError) -> ApiError {
    match error {
        CommitPatchError::Invalid => {
            ApiError::from_commit_error(commits::CommitError::InvalidSelection)
        }
        CommitPatchError::Stale => {
            ApiError::from_commit_error(commits::CommitError::StaleSelection)
        }
        CommitPatchError::Diff(error) => ApiError::from_diff_error(error),
    }
}

pub(crate) async fn submit_commit_request(
    state: AppState,
    repo_id: String,
    request: commits::CommitRequest,
) -> Result<TaskSnapshot, ApiError> {
    commit_repository(State(state), Path(repo_id), Ok(Json(request)))
        .await
        .map(|(_, Json(task))| task)
}

pub(super) async fn commit_repository(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    request: Result<Json<commits::CommitRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TaskSnapshot>), ApiError> {
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            ApiErrorCode::RequestInvalid,
            "A commit message is required.",
        )
    })?;
    commits::validate_message(&request.message).map_err(ApiError::from_commit_error)?;
    if let Some(intent) = request.intent.clone() {
        return commit_repository_with_intent(state, repo_id, request, intent).await;
    }
    if request.amend
        && state
            .repositories
            .refresh_metadata(&repo_id)
            .await
            .map_err(ApiError::from_repository_error)?
            .head
            .is_none()
    {
        return Err(ApiError::from_commit_error(
            commits::CommitError::AmendRequiresHead,
        ));
    }
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let snapshot = state
        .status
        .snapshot(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    commits::validate_snapshot(&snapshot).map_err(ApiError::from_commit_error)?;
    commits::validate_selection_shape(&request.selections).map_err(ApiError::from_commit_error)?;
    let _selected_patch = selected_commit_patch(
        &state.git_commands,
        state.diff_worktree.as_ref(),
        &repo_id,
        &target.repository_path,
        &snapshot,
        &request.selections,
    )
    .await
    .map_err(map_commit_patch_error)?;

    let pipelines = state.pipelines.clone();
    let repositories = state.repositories.clone();
    let status_service = state.status.clone();
    let commands = state.git_commands.clone();
    let worktree = state.diff_worktree.clone();
    let task_repo_id = repo_id.clone();
    let repository_path = target.repository_path;
    let message = request.message;
    let amend = request.amend;
    let sign_off = request.sign_off;
    let sign = request.sign;
    let commit_selections = request.selections;
    let task = state
        .tasks
        .submit(
            Some(repo_id),
            None,
            target.resource_key,
            "commit",
            move |context| async move {
                let before = repositories
                    .refresh_metadata(&task_repo_id)
                    .await
                    .map_err(|_| {
                        TaskFailure::Failed(
                            "Could not read repository metadata before committing".into(),
                        )
                    })?;
                let current = status_service.snapshot(&task_repo_id).await.map_err(|_| {
                    TaskFailure::Failed(
                        "Could not refresh repository status before committing".into(),
                    )
                })?;
                commits::validate_snapshot(&current).map_err(|error| {
                    TaskFailure::Failed(format!("Commit precondition changed: {error:?}"))
                })?;
                let selected_patch = selected_commit_patch(
                    &commands,
                    worktree.as_ref(),
                    &task_repo_id,
                    &repository_path,
                    &current,
                    &commit_selections,
                )
                .await
                .map_err(|error| {
                    TaskFailure::Failed(match error {
                        CommitPatchError::Invalid => "Commit selection is no longer valid".into(),
                        CommitPatchError::Stale => {
                            "The staged diff became stale; refresh and select changes again".into()
                        }
                        CommitPatchError::Diff(_) => {
                            "Could not refresh the selected staged diff before committing".into()
                        }
                    })
                })?;
                if amend && before.head.is_none() {
                    return Err(TaskFailure::Failed(
                        "An existing commit is required to amend".into(),
                    ));
                }
                let result = commands
                    .execute_commit(
                        &repository_path,
                        message,
                        amend,
                        sign_off,
                        sign,
                        selected_patch,
                        before.head.clone(),
                        context,
                    )
                    .await;
                let after = repositories.refresh_metadata(&task_repo_id).await;
                if let Ok(after) = after {
                    if (result.is_ok() || before.head != after.head) && after.head.is_some() {
                        if let (false, Some(branch), Some(oid)) =
                            (after.detached, after.branch, after.head)
                        {
                            pipelines
                                .on_commit_succeeded(
                                    crate::features::pipelines::service::PushedBranch {
                                        repo_id: task_repo_id.clone(),
                                        branch,
                                        oid,
                                    },
                                )
                                .await;
                        }
                        return Ok(None);
                    }
                }
                result.map(|()| None)
            },
        )
        .await
        .map_err(ApiError::task_submit)?;
    Ok((StatusCode::ACCEPTED, Json(task)))
}

async fn commit_repository_with_intent(
    state: AppState,
    repo_id: String,
    request: commits::CommitRequest,
    intent: commits::SelectionCommitIntent,
) -> Result<(StatusCode, Json<TaskSnapshot>), ApiError> {
    commits::validate_selection_intent(&intent, request.amend, &request.selections)
        .map_err(ApiError::from_commit_error)?;

    let fingerprint = commits::request_fingerprint(&request);
    match state
        .commit_requests
        .check(&repo_id, &intent.request_id, &fingerprint)
    {
        commits::RequestDeduplication::ExistingTask(task_id) => {
            if let Some(existing) = state.tasks.get(&task_id).await {
                return Ok((StatusCode::ACCEPTED, Json(existing)));
            }
        }
        commits::RequestDeduplication::Conflict => {
            return Err(ApiError::from_commit_error(
                commits::CommitError::ConflictingRequestId,
            ));
        }
        commits::RequestDeduplication::New => {}
    }

    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;

    let pipelines = state.pipelines.clone();
    let repositories = state.repositories.clone();
    let status_service = state.status.clone();
    let commands = state.git_commands.clone();
    let worktree = state.diff_worktree.clone();
    let events = state.events.clone();
    let task_repo_id = repo_id.clone();
    let repository_path = target.repository_path;
    let message = request.message;
    let amend = request.amend;
    let sign_off = request.sign_off;
    let sign = request.sign;
    let request_id = intent.request_id.clone();

    let task = state
        .tasks
        .submit(
            Some(repo_id.clone()),
            None,
            target.resource_key,
            "commit",
            move |context| async move {
                context.progress("Validating commit plan", Some(10)).await;
                let before = repositories
                    .refresh_metadata(&task_repo_id)
                    .await
                    .map_err(|_| {
                        TaskFailure::Failed(
                            "Could not read repository metadata before committing".into(),
                        )
                    })?;
                if amend && before.head.is_none() {
                    return Err(TaskFailure::Failed(
                        "An existing commit is required to amend".into(),
                    ));
                }
                if let Some(expected_head) = &intent.expected_head {
                    if expected_head != &before.head {
                        return Err(TaskFailure::diagnosed(
                            GitFailureCode::PreconditionChanged,
                            "Repository HEAD changed before committing. Refresh and try again.",
                        ));
                    }
                }
                let current = status_service.snapshot(&task_repo_id).await.map_err(|_| {
                    TaskFailure::Failed(
                        "Could not refresh repository status before committing".into(),
                    )
                })?;
                commits::validate_snapshot_no_conflicts(&current).map_err(|_| {
                    TaskFailure::Failed("Resolve repository conflicts before committing".into())
                })?;

                let mut planned_actions = Vec::with_capacity(intent.files.len());
                for item in &intent.files {
                    let file = current
                        .files
                        .iter()
                        .find(|entry| entry.path == item.path())
                        .ok_or_else(|| {
                            TaskFailure::Failed(format!(
                                "Selected file is no longer changed: {}",
                                item.path()
                            ))
                        })?;
                    if file.is_conflicted() {
                        return Err(TaskFailure::Failed(
                            "Resolve repository conflicts before committing".into(),
                        ));
                    }
                    let is_staged = file.categories.contains(&ChangeCategory::Staged);
                    let is_working = file.categories.contains(&ChangeCategory::Unstaged)
                        || file.categories.contains(&ChangeCategory::Untracked);
                    if file.categories.contains(&ChangeCategory::Ignored) && !is_staged {
                        return Err(TaskFailure::Failed(format!(
                            "Ignored file cannot be committed: {}",
                            file.path
                        )));
                    }

                    match item {
                        commits::CommitFileIntent::Whole {
                            path,
                            source,
                            expected_revision,
                        } => {
                            let scope = match source {
                                commits::CommitFileSource::Index => {
                                    if !is_staged {
                                        return Err(TaskFailure::Failed(format!(
                                            "Selected file is no longer staged: {path}"
                                        )));
                                    }
                                    DiffScope::Index
                                }
                                commits::CommitFileSource::WorkingTree => {
                                    if !is_working {
                                        return Err(TaskFailure::Failed(format!(
                                            "Selected file has no working tree changes: {path}"
                                        )));
                                    }
                                    DiffScope::WorkingTree
                                }
                            };
                            if let Some(expected_rev) = expected_revision {
                                let current_diff = diff::read_with_patch(
                                    &commands,
                                    worktree.as_ref(),
                                    task_repo_id.clone(),
                                    &repository_path,
                                    file,
                                    scope,
                                )
                                .await
                                .map_err(|_| {
                                    TaskFailure::Failed(
                                        "Could not verify the selected file revision before committing"
                                            .into(),
                                    )
                                })?;
                                if current_diff.document.revision != *expected_rev {
                                    return Err(TaskFailure::diagnosed(
                                        GitFailureCode::PreconditionChanged,
                                        "The selected file changed before committing. Refresh and try again.",
                                    ));
                                }
                            }
                            match source {
                                commits::CommitFileSource::Index => {
                                    planned_actions.push(PlannedCommitAction::IndexWhole {
                                        path: path.clone(),
                                        original_path: file.original_path.clone(),
                                    });
                                }
                                commits::CommitFileSource::WorkingTree => {
                                    let on_disk = std::fs::symlink_metadata(repository_path.join(path)).is_ok();
                                    let deleted = !on_disk;
                                    planned_actions.push(PlannedCommitAction::WorkingTreeWhole {
                                        path: path.clone(),
                                        original_path: file.original_path.clone(),
                                        deleted,
                                    });
                                }
                            }
                        }
                        commits::CommitFileIntent::Hunks {
                            path,
                            source,
                            revision,
                            selections,
                        } => {
                            let scope = match source {
                                commits::CommitFileSource::Index => {
                                    if !is_staged {
                                        return Err(TaskFailure::Failed(format!(
                                            "Selected file is no longer staged: {path}"
                                        )));
                                    }
                                    DiffScope::Index
                                }
                                commits::CommitFileSource::WorkingTree => {
                                    if !is_working {
                                        return Err(TaskFailure::Failed(format!(
                                            "Selected file has no working tree changes: {path}"
                                        )));
                                    }
                                    DiffScope::WorkingTree
                                }
                            };
                            let current_diff = diff::read_with_patch(
                                &commands,
                                worktree.as_ref(),
                                task_repo_id.clone(),
                                &repository_path,
                                file,
                                scope,
                            )
                            .await
                            .map_err(|_| {
                                TaskFailure::Failed(
                                    "Could not refresh the selected diff before committing".into(),
                                )
                            })?;
                            if current_diff.document.revision != *revision {
                                return Err(TaskFailure::diagnosed(
                                    GitFailureCode::PreconditionChanged,
                                    "The selected diff became stale; refresh and select changes again.",
                                ));
                            }
                            let diff_selections = selections
                                .iter()
                                .cloned()
                                .map(Into::into)
                                .collect::<Vec<_>>();
                            let patch = diff::select_changes(&current_diff, &diff_selections)
                                .map_err(|_| {
                                    TaskFailure::Failed("Commit selection is no longer valid".into())
                                })?;
                            match source {
                                commits::CommitFileSource::Index => {
                                    planned_actions.push(PlannedCommitAction::IndexHunks {
                                        path: path.clone(),
                                        patch,
                                    });
                                }
                                commits::CommitFileSource::WorkingTree => {
                                    planned_actions.push(PlannedCommitAction::WorkingTreeHunks {
                                        path: path.clone(),
                                        patch,
                                    });
                                }
                            }
                        }
                    }
                }

                let outcome = commands
                    .execute_selection_commit(
                        &repository_path,
                        message,
                        amend,
                        sign_off,
                        sign,
                        before.head.clone(),
                        planned_actions,
                        context.clone(),
                    )
                    .await?;

                let after = repositories.refresh_metadata(&task_repo_id).await;
                if let Ok(after) = after {
                    if let (false, Some(branch)) = (after.detached, after.branch) {
                        pipelines
                            .on_commit_succeeded(
                                crate::features::pipelines::service::PushedBranch {
                                    repo_id: task_repo_id.clone(),
                                    branch,
                                    oid: outcome.commit_oid.clone(),
                                },
                            )
                            .await;
                    }
                }
                events.publish(
                    Some(task_repo_id.clone()),
                    "repository.commit.completed",
                    serde_json::json!({
                        "taskId": context.task_id(),
                        "repoId": task_repo_id,
                        "requestId": request_id,
                        "commitOid": outcome.commit_oid,
                        "affectedPaths": outcome.affected_paths,
                        "needsFullResync": outcome.needs_full_resync,
                    }),
                );
                Ok(None)
            },
        )
        .await
        .map_err(ApiError::task_submit)?;

    state.commit_requests.record(
        repo_id,
        intent.request_id,
        fingerprint,
        task.task_id.clone(),
    );

    Ok((StatusCode::ACCEPTED, Json(task)))
}
