use gitcrest_core::{layout::ConflictBuffer, ConflictFile};
use nsh_core::prelude::JsObject;

use crate::sessions::{describe_eol, ConflictSessionData, SESSIONS};

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ConflictSessionMetaDto {
    pub session_id: String,
    pub repo_id: String,
    pub task_id: String,
    pub path: String,
    pub is_text: bool,
    pub remaining_blocks: u32,
    pub dirty: bool,
    pub eol_summary: String,
}

/// Mount a real 3-way `ConflictFile` into Rust `ConflictBuffer` session memory.
pub fn open_conflict_file_session(file: &ConflictFile) -> ConflictSessionMetaDto {
    let session_id = format!("conflict:{}:{}:{}", file.repo_id, file.task_id, file.path);
    let ours = file.ours_content.as_deref().unwrap_or("");
    let theirs = file.theirs_content.as_deref().unwrap_or("");
    let result = file.result_content.as_deref().unwrap_or("");
    let buffer = ConflictBuffer::new(ours, theirs, file.base_content.as_deref(), result);
    let remaining_blocks = buffer.blocks().len() as u32;
    let dirty = buffer.is_dirty();
    let eol_summary = describe_eol(&buffer.serialize_for_disk());

    SESSIONS.put_conflict(ConflictSessionData {
        session_id: session_id.clone(),
        path: file.path.clone(),
        buffer,
    });

    ConflictSessionMetaDto {
        session_id,
        repo_id: file.repo_id.clone(),
        task_id: file.task_id.clone(),
        path: file.path.clone(),
        is_text: file.is_text,
        remaining_blocks,
        dirty,
        eol_summary,
    }
}
