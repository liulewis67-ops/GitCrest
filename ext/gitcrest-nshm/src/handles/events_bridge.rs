use std::collections::HashMap;
use std::sync::{
    Arc, LazyLock, RwLock,
    atomic::{AtomicU32, Ordering},
};

use gitcrest_core::{CoreEngine, EventEnvelope};
use nsh_core::prelude::JsObject;
use tokio::sync::broadcast;

/// Lightweight domain event pushed from Rust `EventBus` directly into fine-grained NSH Signals.
/// Carries only metadata (`repo_id`, `event_type`, `seq`) — bulk payloads stay in Rust handles.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoEventDto {
    pub seq: u32,
    pub repo_id: String,
    pub event_type: String,
    pub full_refresh: bool,
    pub changed_paths_count: u32,
    /// Small save batches only. Empty means the UI must reconcile the full selection.
    pub changed_paths: Vec<String>,
    pub occurred_at_ms: f64,
    pub payload_json: String,
}

pub struct EventBusBridge {
    sender: broadcast::Sender<RepoEventDto>,
    seq: AtomicU32,
    repo_revisions: RwLock<HashMap<String, u32>>,
}

impl Default for EventBusBridge {
    fn default() -> Self {
        let (sender, _) = broadcast::channel(512);
        Self {
            sender,
            seq: AtomicU32::new(1),
            repo_revisions: RwLock::new(HashMap::new()),
        }
    }
}

pub static EVENT_BRIDGE: LazyLock<EventBusBridge> = LazyLock::new(EventBusBridge::default);

impl EventBusBridge {
    pub fn subscribe(&self) -> broadcast::Receiver<RepoEventDto> {
        self.sender.subscribe()
    }

    pub fn make_resync_event(&self, repo_id: String, skipped: u64) -> RepoEventDto {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let occurred_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0);
        RepoEventDto {
            seq,
            repo_id,
            event_type: "events.resync".to_owned(),
            full_refresh: true,
            changed_paths_count: 0,
            changed_paths: Vec::new(),
            occurred_at_ms,
            payload_json: format!("{{\"fullRefresh\":true,\"lagged\":{skipped}}}"),
        }
    }

    pub fn publish_envelope(&self, envelope: &EventEnvelope) -> RepoEventDto {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let repo_id = envelope.repo_id.clone().unwrap_or_default();
        if !repo_id.is_empty() {
            let mut revisions = self
                .repo_revisions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *revisions.entry(repo_id.clone()).or_insert(0) += 1;
        }
        if matches!(
            envelope.event_type.as_str(),
            "status.changed" | "repository.updated" | "events.resync"
        ) {
            crate::sessions::SESSIONS.invalidate_repo_worktree_diffs(&repo_id);
        }
        let full_refresh = envelope
            .payload
            .get("full")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let paths = envelope
            .payload
            .get("paths")
            .and_then(|v| v.as_array())
            .map(Vec::as_slice)
            .unwrap_or_default();
        let changed_paths_count = paths.len() as u32;
        let changed_paths =
            if !full_refresh && envelope.event_type == "status.changed" && paths.len() <= 16 {
                paths
                    .iter()
                    .filter_map(|path| path.as_str().map(str::to_owned))
                    .collect()
            } else {
                Vec::new()
            };

        let payload_json = if envelope.event_type.starts_with("pipeline.") {
            serde_json::to_string(&envelope.payload).unwrap_or_default()
        } else {
            String::new()
        };

        let dto = RepoEventDto {
            seq,
            repo_id,
            event_type: envelope.event_type.clone(),
            full_refresh,
            changed_paths_count,
            changed_paths,
            occurred_at_ms: envelope.occurred_at_ms as f64,
            payload_json,
        };
        let _ = self.sender.send(dto.clone());
        dto
    }

    pub fn repo_revision(&self, repo_id: &str) -> u32 {
        self.repo_revisions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(repo_id)
            .copied()
            .unwrap_or(0)
    }
}

/// Spawn a single background task forwarding `CoreEngine::subscribe_events()` into `EVENT_BRIDGE`.
/// Per-repo subscribers filter by `repo_id` so background tabs incur zero unnecessary signal churn.
pub fn spawn_event_bus_bridge(engine: Arc<CoreEngine>, tokio_handle: &tokio::runtime::Handle) {
    let mut rx = engine.subscribe_events();
    tokio_handle.spawn(async move {
        loop {
            match rx.recv().await {
                Ok(envelope) => {
                    EVENT_BRIDGE.publish_envelope(&envelope);
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    // Emit a synthetic full-sync notice so active repos reconcile cleanly.
                    crate::sessions::SESSIONS.invalidate_all_worktree_diffs();
                    let seq = EVENT_BRIDGE.seq.fetch_add(1, Ordering::Relaxed);
                    let _ = EVENT_BRIDGE.sender.send(RepoEventDto {
                        seq,
                        repo_id: String::new(),
                        event_type: "events.resync".to_owned(),
                        full_refresh: true,
                        changed_paths_count: 0,
                        changed_paths: Vec::new(),
                        occurred_at_ms: 0.0,
                        payload_json: String::new(),
                    });
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}
