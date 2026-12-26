use axum::{
    extract::{
        rejection::{JsonRejection, QueryRejection},
        Path, Query, State,
    },
    http::StatusCode,
    Json,
};

use crate::{
    api::error::{ApiError, ApiErrorCode},
    domain::{
        diff::DiffScope,
        git_result::GitFailureCode,
        shelf::{ShelfRecord, ShelfSnapshot},
        status::{overlapping_worktree_paths, ChangeKind, StatusFile},
        time::unix_time_ms,
    },
    features::shelves,
    state::AppState,
    TaskFailure, TaskSnapshot,
};

use super::{
    dto::{
        StashApplyRequest, StashCreateRequest, StashDropRequest, StashDropStatus, StashDropped,
        StashImportRequest, StashImported, StashPreview, StashPreviewQuery,
    },
    ops,
    service::StashError,
};

pub(super) fn api_error(error: StashError) -> ApiError {
    match error {
        StashError::Invalid => ApiError::new(
            StatusCode::BAD_REQUEST,
            ApiErrorCode::RequestInvalid,
            "A full stash commit ID is required.",
        ),
        StashError::NotFound => ApiError::new(
            StatusCode::NOT_FOUND,
            ApiErrorCode::StashNotFound,
            "This stash entry no longer exists or has moved. Refresh the list and review it again.",
        ),
        StashError::TooLarge => ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            ApiErrorCode::HistoryTooLarge,
            "The stash is too large to handle here.",
        ),
        StashError::GitUnavailable => ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            ApiErrorCode::GitUnavailable,
            "Git could not be started. Install Git or check that it is on PATH.",
        ),
        StashError::TimedOut | StashError::Failed => ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            ApiErrorCode::HistoryUnavailable,
            "Git could not complete the stash request.",
        ),
    }
}

fn invalid_body() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        ApiErrorCode::RequestInvalid,
        "The stash request is incomplete.",
    )
}

