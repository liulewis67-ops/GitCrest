use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventEnvelope {
    pub event_id: String,
    pub protocol_version: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_id: Option<String>,
    #[serde(rename = "type")]
    pub event_type: String,
    pub occurred_at_ms: u128,
    pub payload: serde_json::Value,
}

impl EventEnvelope {
    pub(crate) fn new(
        repo_id: Option<String>,
        event_type: &str,
        payload: serde_json::Value,
    ) -> Self {
        Self {
            event_id: String::new(),
            protocol_version: 1,
            repo_id,
            event_type: event_type.to_owned(),
            occurred_at_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            payload,
        }
    }
}
