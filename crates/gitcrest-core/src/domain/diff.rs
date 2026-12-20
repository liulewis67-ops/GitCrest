use super::status::ChangeKind;

#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub enum DiffScope {
    WorkingTree,
    Index,
    Commit,
}

/// How much unchanged text a patch carries around each change.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DiffContext {
    /// Three lines of context: the hunks that staging selections address.
    #[default]
    Hunks,
    /// The whole file as a single hunk, for reading both sides in full.
    FullFile,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiffSelection {
    pub hunk_index: usize,
    pub row_index: Option<usize>,
    /// One half of a row that pairs a deleted line with an added line; `None` selects the whole row.
    pub side: Option<DiffRowSide>,
}

/// The deleted (old) or added (new) line of a change row.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffRowSide {
    Old,
    New,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffContentStatus {
    Text,
    Binary,
    Empty,
    Conflicted,
    Ignored,
    Symlink,
    Submodule,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DiffWorktreeEntryKind {
    Regular,
    Missing,
    Symlink,
    Directory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffRowKind {
    Context,
    Change,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiffRow {
    pub kind: DiffRowKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub patch_change_lines: Vec<usize>,
    pub old_position: Option<u32>,
    pub new_position: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiffHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub rows: Vec<DiffRow>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiffDocument {
    pub repo_id: String,
    pub path: String,
    pub revision: String,
    pub original_path: Option<String>,
    pub scope: DiffScope,
    pub change_kind: ChangeKind,
    pub status: DiffContentStatus,
    pub hunks: Vec<DiffHunk>,
}
