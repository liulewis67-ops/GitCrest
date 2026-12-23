use std::collections::HashMap;
use std::time::Instant;

use gitcrest_core::{
    layout::{CommitGraphNodeInput, IncrementalCommitGraphLayout},
    CommitPage, RefSnapshot,
};
use nsh_core::prelude::JsObject;

use crate::sessions::{CommitGraphData, CommitRenderNode, SESSIONS};

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct HistoryPageMetaDto {
    pub graph_id: String,
    pub repo_id: String,
    pub total_loaded: u32,
    pub next_offset: i32,
    pub search_pending: bool,
    pub layout_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitRowDto {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub author: String,
    pub time_ago: String,
    pub is_head: bool,
    pub is_merge: bool,
    pub refs_label: String,
}

/// Build or replace a real repository's `CommitGraphData` from an in-process `CommitPage` + `RefSnapshot`.
pub fn load_real_history_page(
    repo_id: &str,
    page: &CommitPage,
    refs: Option<&RefSnapshot>,
) -> HistoryPageMetaDto {
    let started = Instant::now();
    let head_oid = refs.and_then(|r| r.head.as_deref());
    let mut ref_names_by_oid: HashMap<&str, Vec<String>> = HashMap::new();
    if let Some(snapshot) = refs {
        for r in &snapshot.refs {
            ref_names_by_oid
                .entry(r.oid.as_str())
                .or_default()
                .push(r.name.clone());
        }
    }

    let mut layout = IncrementalCommitGraphLayout::new();
    let mut nodes = Vec::with_capacity(page.commits.len());
    let mut inputs = Vec::with_capacity(page.commits.len());

    for commit in &page.commits {
        let short_oid = commit.oid.chars().take(7).collect::<String>();
        let is_head = head_oid.is_some_and(|h| h == commit.oid);
        let is_merge = commit.parents.len() > 1;
        let commit_refs = ref_names_by_oid
            .get(commit.oid.as_str())
            .cloned()
            .unwrap_or_default();

        inputs.push(CommitGraphNodeInput {
            oid: commit.oid.clone(),
            parents: commit.parents.clone(),
        });
        nodes.push(CommitRenderNode {
            oid: commit.oid.clone(),
            short_oid,
            subject: commit.subject.clone(),
            author: commit.author_name.clone(),
            time_ago: format_relative_ms(commit.committed_at_ms),
            refs: commit_refs,
            parents: commit.parents.clone(),
            is_head,
            is_merge,
        });
    }

    layout.update(&inputs);
    let layout_ms = started.elapsed().as_secs_f64() * 1000.0;
    let total_loaded = nodes.len() as u32;
    let graph_id = format!("history:{repo_id}");
    SESSIONS.put_graph(CommitGraphData {
        graph_id: graph_id.clone(),
        nodes,
        layout,
        layout_ms,
    });

    HistoryPageMetaDto {
        graph_id,
        repo_id: repo_id.to_owned(),
        total_loaded,
        next_offset: page.next_offset.map(|n| n as i32).unwrap_or(-1),
        search_pending: page.search_pending,
        layout_ms,
    }
}

/// Read a viewport slice of commit summaries for search preview or inspector navigation.
pub fn read_commit_slice(graph_id: &str, start: usize, count: usize) -> Vec<CommitRowDto> {
    let Some(graph) = SESSIONS.get_graph(graph_id) else {
        return Vec::new();
    };
    if start >= graph.nodes.len() || count == 0 {
        return Vec::new();
    }
    let end = (start + count).min(graph.nodes.len());
    graph.nodes[start..end]
        .iter()
        .map(|node| CommitRowDto {
            oid: node.oid.clone(),
            short_oid: node.short_oid.clone(),
            subject: node.subject.clone(),
            author: node.author.clone(),
            time_ago: node.time_ago.clone(),
            is_head: node.is_head,
            is_merge: node.is_merge,
            refs_label: node.refs.join(", "),
        })
        .collect()
}

fn format_relative_ms(committed_at_ms: i64) -> String {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let diff_secs = ((now_ms - committed_at_ms) / 1000).max(0);
    if diff_secs < 60 {
        "just now".to_owned()
    } else if diff_secs < 3_600 {
        format!("{}m ago", diff_secs / 60)
    } else if diff_secs < 86_400 {
        format!("{}h ago", diff_secs / 3_600)
    } else if diff_secs < 2_592_000 {
        format!("{}d ago", diff_secs / 86_400)
    } else {
        format!("{}mo ago", diff_secs / 2_592_000)
    }
}
