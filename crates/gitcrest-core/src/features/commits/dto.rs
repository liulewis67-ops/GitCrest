use serde::{Deserialize, Deserializer};

fn deserialize_optional_nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitRequest {
    pub message: String,
    #[serde(default)]
    pub amend: bool,
    #[serde(default)]
    pub sign_off: bool,
    #[serde(default)]
    pub sign: bool,
    #[serde(default)]
    pub selections: Vec<CommitSelection>,
    #[serde(default)]
    pub intent: Option<SelectionCommitIntent>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitSelectionMode {
    Selection,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitFileSource {
    Index,
    WorkingTree,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum CommitFileIntent {
    Whole {
        path: String,
        source: CommitFileSource,
        #[serde(default, rename = "expectedRevision")]
        expected_revision: Option<String>,
    },
    Hunks {
        path: String,
        source: CommitFileSource,
        revision: String,
        selections: Vec<CommitDiffSelection>,
    },
}

impl CommitFileIntent {
    pub fn path(&self) -> &str {
        match self {
            Self::Whole { path, .. } | Self::Hunks { path, .. } => path,
        }
    }

    pub fn source(&self) -> CommitFileSource {
        match self {
            Self::Whole { source, .. } | Self::Hunks { source, .. } => *source,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelectionCommitIntent {
    pub mode: CommitSelectionMode,
    #[serde(default)]
    pub files: Vec<CommitFileIntent>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub expected_head: Option<Option<String>>,
    pub request_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitSelection {
    pub path: String,
    pub revision: String,
    pub selections: Vec<CommitDiffSelection>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitDiffSelection {
    pub hunk_index: usize,
    #[serde(default)]
    pub row_index: Option<usize>,
    #[serde(default)]
    pub side: Option<crate::domain::diff::DiffRowSide>,
}

impl From<CommitDiffSelection> for crate::domain::diff::DiffSelection {
    fn from(selection: CommitDiffSelection) -> Self {
        Self {
            hunk_index: selection.hunk_index,
            row_index: selection.row_index,
            side: selection.side,
        }
    }
}