pub(super) async fn preview_stash(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    query: Result<Query<StashPreviewQuery>, QueryRejection>,
) -> Result<Json<StashPreview>, ApiError> {
    let Query(query) = query.map_err(|_| invalid_body())?;
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let entry = ops::entry_for(&target.repository_path, &query.oid)
        .await
        .map_err(api_error)?;
    let mut paths = ops::restore_paths(&target.repository_path, &entry)
        .await
        .map_err(api_error)?;
    let metadata = state
        .repositories
        .refresh_metadata(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let status = state
        .status
        .snapshot(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let overlapping_dirty_paths: Vec<String> = status
        .files
        .iter()
        .filter(|file| file.has_unignored_changes() && paths.contains(&file.path))
        .map(|file| file.path.clone())
        .collect();
    let operation_in_progress =
        metadata.state != "normal" || status.files.iter().any(StatusFile::is_conflicted);
    let omitted_path_count = paths.len().saturating_sub(ops::MAX_LISTED_PATHS);
    paths.truncate(ops::MAX_LISTED_PATHS);
    Ok(Json(StashPreview {
        repo_id,
        oid: entry.oid,
        index: entry.index,
        head_oid: metadata.head,
        base_oid: entry.base_oid,
        paths,
        omitted_path_count,
        can_apply: !operation_in_progress,
        overlapping_dirty_paths,
        operation_in_progress,
    }))
}

pub(crate) async fn apply_stash(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    request: Result<Json<StashApplyRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TaskSnapshot>), ApiError> {
    let Json(request) = request.map_err(|_| invalid_body())?;
    let requested_paths = validate_stash_paths(request.paths)?;
    let is_partial = !requested_paths.is_empty();
    if is_partial && request.pop {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            ApiErrorCode::RequestInvalid,
            "Pop is only available when applying an entire stash entry.",
        ));
    }
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let entry = ops::entry_for(&target.repository_path, &request.oid)
        .await
        .map_err(api_error)?;
    if is_partial {
        let saved_paths = ops::restore_paths(&target.repository_path, &entry)
            .await
            .map_err(api_error)?;
        let saved_set: std::collections::HashSet<&str> =
            saved_paths.iter().map(String::as_str).collect();
        if !requested_paths
            .iter()
            .all(|path| saved_set.contains(path.as_str()))
        {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                ApiErrorCode::RequestInvalid,
                "One or more selected paths are not part of this stash entry.",
            ));
        }
    }
    let metadata = state
        .repositories
        .refresh_metadata(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    if metadata.state != "normal" {
        return Err(ApiError::state_conflict(
            "Finish the running merge, rebase or similar operation before applying a stash.",
        ));
    }
    if request.expected_head_oid.is_some() && request.expected_head_oid != metadata.head {
        return Err(ApiError::state_conflict(
            "HEAD moved after the stash was reviewed. Review it again before applying.",
        ));
    }
    let path = target.repository_path;
    let commands = state.git_commands.clone();
    let before_index = commands.read_index_tree(&path).await.map_err(|_| {
        ApiError::state_conflict("Resolve existing index conflicts before applying a stash.")
    })?;
    let status_service = state.status.clone();
    let repositories = state.repositories.clone();
    let task_repo_id = repo_id.clone();
    let expected_head = metadata.head;
    let oid = entry.oid.clone();
    let pop = request.pop;
    let operation = if pop { "stashPop" } else { "stashApply" };
    let operation = format!("{operation}:{oid}:{before_index}");
    let task = state
        .tasks
        .submit(
            Some(repo_id),
            None,
            target.resource_key,
            &operation,
            move |context| async move {
                let entry = ops::entry_for(&path, &oid).await.map_err(|_| {
                    TaskFailure::Failed(
                        "The stash entry changed before it could be applied. Review it again."
                            .into(),
                    )
                })?;
                let repository = repositories.refresh_metadata(&task_repo_id).await
                    .map_err(|_| TaskFailure::command_failed("Could not check the stash target.".into()))?;
                if repository.state != "normal" || repository.head != expected_head
                    || commands.read_index_tree(&path).await? != before_index
                {
                    return Err(TaskFailure::diagnosed(GitFailureCode::PreconditionChanged, "The repository changed before applying the stash. Review it again."));
                }
                let changes = status_service.snapshot(&task_repo_id).await
                    .map_err(|_| TaskFailure::command_failed("Could not inspect local changes before applying the stash.".into()))?;
                let saved_paths = ops::restore_paths(&path, &entry).await
                    .map_err(|_| TaskFailure::command_failed("Could not read the saved stash paths.".into()))?;
                let target_paths = if is_partial {
                    let saved_set: std::collections::HashSet<&str> =
                        saved_paths.iter().map(String::as_str).collect();
                    if !requested_paths.iter().all(|p| saved_set.contains(p.as_str())) {
                        return Err(TaskFailure::diagnosed(
                            GitFailureCode::PreconditionChanged,
                            "The stash entry changed before selected paths could be restored. Review it again.",
                        ));
                    }
                    requested_paths
                } else {
                    saved_paths
                };
                let local_paths = overlapping_worktree_paths(&changes.files, &target_paths);
                let indexed_overlap = if !is_partial {
                    if let Some(untracked) = entry.untracked_oid.as_deref().filter(|_| local_paths.is_empty()) {
                        ops::untracked_overlaps_index(&path, untracked, &before_index).await
                            .map_err(|_| TaskFailure::command_failed("Could not check the stash's untracked paths against the index.".into()))?
                    } else { false }
                } else {
                    false
                };
                let merge_saved = is_partial || !local_paths.is_empty() || indexed_overlap;
                let applied = if merge_saved {
                    let base = entry.base_oid.as_deref().ok_or_else(|| TaskFailure::command_failed("The stash base is unavailable.".into()))?;
                    commands.merge_stash_with_local_changes(
                        &path,
                        (base, &before_index, &oid),
                        entry.untracked_oid.as_deref(),
                        &local_paths,
                        is_partial.then_some(target_paths.as_slice()),
                        context.clone(),
                    ).await
                } else {
                    commands.execute_stash_apply(&path, &oid, context.clone()).await
                };
                if let Err(error) = applied {
                    let status = status_service.snapshot(&task_repo_id).await.map_err(|_| {
                        TaskFailure::diagnosed(GitFailureCode::OutcomeUnknown, "The stash outcome could not be checked. The stash entry was retained.")
                    })?;
                    if status.files.iter().any(StatusFile::is_conflicted) {
                        return Err(error.with_code(GitFailureCode::RestoreConflict, "The stash has conflicts. Resolve the affected files, then continue. The stash entry was retained."));
                    }
                    return Err(error);
                }
                if merge_saved {
                    commands.restore_saved_change_index(&path, target_paths, before_index, &context).await?;
                }
                if pop {
                    ops::drop_entry(&path, &oid).await.map_err(|_| {
                        TaskFailure::Failed(
                            "The stash was applied, but the original entry could not be dropped."
                                .into(),
                        )
                    })?;
                }
                Ok(None)
            },
        )
        .await
        .map_err(ApiError::task_submit)?;
    Ok((StatusCode::ACCEPTED, Json(task)))
}

