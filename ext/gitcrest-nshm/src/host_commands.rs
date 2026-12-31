use std::sync::OnceLock;

use tokio::sync::{mpsc, oneshot};

#[derive(Clone, Debug)]
pub struct DiffWindowOpenRequest {
    pub repo_id: String,
    pub path: String,
    pub scope: String,
    pub commit_oid: String,
    pub from_oid: String,
    pub to_oid: String,
}

#[derive(Clone, Debug)]
pub struct ConflictWindowOpenRequest {
    pub repo_id: String,
    pub task_id: String,
    pub path: String,
}

pub enum HostCommand {
    RestartAfterUpdate {
        session: String,
        engine: std::sync::Arc<gitcrest_core::CoreEngine>,
        reply: oneshot::Sender<Result<bool, String>>,
    },
    OpenDiffWindow(DiffWindowOpenRequest),
    OpenConflictWindow(ConflictWindowOpenRequest),
    CloseConflictWindow {
        repo_id: String,
        task_id: String,
    },
    FocusMainWindow {
        open_repo_path: Option<String>,
    },
    ReturnToTaskCenter {
        repo_id: String,
        task_id: String,
    },
    SetThemeDark(bool),
    SyncAppearance {
        dark: bool,
        payload_json: String,
    },
    SyncLocale(String),
    ChooseFolder {
        title: String,
        reply: oneshot::Sender<Option<String>>,
    },
    SaveTextFile {
        suggested_name: String,
        content: String,
        reply: oneshot::Sender<Result<Option<String>, String>>,
    },
    CopyToClipboard(String),
    RevealInFolder(String),
    OpenExternalUrl(String),
    LaunchExternalTool {
        command: String,
        target_path: String,
    },
}

static HOST_CMD_TX: OnceLock<mpsc::UnboundedSender<HostCommand>> = OnceLock::new();

/// Initialize the GPUI main-thread host command channel. Call once during desktop startup.
pub fn init_host_commands() -> mpsc::UnboundedReceiver<HostCommand> {
    let (tx, rx) = mpsc::unbounded_channel();
    let _ = HOST_CMD_TX.set(tx);
    rx
}

pub fn send_host_command(cmd: HostCommand) -> Result<(), String> {
    HOST_CMD_TX
        .get()
        .ok_or_else(|| "Desktop host command channel is not initialized".to_owned())?
        .send(cmd)
        .map_err(|_| "Desktop host command channel is closed".to_owned())
}
