use std::collections::{HashMap, HashSet};
use std::time::Instant;

use gitcrest_core::{
    CommitPage, RefSnapshot,
    layout::{CommitGraphNodeInput, IncrementalCommitGraphLayout},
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

/// Build, replace, or append a real repository's `CommitGraphData` from an in-process `CommitPage` + `RefSnapshot`.
pub fn load_real_history_page(
    repo_id: &str,
    page: &CommitPage,
    refs: Option<&RefSnapshot>,
    append: bool,
) -> HistoryPageMetaDto {
    let started = Instant::now();
    let head_oid = refs.and_then(|r| r.head.as_deref());
    let mut ref_names_by_oid: HashMap<&str, Vec<String>> = HashMap::new();
    if let Some(snapshot) = refs {
        for r in &snapshot.refs {
            let label = if r.kind == "tag" && !r.name.starts_with("tag:") {
                format!("tag:{}", r.name)
            } else {
                r.name.clone()
            };
            ref_names_by_oid
                .entry(r.oid.as_str())
                .or_default()
                .push(label);
        }
    }

    let graph_id = format!("history:{repo_id}");
    let mut nodes: Vec<CommitRenderNode> = if append {
        SESSIONS
            .get_graph(&graph_id)
            .map(|existing| existing.nodes.clone())
            .unwrap_or_default()
    } else {
        Vec::with_capacity(page.commits.len())
    };
    let mut seen_oids: HashSet<String> = nodes.iter().map(|n| n.oid.clone()).collect();

    for commit in &page.commits {
        if !seen_oids.insert(commit.oid.clone()) {
            continue;
        }
        let short_oid = commit.oid.chars().take(7).collect::<String>();
        let is_head = head_oid.is_some_and(|h| h == commit.oid);
        let is_merge = commit.parents.len() > 1;
        let commit_refs = ref_names_by_oid
            .get(commit.oid.as_str())
            .cloned()
            .unwrap_or_default();

        nodes.push(CommitRenderNode {
            oid: commit.oid.clone(),
            short_oid,
            subject: commit.subject.clone(),
            author: commit.author_name.clone(),
            committed_at_ms: commit.committed_at_ms,
            refs: commit_refs,
            parents: commit.parents.clone(),
            is_head,
            is_merge,
        });
    }

    let mut layout = IncrementalCommitGraphLayout::new();
    let inputs: Vec<CommitGraphNodeInput> = nodes
        .iter()
        .map(|node| CommitGraphNodeInput {
            oid: node.oid.clone(),
            parents: node.parents.clone(),
        })
        .collect();

    layout.update(&inputs);
    let layout_ms = started.elapsed().as_secs_f64() * 1000.0;
    let total_loaded = nodes.len() as u32;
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
    let end = start.saturating_add(count).min(graph.nodes.len());
    let clock = HistoryClock::now();
    graph.nodes[start..end]
        .iter()
        .map(|node| CommitRowDto {
            oid: node.oid.clone(),
            short_oid: node.short_oid.clone(),
            subject: node.subject.clone(),
            author: node.author.clone(),
            time_ago: clock.label(node.committed_at_ms),
            is_head: node.is_head,
            is_merge: node.is_merge,
            refs_label: node.refs.join(", "),
        })
        .collect()
}

// Capture time and locale once per viewport, not when the graph is cached.
pub(crate) struct HistoryClock {
    now_ms: i64,
    zh: bool,
}

impl HistoryClock {
    pub(crate) fn now() -> Self {
        Self {
            now_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
            zh: crate::theme::is_zh_locale(),
        }
    }

    pub(crate) fn label(&self, committed_at_ms: i64) -> String {
        let secs = self.now_ms.saturating_sub(committed_at_ms) / 1000;
        let (amount, zh, en) = match secs {
            ..60 => return if self.zh { "刚刚" } else { "just now" }.to_owned(),
            ..3600 => (secs / 60, "分钟", "m"),
            ..86400 => (secs / 3600, "小时", "h"),
            ..2592000 => (secs / 86400, "天", "d"),
            ..31536000 => (secs / 2592000, "个月", "mo"),
            _ => (secs / 31536000, "年", "y"),
        };
        if self.zh {
            format!("{amount} {zh}前")
        } else {
            format!("{amount}{en} ago")
        }
    }
}

#[test]
fn history_labels_use_the_current_language_and_handle_clock_skew() {
    let clock = HistoryClock {
        now_ms: 0,
        zh: true,
    };
    assert_eq!(clock.label(5_000), "刚刚");
    assert_eq!(clock.label(-60_000), "1 分钟前");
    assert_eq!(clock.label(-86_400_000), "1 天前");
    let english = HistoryClock { zh: false, ..clock };
    assert_eq!(english.label(-59_999), "just now");
    assert_eq!(english.label(-3_600_000), "1h ago");
    assert_eq!(english.label(-31_536_000_000), "1y ago");
}