pub(crate) async fn drop_stash(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    request: Result<Json<StashDropRequest>, JsonRejection>,
) -> Result<Json<StashDropped>, ApiError> {
    let Json(request) = request.map_err(|_| invalid_body())?;
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    ops::drop_entry(&target.repository_path, &request.oid)
        .await
        .map_err(api_error)?;
    Ok(Json(StashDropped {
        repo_id,
        oid: request.oid,
    }))
}

pub(crate) async fn import_stash(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    request: Result<Json<StashImportRequest>, JsonRejection>,
) -> Result<Json<StashImported>, ApiError> {
    let Json(request) = request.map_err(|_| invalid_body())?;
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let entry = ops::entry_for(&target.repository_path, &request.oid)
        .await
        .map_err(api_error)?;
    let paths = ops::changed_paths(&target.repository_path, &entry)
        .await
        .map_err(api_error)?;
    let patch = ops::import_patch(&target.repository_path, &entry)
        .await
        .map_err(api_error)?;
    shelves::validate_patch(&patch, &paths).map_err(ApiError::from_shelf_error)?;
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            let message: String = entry
                .message
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect();
            if message.trim().is_empty() {
                format!("stash@{{{}}}", entry.index)
            } else {
                message
            }
        });
    let description = format!(
        "Imported from Git stash{}.",
        entry
            .branch
            .as_deref()
            .map(|branch| format!(" made on {branch}"))
            .unwrap_or_default()
    );
    shelves::validate_metadata(&name, &description).map_err(ApiError::from_shelf_error)?;
    let shelf_id = shelves::new_shelf_id();
    let path_count = paths.len();
    let record = ShelfRecord {
        snapshot: ShelfSnapshot {
            shelf_id: shelf_id.clone(),
            repo_id: repo_id.clone(),
            name: name.clone(),
            description,
            paths,
            scope: Some(DiffScope::WorkingTree),
            head_oid: entry.base_oid.clone(),
            created_at_ms: unix_time_ms(),
        },
        patch,
    };
    let store = state.shelf_store.clone();
    tokio::task::spawn_blocking(move || store.save_shelf_record(record))
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                ApiErrorCode::InternalError,
                "The shelf could not be saved.",
            )
        })?
        .map_err(ApiError::from_repository_error)?;
    // The shelf is saved first, so a failed drop never loses the changes.
    let drop_status = if request.drop_after {
        match ops::drop_entry(&target.repository_path, &entry.oid).await {
            Ok(()) => StashDropStatus::Dropped,
            Err(_) => StashDropStatus::Failed,
        }
    } else {
        StashDropStatus::NotRequested
    };
    Ok(Json(StashImported {
        repo_id,
        shelf_id,
        name,
        path_count,
        dropped: matches!(drop_status, StashDropStatus::Dropped),
        drop_status,
    }))
}

