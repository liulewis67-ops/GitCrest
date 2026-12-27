use gitcrest_syntax::{
    CodeReviewResult, DiffDocumentInput, DiffHunkInput, DiffRowInput, StructureChangeStatus,
    analyze_file_diff,
};
use nsh_core::prelude::JsObject;

use crate::sessions::SESSIONS;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StructureOutlineItemDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub depth: u32,
    pub anchor_line: u32,
    pub detail: String,
    pub atom_count: u32,
}

/// Extract AST structural diff outline directly in Rust via `gitcrest-syntax` (zero JS parsing),
/// caching the computed result on the session so repeated file switches are instant.
pub fn read_diff_structure_outline(session_id: &str) -> Vec<StructureOutlineItemDto> {
    let Some(arc) = SESSIONS.get_diff(session_id) else {
        return Vec::new();
    };
    let (language, doc) = {
        let guard = arc.read().unwrap_or_else(|e| e.into_inner());
        if let Some(ref cached) = guard.cached_outline {
            return cached.clone();
        }
        let Some(language) = guard.language else {
            return Vec::new();
        };

        let mut hunks: Vec<DiffHunkInput> = Vec::new();
        let mut current_rows: Vec<DiffRowInput> = Vec::new();
        for row in &guard.rows {
            if row.is_hunk_header {
                if !current_rows.is_empty() {
                    hunks.push(DiffHunkInput {
                        rows: std::mem::take(&mut current_rows),
                    });
                }
                continue;
            }
            current_rows.push(DiffRowInput {
                is_change: row.is_change,
                old_line: row.old_line,
                new_line: row.new_line,
                old_text: row.old_line.map(|_| row.old_text.clone()),
                new_text: row.new_line.map(|_| row.new_text.clone()),
            });
        }
        if !current_rows.is_empty() {
            hunks.push(DiffHunkInput { rows: current_rows });
        }

        (
            language,
            DiffDocumentInput {
                revision: session_id.to_owned(),
                hunks,
            },
        )
    };

    let items: Vec<StructureOutlineItemDto> =
        match analyze_file_diff(&SESSIONS.syntax, language, &doc, None) {
            CodeReviewResult::Ready(analysis) => analysis
                .structures
                .into_iter()
                .map(|s| StructureOutlineItemDto {
                    id: s.id,
                    name: s.name,
                    kind: format!("{:?}", s.kind).to_ascii_lowercase(),
                    status: match s.status {
                        StructureChangeStatus::Added => "added".to_owned(),
                        StructureChangeStatus::Removed => "removed".to_owned(),
                        StructureChangeStatus::Modified => "modified".to_owned(),
                    },
                    depth: s.depth as u32,
                    anchor_line: s.anchor.line,
                    detail: s.detail.unwrap_or_default(),
                    atom_count: s.atoms.len() as u32,
                })
                .collect(),
            _ => Vec::new(),
        };

    if let Ok(mut guard) = arc.write() {
        guard.cached_outline = Some(items.clone());
    }
    items
}
