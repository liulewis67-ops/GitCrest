use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus {
    Queued,
    Running,
    WaitingForInput,
    Succeeded,
    Failed,
    Cancelled,
}

impl TaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskErrorCategory {
    Authentication,
    Network,
    GitUnavailable,
    CommandFailed,
    PushRejected,
    OutcomeUnknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSnapshot {
    pub task_id: String,
    pub repo_id: Option<String>,
    #[serde(default)]
    pub target_path: Option<String>,
    #[serde(default)]
    pub result_repo_id: Option<String>,
    pub operation: String,
    pub status: TaskStatus,
    pub phase: String,
    pub progress: Option<u8>,
    pub message: Option<String>,
    pub error_category: Option<TaskErrorCategory>,
    #[serde(default)]
    pub failure_code: Option<super::git_result::GitFailureCode>,
    #[serde(default)]
    pub command_exit_code: Option<i32>,
    #[serde(default)]
    pub diagnostics_truncated: bool,
    pub logs: Vec<String>,
    pub created_at_ms: u128,
    pub updated_at_ms: u128,
    pub cancel_requested: bool,
}