fn validate_stash_paths(raw_paths: Vec<String>) -> Result<Vec<String>, ApiError> {
    let mut seen = std::collections::HashSet::new();
    let mut normalized = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed.contains('\0')
            || trimmed.starts_with('/')
            || trimmed.starts_with('\\')
            || trimmed.starts_with('-')
            || trimmed.as_bytes().get(1) == Some(&b':')
        {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                ApiErrorCode::RequestInvalid,
                "Stash file paths must be repository-relative paths.",
            ));
        }
        let path = trimmed.replace('\\', "/");
        if path.split('/').any(|segment| {
            segment.is_empty() || segment == "." || segment == ".." || segment == ".git"
        }) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                ApiErrorCode::RequestInvalid,
                "Stash file paths must stay inside the repository.",
            ));
        }
        if seen.insert(path.clone()) {
            normalized.push(path);
        }
    }
    Ok(normalized)
}

pub(crate) async fn create_stash(
    State(state): State<AppState>,
    Path(repo_id): Path<String>,
    request: Result<Json<StashCreateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TaskSnapshot>), ApiError> {
    let Json(request) = request.map_err(|_| invalid_body())?;
    let message = match request.message {
        Some(raw) => {
            if raw.contains('\0') || raw.chars().count() > 500 {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    ApiErrorCode::RequestInvalid,
                    "The stash message must be at most 500 characters.",
                ));
            }
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => None,
    };
    let paths = validate_stash_paths(request.paths)?;
    let target = state
        .repository_targets
        .task_target(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    let metadata = state
        .repositories
        .refresh_metadata(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    if metadata.state != "normal" {
        return Err(ApiError::state_conflict(
            "Finish the running merge, rebase or similar operation before creating a stash.",
        ));
    }
    if metadata.head.is_none() {
        return Err(ApiError::state_conflict(
            "Create an initial commit before stashing changes.",
        ));
    }
    let status = state
        .status
        .snapshot(&repo_id)
        .await
        .map_err(ApiError::from_repository_error)?;
    if status.files.iter().any(StatusFile::is_conflicted) {
        return Err(ApiError::state_conflict(
            "Resolve existing merge conflicts before creating a stash.",
        ));
    }
    let mut include_untracked = request.include_untracked;
    if paths.is_empty() {
        let has_stashable = status.files.iter().any(|file| match file.kind {
            ChangeKind::Ignored => false,
            ChangeKind::Untracked => include_untracked,
            _ => true,
        });
        if !has_stashable {
            return Err(ApiError::state_conflict(
                "There are no local changes to stash.",
            ));
        }
    } else {
        let selected_set: std::collections::HashSet<&str> =
            paths.iter().map(String::as_str).collect();
        let mut matched_any = false;
        for file in &status.files {
            if selected_set.contains(file.path.as_str()) && file.kind != ChangeKind::Ignored {
                matched_any = true;
                if file.kind == ChangeKind::Untracked {
                    include_untracked = true;
                }
            }
        }
        if !matched_any {
            return Err(ApiError::state_conflict(
                "None of the selected files have local changes to stash.",
            ));
        }
    }
    let repo_path = target.repository_path;
    let commands = state.git_commands.clone();
    let task = state
        .tasks
        .submit(
            Some(repo_id),
            None,
            target.resource_key,
            "stashPush",
            move |context| async move {
                commands
                    .execute_stash_push(
                        &repo_path,
                        message.as_deref(),
                        include_untracked,
                        &paths,
                        context,
                    )
                    .await?;
                Ok(None)
            },
        )
        .await
        .map_err(ApiError::task_submit)?;
    Ok((StatusCode::ACCEPTED, Json(task)))
}

#[cfg(test)]
mod tests {
    use super::validate_stash_paths;

    #[test]
    fn validate_stash_paths_normalizes_and_dedups() {
        let paths = validate_stash_paths(vec![
            "src\\a.ts".into(),
            "src/a.ts".into(),
            "README.md".into(),
        ])
        .ok()
        .expect("valid paths");
        assert_eq!(paths, vec!["src/a.ts", "README.md"]);
    }

    #[test]
    fn validate_stash_paths_rejects_traversal_and_flags() {
        for bad in [
            "",
            "../secret",
            "/etc/passwd",
            "C:\\Windows\\win.ini",
            "-u",
            ".git/config",
        ] {
            assert!(
                validate_stash_paths(vec![bad.into()]).is_err(),
                "expected error for {bad}"
            );
        }
    }
}
