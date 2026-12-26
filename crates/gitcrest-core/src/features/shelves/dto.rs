use serde::{Deserialize, Serialize};

use crate::domain::shelf::ShelfSnapshot;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ShelfDiffScope {
    WorkingTree,
    Index,
    Commit,
}

impl From<ShelfDiffScope> for crate::domain::diff::DiffScope {
    fn from(scope: ShelfDiffScope) -> Self {
        match scope {
            ShelfDiffScope::WorkingTree => Self::WorkingTree,
            ShelfDiffScope::Index => Self::Index,
            ShelfDiffScope::Commit => Self::Commit,
        }
    }
}

impl From<crate::domain::diff::DiffScope> for ShelfDiffScope {
    fn from(scope: crate::domain::diff::DiffScope) -> Self {
        match scope {
            crate::domain::diff::DiffScope::WorkingTree => Self::WorkingTree,
            crate::domain::diff::DiffScope::Index => Self::Index,
            crate::domain::diff::DiffScope::Commit => Self::Commit,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShelfSnapshotDto {
    pub(crate) shelf_id: String,
    pub(crate) repo_id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) paths: Vec<String>,
    pub(crate) scope: Option<ShelfDiffScope>,
    pub(crate) head_oid: Option<String>,
    pub(crate) created_at_ms: i64,
}

impl From<ShelfSnapshot> for ShelfSnapshotDto {
    fn from(snapshot: ShelfSnapshot) -> Self {
        Self {
            shelf_id: snapshot.shelf_id,
            repo_id: snapshot.repo_id,
            name: snapshot.name,
            description: snapshot.description,
            paths: snapshot.paths,
            scope: snapshot.scope.map(Into::into),
            head_oid: snapshot.head_oid,
            created_at_ms: snapshot.created_at_ms,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ShelfSelectionRequest {
    pub(crate) path: String,
    pub(crate) scope: ShelfDiffScope,
    pub(crate) revision: String,
    #[serde(default)]
    pub(crate) selections: Vec<ShelfDiffSelection>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ShelfDiffSelection {
    pub(crate) hunk_index: usize,
    #[serde(default)]
    pub(crate) row_index: Option<usize>,
    #[serde(default)]
    pub(crate) side: Option<crate::domain::diff::DiffRowSide>,
}

impl From<ShelfDiffSelection> for crate::domain::diff::DiffSelection {
    fn from(selection: ShelfDiffSelection) -> Self {
        Self {
            hunk_index: selection.hunk_index,
            row_index: selection.row_index,
            side: selection.side,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ShelfCreateRequest {
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) expected_head_oid: Option<String>,
    pub(crate) items: Vec<ShelfSelectionRequest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShelfDetailResponse {
    pub(crate) shelf: ShelfSnapshotDto,
    pub(crate) patch: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShelfApplyPreviewResponse {
    pub(crate) shelf: ShelfSnapshotDto,
    pub(crate) expected_head_oid: Option<String>,
    pub(crate) preview_revision: String,
    pub(crate) can_apply_cleanly: bool,
    pub(crate) can_apply_with_conflicts: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ShelfApplyRequest {
    pub(crate) expected_head_oid: Option<String>,
    pub(crate) preview_revision: String,
}
