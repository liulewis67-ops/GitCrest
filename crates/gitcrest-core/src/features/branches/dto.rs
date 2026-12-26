use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BranchFavoriteRequest {
    pub(crate) full_name: String,
    pub(crate) favorite: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchSwitchPreflight {
    pub(crate) repo_id: String,
    pub(crate) current: Option<String>,
    pub(crate) target: String,
    /// The local branch that will be checked out; for a remote target, the branch that tracks it.
    pub(crate) local_branch: String,
    /// A remote target has no local branch tracking it yet, so one is created.
    pub(crate) creates_local_branch: bool,
    /// The target is a commit, so HEAD will be detached.
    pub(crate) detached: bool,
    pub(crate) is_clean: bool,
    pub(crate) dirty_files: Vec<String>,
    pub(crate) potentially_overwritten_paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BranchNameQuery {
    pub(crate) name: String,
    /// `name` is a remote-tracking branch such as `origin/feature`.
    #[serde(default)]
    pub(crate) remote: bool,
    /// `name` is a commit id, checked out with a detached HEAD.
    #[serde(default)]
    pub(crate) commit: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SwitchBranchRequest {
    pub(crate) name: String,
    /// `name` is a remote-tracking branch such as `origin/feature`: it is fetched first, then
    /// checked out through a local tracking branch that is created or fast-forwarded as needed.
    #[serde(default)]
    pub(crate) remote: bool,
    /// `name` is a commit id: it is checked out with a detached HEAD.
    #[serde(default)]
    pub(crate) commit: bool,
    /// Local-first non-blocking switch: preserve overlapping uncommitted changes before switching
    /// and 3-way restore them onto the target branch/commit instead of rejecting with 409.
    #[serde(default)]
    pub(crate) carry_changes: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateBranchRequest {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) checkout: bool,
    #[serde(default)]
    pub(crate) worktree_path: Option<String>,
    #[serde(default)]
    pub(crate) start_point: Option<String>,
    /// Ignored local files (such as .env) to copy into the new worktree; only used with worktreePath.
    #[serde(default)]
    pub(crate) copy_files: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RenameBranchRequest {
    pub(crate) name: String,
    pub(crate) new_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BranchNameRequest {
    pub(super) name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeleteBranchRequest {
    pub(crate) name: String,
    pub(crate) allow_unmerged: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BranchDeletePreview {
    pub(super) name: String,
    pub(super) is_current: bool,
    pub(super) unmerged_commit_count: u32,
    pub(super) requires_confirmation: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub prunable: bool,
    pub is_current: bool,
    pub is_main: bool,
    pub is_dirty: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSnapshot {
    pub repo_id: String,
    pub worktrees: Vec<WorktreeInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RemoveWorktreeRequest {
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) force: bool,
    /// Also deletes the branch the worktree had checked out, once the folder is gone.
    #[serde(default)]
    pub(crate) delete_branch: bool,
    /// Lets `delete_branch` remove a branch whose commits are not merged into the current branch.
    #[serde(default)]
    pub(crate) allow_unmerged: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AddWorktreeRequest {
    pub(crate) branch: String,
    pub(crate) path: String,
    /// `branch` names a remote-tracking branch such as `origin/feature`; a local tracking branch is created.
    #[serde(default)]
    pub(crate) from_remote: bool,
    /// Ignored local files (such as .env) to copy into the new worktree.
    #[serde(default)]
    pub(crate) copy_files: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WorktreeFolderQuery {
    pub(super) path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorktreeFolderCheck {
    /// `ok`, `notAbsolute`, `notEmpty` or `isFile`.
    pub(super) status: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CopyableFile {
    pub(super) path: String,
    pub(super) size_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CopyableFiles {
    pub(super) files: Vec<CopyableFile>,
    pub(super) omitted_count: usize,
}
