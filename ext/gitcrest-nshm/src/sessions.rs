use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, LazyLock, RwLock},
    time::Instant,
};

use gitcrest_core::{
    DiffDocument, DiffRowKind, StatusFile,
    layout::{
        BlockChoice, CommitGraphNodeInput, ConflictBuffer, IncrementalCommitGraphLayout,
        SmartMergeOutcome,
    },
};
use gitcrest_syntax::{
    BuiltinLanguageId, HighlightSpan, HighlightTokenKind, SyntaxRegistry, highlight_source,
};
use ropey::Rope;

/// One pre-processed row in a `<NativeDiffView />` session (stored 100% in Rust `Arc` memory).
#[derive(Clone, Debug)]
pub struct DiffRenderRow {
    pub index: usize,
    pub hunk_index: usize,
    pub hunk_row_index: Option<usize>,
    pub is_hunk_header: bool,
    pub is_change: bool,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub old_text: String,
    pub new_text: String,
    pub old_spans: Vec<(usize, usize, HighlightTokenKind)>,
    pub new_spans: Vec<(usize, usize, HighlightTokenKind)>,
    /// Inline character-level highlight byte ranges inside `old_text` / `new_text`.
    pub old_inline_diff: Vec<(usize, usize)>,
    pub new_inline_diff: Vec<(usize, usize)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnifiedDiffRowKind {
    HunkHeader,
    Context,
    Deletion,
    Addition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnifiedDiffRow {
    pub source_row_idx: usize,
    pub kind: UnifiedDiffRowKind,
}

#[derive(Clone, Debug)]
pub struct DiffSessionData {
    pub session_id: String,
    pub repo_id: String,
    pub path: String,
    pub language: Option<BuiltinLanguageId>,
    pub old_rope: Rope,
    pub new_rope: Rope,
    pub rows: Vec<DiffRenderRow>,
    pub unified_rows: Vec<UnifiedDiffRow>,
    pub added_count: usize,
    pub removed_count: usize,
    pub selected_rows: HashSet<usize>,
    pub build_ms: f64,
    pub repo_revision: u32,
    pub stale: bool,
    pub cached_outline: Option<Vec<crate::handles::diff_handle::StructureOutlineItemDto>>,
}

/// Project paired side-by-side diff rows into a canonical unified diff stream where
/// consecutive changed lines render as one contiguous deletion (`-`) block followed by
/// one contiguous addition (`+`) block.
pub fn build_unified_rows(rows: &[DiffRenderRow]) -> Vec<UnifiedDiffRow> {
    let mut out = Vec::with_capacity(rows.len());
    let mut i = 0;
    while i < rows.len() {
        let row = &rows[i];
        if row.is_hunk_header {
            out.push(UnifiedDiffRow {
                source_row_idx: i,
                kind: UnifiedDiffRowKind::HunkHeader,
            });
            i += 1;
            continue;
        }
        if !row.is_change {
            out.push(UnifiedDiffRow {
                source_row_idx: i,
                kind: UnifiedDiffRowKind::Context,
            });
            i += 1;
            continue;
        }
        let start = i;
        while i < rows.len() && !rows[i].is_hunk_header && rows[i].is_change {
            i += 1;
        }
        for (offset, changed) in rows[start..i].iter().enumerate() {
            if changed.old_line.is_some() {
                out.push(UnifiedDiffRow {
                    source_row_idx: start + offset,
                    kind: UnifiedDiffRowKind::Deletion,
                });
            }
        }
        for (offset, changed) in rows[start..i].iter().enumerate() {
            if changed.new_line.is_some() {
                out.push(UnifiedDiffRow {
                    source_row_idx: start + offset,
                    kind: UnifiedDiffRowKind::Addition,
                });
            }
        }
    }
    out
}

#[derive(Clone, Debug)]
pub struct CommitRenderNode {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub author: String,
    pub committed_at_ms: i64,
    pub refs: Vec<String>,
    pub parents: Vec<String>,
    pub is_head: bool,
    pub is_merge: bool,
}

#[derive(Clone, Debug)]
pub struct CommitGraphData {
    pub graph_id: String,
    pub nodes: Vec<CommitRenderNode>,
    pub layout: IncrementalCommitGraphLayout,
    pub layout_ms: f64,
}

impl CommitGraphData {
    /// Resolve loaded children in display order. A filtered-out parent can
    /// have a placeholder edge to the next row, so check the real OID too.
    pub fn child_oids(&self, row: usize) -> Vec<&str> {
        let oid = &self.nodes[row].oid;
        let mut children: Vec<_> = self
            .layout
            .query_visible_edges(row, row)
            .into_iter()
            .filter(|edge| edge.to == row && self.nodes[edge.from].parents.contains(oid))
            .map(|edge| edge.from)
            .collect();
        children.sort_unstable();
        children.dedup();
        children
            .into_iter()
            .map(|i| self.nodes[i].oid.as_str())
            .collect()
    }
}

#[derive(Clone, Debug)]
pub struct ConflictSessionData {
    pub session_id: String,
    pub repo_id: String,
    pub task_id: String,
    pub path: String,
    pub buffer: ConflictBuffer,
}

#[derive(Clone, Debug, Default)]
pub struct LogConsoleData {
    pub console_id: String,
    pub title: String,
    pub lines: Vec<String>,
    pub revision: u64,
}

pub const MAX_CACHED_DIFF_SESSIONS: usize = 48;
pub const MAX_CACHED_COMMIT_GRAPHS: usize = 24;
pub const MAX_CACHED_CONFLICT_SESSIONS: usize = 32;
pub const MAX_CACHED_LOG_CONSOLES: usize = 64;

pub struct SessionRegistry {
    pub syntax: SyntaxRegistry,
    pub status_files: RwLock<Vec<StatusFile>>,
    pub diff_sessions: RwLock<HashMap<String, Arc<RwLock<DiffSessionData>>>>,
    diff_lru: RwLock<VecDeque<String>>,
    pub commit_graphs: RwLock<HashMap<String, Arc<CommitGraphData>>>,
    graph_lru: RwLock<VecDeque<String>>,
    pub conflict_sessions: RwLock<HashMap<String, Arc<RwLock<ConflictSessionData>>>>,
    conflict_lru: RwLock<VecDeque<String>>,
    pub log_consoles: RwLock<HashMap<String, Arc<RwLock<LogConsoleData>>>>,
    log_lru: RwLock<VecDeque<String>>,
}

impl Default for SessionRegistry {
    fn default() -> Self {
        let syntax = crate::theme::current_data_dir()
            .map(|dir| dir.join("language-plugins"))
            .filter(|dir| dir.is_dir())
            .map(|dir| SyntaxRegistry::with_plugin_dir(&dir))
            .unwrap_or_default();
        Self {
            syntax,
            status_files: RwLock::new(Vec::new()),
            diff_sessions: RwLock::new(HashMap::new()),
            diff_lru: RwLock::new(VecDeque::new()),
            commit_graphs: RwLock::new(HashMap::new()),
            graph_lru: RwLock::new(VecDeque::new()),
            conflict_sessions: RwLock::new(HashMap::new()),
            conflict_lru: RwLock::new(VecDeque::new()),
            log_consoles: RwLock::new(HashMap::new()),
            log_lru: RwLock::new(VecDeque::new()),
        }
    }
}

pub static SESSIONS: LazyLock<SessionRegistry> = LazyLock::new(SessionRegistry::default);

impl SessionRegistry {
    pub fn set_status_files(&self, files: Vec<StatusFile>) {
        *self.status_files.write().unwrap_or_else(|e| e.into_inner()) = files;
    }

    pub fn read_status_slice(&self, start: usize, count: usize) -> Vec<StatusFile> {
        let guard = self.status_files.read().unwrap_or_else(|e| e.into_inner());
        if start >= guard.len() {
            return Vec::new();
        }
        let end = start.saturating_add(count).min(guard.len());
        guard[start..end].to_vec()
    }

    pub fn get_diff(&self, session_id: &str) -> Option<Arc<RwLock<DiffSessionData>>> {
        self.diff_sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .cloned()
    }

    pub fn touch_diff(&self, session_id: &str) {
        let mut lru = self.diff_lru.write().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = lru.iter().position(|id| id == session_id) {
            lru.remove(pos);
        }
        lru.push_back(session_id.to_owned());
    }

    pub fn put_diff(&self, session: DiffSessionData) -> Arc<RwLock<DiffSessionData>> {
        let id = session.session_id.clone();
        {
            let mut map = self
                .diff_sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            // Syntax highlighting for an earlier save can finish after a newer patch.
            if let Some(current) = map.get(&id)
                && current
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .repo_revision
                    > session.repo_revision
            {
                return Arc::clone(current);
            }
            let arc = Arc::new(RwLock::new(session));
            map.insert(id.clone(), Arc::clone(&arc));
            let mut lru = self.diff_lru.write().unwrap_or_else(|e| e.into_inner());
            if let Some(pos) = lru.iter().position(|existing| existing == &id) {
                lru.remove(pos);
            }
            lru.push_back(id);
            while lru.len() > MAX_CACHED_DIFF_SESSIONS {
                if let Some(evicted) = lru.pop_front() {
                    map.remove(&evicted);
                }
            }
            arc
        }
    }

    /// Mark cached working-tree / index diff sessions for `repo_id` stale when status or staging changes.
    /// Existing sessions stay readable in `diff_sessions` so active `<NativeDiffView />` panels never
    /// blank out before the refreshed diff replaces them; immutable commit-diff sessions stay fresh.
    pub fn invalidate_repo_worktree_diffs(&self, repo_id: &str) {
        if repo_id.is_empty() {
            self.invalidate_all_worktree_diffs();
            return;
        }
        let prefix = format!("diff:{repo_id}:");
        let range_worktree_prefix = format!("range-diff:{repo_id}:");
        let map = self.diff_sessions.read().unwrap_or_else(|e| e.into_inner());
        for (k, arc) in map.iter() {
            let is_worktree_session = k.starts_with(&prefix)
                || (k.starts_with(&range_worktree_prefix)
                    && (k.contains("::full:") || k.contains("::hunks:")));
            if is_worktree_session {
                arc.write().unwrap_or_else(|e| e.into_inner()).stale = true;
            }
        }
    }

    pub fn invalidate_all_worktree_diffs(&self) {
        let map = self.diff_sessions.read().unwrap_or_else(|e| e.into_inner());
        for (k, arc) in map.iter() {
            if k.starts_with("diff:") {
                arc.write().unwrap_or_else(|e| e.into_inner()).stale = true;
            }
        }
    }

    pub fn get_graph(&self, graph_id: &str) -> Option<Arc<CommitGraphData>> {
        self.commit_graphs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(graph_id)
            .cloned()
    }

    pub fn put_graph(&self, graph: CommitGraphData) -> Arc<CommitGraphData> {
        let id = graph.graph_id.clone();
        let arc = Arc::new(graph);
        {
            let mut map = self
                .commit_graphs
                .write()
                .unwrap_or_else(|e| e.into_inner());
            map.insert(id.clone(), Arc::clone(&arc));
            let mut lru = self.graph_lru.write().unwrap_or_else(|e| e.into_inner());
            if let Some(pos) = lru.iter().position(|existing| existing == &id) {
                lru.remove(pos);
            }
            lru.push_back(id);
            while lru.len() > MAX_CACHED_COMMIT_GRAPHS {
                if let Some(evicted) = lru.pop_front() {
                    map.remove(&evicted);
                }
            }
        }
        arc
    }

    pub fn get_conflict(&self, session_id: &str) -> Option<Arc<RwLock<ConflictSessionData>>> {
        self.conflict_sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .cloned()
    }

    pub fn put_conflict(&self, session: ConflictSessionData) -> Arc<RwLock<ConflictSessionData>> {
        let id = session.session_id.clone();
        let arc = Arc::new(RwLock::new(session));
        {
            let mut map = self
                .conflict_sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            map.insert(id.clone(), Arc::clone(&arc));
            let mut lru = self.conflict_lru.write().unwrap_or_else(|e| e.into_inner());
            if let Some(pos) = lru.iter().position(|existing| existing == &id) {
                lru.remove(pos);
            }
            lru.push_back(id);
            while lru.len() > MAX_CACHED_CONFLICT_SESSIONS {
                if let Some(evicted) = lru.pop_front() {
                    map.remove(&evicted);
                }
            }
        }
        arc
    }

    pub fn get_log_console(&self, console_id: &str) -> Option<Arc<RwLock<LogConsoleData>>> {
        self.log_consoles
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(console_id)
            .cloned()
    }

    pub fn put_log_console(&self, console_id: String, title: String, lines: Vec<String>) -> u64 {
        let mut map = self.log_consoles.write().unwrap_or_else(|e| e.into_inner());
        let mut lru = self.log_lru.write().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = lru.iter().position(|existing| existing == &console_id) {
            lru.remove(pos);
        }
        lru.push_back(console_id.clone());
        if let Some(existing) = map.get(&console_id) {
            let mut guard = existing.write().unwrap_or_else(|e| e.into_inner());
            guard.title = title;
            guard.lines = lines;
            guard.revision = guard.revision.wrapping_add(1).max(1);
            return guard.revision;
        }
        let revision = 1u64;
        let arc = Arc::new(RwLock::new(LogConsoleData {
            console_id: console_id.clone(),
            title,
            lines,
            revision,
        }));
        map.insert(console_id, arc);
        while lru.len() > MAX_CACHED_LOG_CONSOLES {
            if let Some(evicted) = lru.pop_front() {
                map.remove(&evicted);
            }
        }
        revision
    }

    /// Release cached diff, graph, and conflict sessions belonging to a removed repository.
    pub fn remove_repo_sessions(&self, repo_id: &str) {
        if repo_id.is_empty() {
            return;
        }
        {
            let mut map = self
                .diff_sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            map.retain(|_, arc| arc.read().unwrap_or_else(|e| e.into_inner()).repo_id != repo_id);
            let mut lru = self.diff_lru.write().unwrap_or_else(|e| e.into_inner());
            lru.retain(|k| map.contains_key(k));
        }
        {
            let mut map = self
                .commit_graphs
                .write()
                .unwrap_or_else(|e| e.into_inner());
            let marker = format!(":{repo_id}:");
            map.retain(|k, _| !k.contains(&marker) && !k.ends_with(&format!(":{repo_id}")));
            let mut lru = self.graph_lru.write().unwrap_or_else(|e| e.into_inner());
            lru.retain(|k| map.contains_key(k));
        }
        {
            let mut map = self
                .conflict_sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            map.retain(|_, arc| arc.read().unwrap_or_else(|e| e.into_inner()).repo_id != repo_id);
            let mut lru = self.conflict_lru.write().unwrap_or_else(|e| e.into_inner());
            lru.retain(|k| map.contains_key(k));
        }
    }
}

/// Build a `<NativeDiffView />` session directly from an in-process `gitcrest_core::DiffDocument`
/// with native Rust Tree-sitter highlighting and bounded inline character diffing.
pub fn build_diff_session_from_document(
    session_id: String,
    repo_id: String,
    doc: &DiffDocument,
    syntax: &SyntaxRegistry,
) -> DiffSessionData {
    let start = Instant::now();
    let language = syntax.detect_builtin(&doc.path);

    let mut old_buf = String::new();
    let mut new_buf = String::new();
    let mut rows = Vec::new();
    let mut added_count = 0usize;
    let mut removed_count = 0usize;

    // Collect full old/new snippets so Tree-sitter parses once per side in milliseconds.
    let mut old_offsets: Vec<(usize, usize)> = Vec::new();
    let mut new_offsets: Vec<(usize, usize)> = Vec::new();

    for (hunk_idx, hunk) in doc.hunks.iter().enumerate() {
        rows.push(DiffRenderRow {
            index: rows.len(),
            hunk_index: hunk_idx,
            hunk_row_index: None,
            is_hunk_header: true,
            is_change: false,
            old_line: None,
            new_line: None,
            old_text: format!(
                "@@ -{},{} +{},{} @@",
                hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines
            ),
            new_text: String::new(),
            old_spans: Vec::new(),
            new_spans: Vec::new(),
            old_inline_diff: Vec::new(),
            new_inline_diff: Vec::new(),
        });
        old_offsets.push((0, 0));
        new_offsets.push((0, 0));

        for (hunk_row_idx, row) in hunk.rows.iter().enumerate() {
            let is_change = row.kind == DiffRowKind::Change;
            let old_text = row.old_text.clone().unwrap_or_default();
            let new_text = row.new_text.clone().unwrap_or_default();
            if is_change && row.old_line.is_some() {
                removed_count += 1;
            }
            if is_change && row.new_line.is_some() {
                added_count += 1;
            }

            let o_start = old_buf.len();
            if row.old_line.is_some() {
                old_buf.push_str(&old_text);
                old_buf.push('\n');
            }
            let o_end = o_start + old_text.len();
            old_offsets.push((o_start, o_end));

            let n_start = new_buf.len();
            if row.new_line.is_some() {
                new_buf.push_str(&new_text);
                new_buf.push('\n');
            }
            let n_end = n_start + new_text.len();
            new_offsets.push((n_start, n_end));

            let (old_inline_diff, new_inline_diff) =
                if is_change && row.old_line.is_some() && row.new_line.is_some() {
                    inline_char_diff(&old_text, &new_text)
                } else {
                    (Vec::new(), Vec::new())
                };

            rows.push(DiffRenderRow {
                index: rows.len(),
                hunk_index: hunk_idx,
                hunk_row_index: Some(hunk_row_idx),
                is_hunk_header: false,
                is_change,
                old_line: row.old_line,
                new_line: row.new_line,
                old_text,
                new_text,
                old_spans: Vec::new(),
                new_spans: Vec::new(),
                old_inline_diff,
                new_inline_diff,
            });
        }
    }

    if let Some(lang) = language {
        let old_hl = highlight_source(syntax, lang, &old_buf, None);
        let new_hl = highlight_source(syntax, lang, &new_buf, None);
        assign_line_spans(&mut rows, &old_offsets, &old_hl, true);
        assign_line_spans(&mut rows, &new_offsets, &new_hl, false);
    }

    let unified_rows = build_unified_rows(&rows);

    DiffSessionData {
        session_id,
        repo_id,
        path: doc.path.clone(),
        language,
        old_rope: Rope::from_str(&old_buf),
        new_rope: Rope::from_str(&new_buf),
        rows,
        unified_rows,
        added_count,
        removed_count,
        selected_rows: HashSet::new(),
        build_ms: start.elapsed().as_secs_f64() * 1000.0,
        repo_revision: 0,
        stale: false,
        cached_outline: None,
    }
}

/// Build a 10k-line (or N-line) Rust syntax-highlighted diff session for Phase 1 120Hz frame-rate benchmarking.
pub fn build_benchmark_diff(
    session_id: String,
    line_count: usize,
    syntax: &SyntaxRegistry,
) -> DiffSessionData {
    let start = Instant::now();
    let mut old_buf = String::with_capacity(line_count * 48);
    let mut new_buf = String::with_capacity(line_count * 48);
    let mut rows = Vec::with_capacity(line_count + 1);
    let mut old_offsets = Vec::with_capacity(line_count + 1);
    let mut new_offsets = Vec::with_capacity(line_count + 1);
    let mut added_count = 0usize;
    let mut removed_count = 0usize;

    rows.push(DiffRenderRow {
        index: 0,
        hunk_index: 0,
        hunk_row_index: None,
        is_hunk_header: true,
        is_change: false,
        old_line: None,
        new_line: None,
        old_text: format!("@@ -1,{line_count} +1,{line_count} @@ pub mod gitcrest_bench"),
        new_text: String::new(),
        old_spans: Vec::new(),
        new_spans: Vec::new(),
        old_inline_diff: Vec::new(),
        new_inline_diff: Vec::new(),
    });
    old_offsets.push((0, 0));
    new_offsets.push((0, 0));

    for i in 1..=line_count {
        let is_change = i % 9 == 0 || i % 9 == 1;
        let old_text = if i % 20 == 1 {
            format!("pub fn process_chunk_{i}(input: &[u8]) -> usize {{")
        } else if i % 20 == 2 {
            "    let mut total: usize = 0;".to_owned()
        } else if i % 20 == 0 {
            "    total\n}".replace('\n', " }")
        } else if is_change {
            format!("    let latency_ms = legacy_http_roundtrip({i}); // old slow path")
        } else {
            format!("    total = total.saturating_add(input.len() + {i});")
        };
        let new_text = if i % 20 != 1 && i % 20 != 2 && i % 20 != 0 && is_change {
            format!("    let latency_ms = direct_in_process_slice({i}); // 120Hz zero-copy")
        } else {
            old_text.clone()
        };
        if is_change {
            added_count += 1;
            removed_count += 1;
        }
        let o_start = old_buf.len();
        old_buf.push_str(&old_text);
        old_buf.push('\n');
        old_offsets.push((o_start, o_start + old_text.len()));

        let n_start = new_buf.len();
        new_buf.push_str(&new_text);
        new_buf.push('\n');
        new_offsets.push((n_start, n_start + new_text.len()));

        let (old_inline, new_inline) = if is_change {
            inline_char_diff(&old_text, &new_text)
        } else {
            (Vec::new(), Vec::new())
        };

        rows.push(DiffRenderRow {
            index: rows.len(),
            hunk_index: 0,
            hunk_row_index: Some(i - 1),
            is_hunk_header: false,
            is_change,
            old_line: Some(i as u32),
            new_line: Some(i as u32),
            old_text,
            new_text,
            old_spans: Vec::new(),
            new_spans: Vec::new(),
            old_inline_diff: old_inline,
            new_inline_diff: new_inline,
        });
    }

    let old_hl = highlight_source(syntax, BuiltinLanguageId::Rust, &old_buf, None);
    let new_hl = highlight_source(syntax, BuiltinLanguageId::Rust, &new_buf, None);
    assign_line_spans(&mut rows, &old_offsets, &old_hl, true);
    assign_line_spans(&mut rows, &new_offsets, &new_hl, false);

    let unified_rows = build_unified_rows(&rows);

    DiffSessionData {
        session_id,
        repo_id: "__benchmark__".to_owned(),
        path: format!("crates/gitcrest-core/src/bench_{line_count}_lines.rs"),
        language: Some(BuiltinLanguageId::Rust),
        old_rope: Rope::from_str(&old_buf),
        new_rope: Rope::from_str(&new_buf),
        rows,
        unified_rows,
        added_count,
        removed_count,
        selected_rows: HashSet::new(),
        build_ms: start.elapsed().as_secs_f64() * 1000.0,
        repo_revision: 0,
        stale: false,
        cached_outline: None,
    }
}

/// Build a 100,000-commit (or N-commit) synthetic DAG and run the Rust `IncrementalCommitGraphLayout`
/// engine to verify 120Hz GPU Bezier scrolling in Phase 1.
pub fn build_benchmark_graph(graph_id: String, count: usize) -> CommitGraphData {
    let start = Instant::now();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let mut inputs = Vec::with_capacity(count);
    let mut nodes = Vec::with_capacity(count);

    for i in 0..count {
        let oid = format!("{i:040x}");
        let short_oid = format!("{i:07x}");
        let mut parents = Vec::new();
        if i + 1 < count {
            parents.push(format!("{:040x}", i + 1));
        }
        let is_merge = i % 13 == 0 && i + 7 < count;
        if is_merge {
            parents.push(format!("{:040x}", i + 7));
        }
        let mut refs = Vec::new();
        if i == 0 {
            refs.push("HEAD -> nsh".to_owned());
            refs.push("origin/nsh".to_owned());
        } else if i == 4 {
            refs.push("main".to_owned());
            refs.push("v0.1.13".to_owned());
        } else if i % 500 == 0 {
            refs.push(format!("v0.1.{}", i / 500));
        }
        let subject = if is_merge {
            format!("Merge branch 'feature/lane-{}' into nsh", i % 64)
        } else {
            format!("feat(core): zero-copy viewport slice optimization #{i}")
        };
        inputs.push(CommitGraphNodeInput {
            oid: oid.clone(),
            parents: parents.clone(),
        });
        nodes.push(CommitRenderNode {
            oid,
            short_oid,
            subject,
            author: if i % 3 == 0 {
                "Lewis".to_owned()
            } else {
                "GitCrest Bot".to_owned()
            },
            committed_at_ms: now - (i as i64 + 1) * 60_000,
            refs,
            parents,
            is_head: i == 0,
            is_merge,
        });
    }

    let mut layout = IncrementalCommitGraphLayout::new();
    layout.update(&inputs);
    let layout_ms = start.elapsed().as_secs_f64() * 1000.0;

    CommitGraphData {
        graph_id,
        nodes,
        layout,
        layout_ms,
    }
}

/// Build a sample 3-pane mixed `CRLF`/`LF` conflict session for Phase 1 interactive verification.
pub fn build_sample_conflict(session_id: String) -> ConflictSessionData {
    let base = concat!(
        "pub struct RendererConfig {\r\n",
        "    pub fps_cap: u32,\r\n",
        "    pub backend: &'static str,\r\n",
        "    pub syntax_engine: &'static str,\r\n",
        "}\n",
        "\n",
        "pub fn default_config() -> RendererConfig {\n",
        "    RendererConfig { fps_cap: 60, backend: \"electron\", syntax_engine: \"wasm\" }\n",
        "}\n",
    );
    let ours = concat!(
        "pub struct RendererConfig {\r\n",
        "    pub fps_cap: u32,\r\n",
        "    pub backend: &'static str,\r\n",
        "    pub syntax_engine: &'static str,\r\n",
        "}\n",
        "\n",
        "pub fn default_config() -> RendererConfig {\n",
        "    RendererConfig { fps_cap: 120, backend: \"nsh-gpui\", syntax_engine: \"wasm\" }\n",
        "}\n",
    );
    let theirs = concat!(
        "pub struct RendererConfig {\r\n",
        "    pub fps_cap: u32,\r\n",
        "    pub backend: &'static str,\r\n",
        "    pub syntax_engine: &'static str,\r\n",
        "}\n",
        "\n",
        "pub fn default_config() -> RendererConfig {\n",
        "    RendererConfig { fps_cap: 60, backend: \"electron\", syntax_engine: \"native-tree-sitter\" }\n",
        "}\n",
    );
    let merged_raw = concat!(
        "pub struct RendererConfig {\r\n",
        "    pub fps_cap: u32,\r\n",
        "    pub backend: &'static str,\r\n",
        "    pub syntax_engine: &'static str,\r\n",
        "}\n",
        "\n",
        "pub fn default_config() -> RendererConfig {\n",
        "<<<<<<< ours (nsh)\n",
        "    RendererConfig { fps_cap: 120, backend: \"nsh-gpui\", syntax_engine: \"wasm\" }\n",
        "||||||| base\n",
        "    RendererConfig { fps_cap: 60, backend: \"electron\", syntax_engine: \"wasm\" }\n",
        "=======\n",
        "    RendererConfig { fps_cap: 60, backend: \"electron\", syntax_engine: \"native-tree-sitter\" }\n",
        ">>>>>>> theirs (main)\n",
        "}\n",
    );
    ConflictSessionData {
        session_id,
        repo_id: "__sample__".to_owned(),
        task_id: "__sample__".to_owned(),
        path: "crates/gitcrest-desktop/src/renderer_config.rs".to_owned(),
        buffer: ConflictBuffer::new(ours, theirs, Some(base), merged_raw),
    }
}

pub fn apply_conflict_action(
    session_id: &str,
    action: &str,
    block_index: usize,
) -> Option<(usize, bool, bool, bool, String)> {
    let arc = SESSIONS.get_conflict(session_id)?;
    let mut guard = arc.write().unwrap_or_else(|e| e.into_inner());
    match action {
        "ours" => {
            guard.buffer.accept_block(block_index, BlockChoice::Ours);
        }
        "theirs" => {
            guard.buffer.accept_block(block_index, BlockChoice::Theirs);
        }
        "both" => {
            guard.buffer.accept_block(block_index, BlockChoice::Both);
        }
        "smartMerge" => {
            let _ = guard.buffer.smart_merge_block_at(block_index);
        }
        "undo" => {
            guard.buffer.undo();
        }
        "redo" => {
            guard.buffer.redo();
        }
        _ => {}
    }
    let blocks = guard.buffer.blocks().len();
    let dirty = guard.buffer.is_dirty();
    let can_undo = guard.buffer.can_undo();
    let can_redo = guard.buffer.can_redo();
    let eol = describe_eol(&guard.buffer.serialize_for_disk());
    Some((blocks, dirty, can_undo, can_redo, eol))
}

pub fn describe_eol(raw: &str) -> String {
    let has_crlf = raw.contains("\r\n");
    let has_lf_only = raw.replace("\r\n", "").contains('\n');
    match (has_crlf, has_lf_only) {
        (true, true) => "Mixed CRLF/LF (byte-exact)".to_owned(),
        (true, false) => "CRLF".to_owned(),
        (false, true) => "LF".to_owned(),
        (false, false) => "No EOL".to_owned(),
    }
}

/// Fast common-prefix/suffix inline character diff (bounded, O(line_len), zero LCS blowup).
fn inline_char_diff(old_line: &str, new_line: &str) -> (Vec<(usize, usize)>, Vec<(usize, usize)>) {
    if old_line == new_line {
        return (Vec::new(), Vec::new());
    }
    let old_chars: Vec<(usize, char)> = old_line.char_indices().collect();
    let new_chars: Vec<(usize, char)> = new_line.char_indices().collect();
    let mut prefix = 0usize;
    while prefix < old_chars.len()
        && prefix < new_chars.len()
        && old_chars[prefix].1 == new_chars[prefix].1
    {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < old_chars.len() - prefix
        && suffix < new_chars.len() - prefix
        && old_chars[old_chars.len() - 1 - suffix].1 == new_chars[new_chars.len() - 1 - suffix].1
    {
        suffix += 1;
    }
    let old_start = old_chars
        .get(prefix)
        .map_or(old_line.len(), |&(idx, _)| idx);
    let old_end = if suffix == 0 {
        old_line.len()
    } else {
        old_chars[old_chars.len() - suffix].0
    };
    let new_start = new_chars
        .get(prefix)
        .map_or(new_line.len(), |&(idx, _)| idx);
    let new_end = if suffix == 0 {
        new_line.len()
    } else {
        new_chars[new_chars.len() - suffix].0
    };
    let old_ranges = if old_start < old_end {
        vec![(old_start, old_end)]
    } else {
        Vec::new()
    };
    let new_ranges = if new_start < new_end {
        vec![(new_start, new_end)]
    } else {
        Vec::new()
    };
    (old_ranges, new_ranges)
}

fn assign_line_spans(
    rows: &mut [DiffRenderRow],
    offsets: &[(usize, usize)],
    spans: &[HighlightSpan],
    is_old: bool,
) {
    let mut span_idx = 0usize;
    for (row_idx, &(line_start, line_end)) in offsets.iter().enumerate() {
        if line_start >= line_end {
            continue;
        }
        while span_idx < spans.len() && spans[span_idx].end_byte <= line_start {
            span_idx += 1;
        }
        let mut cursor = span_idx;
        let target = if is_old {
            &mut rows[row_idx].old_spans
        } else {
            &mut rows[row_idx].new_spans
        };
        while cursor < spans.len() && spans[cursor].start_byte < line_end {
            let s = spans[cursor].start_byte.max(line_start) - line_start;
            let e = spans[cursor].end_byte.min(line_end) - line_start;
            if s < e {
                target.push((s, e, spans[cursor].kind));
            }
            if spans[cursor].end_byte <= line_end {
                cursor += 1;
            } else {
                break;
            }
        }
    }
}

#[allow(dead_code)]
pub fn smart_merge_summary(outcome: &SmartMergeOutcome) -> &'static str {
    match outcome {
        SmartMergeOutcome::Merged(_) => "merged",
        SmartMergeOutcome::Overlapping => "overlapping",
        SmartMergeOutcome::Unknown => "unknown",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_10k_line_rust_diff_with_native_tree_sitter_and_inline_highlights() {
        let syntax = SyntaxRegistry::new();
        let diff = build_benchmark_diff("test-10k".to_owned(), 10_000, &syntax);
        assert_eq!(diff.rows.len(), 10_001);
        assert!(diff.added_count > 1_000);
        assert!(diff.rows[1].old_spans.len() > 2);
        assert!(diff.rows[9].old_inline_diff.len() == 1);
        assert!(diff.rows[9].new_inline_diff.len() == 1);
        let max_ms = if cfg!(debug_assertions) {
            3000.0
        } else {
            1000.0
        };
        assert!(
            diff.build_ms < max_ms,
            "10k-line syntax diff build should stay fast (< {max_ms:.0}ms), got {:.2}ms",
            diff.build_ms
        );
        println!(
            "[Phase 1 Bench] 10k-line Rust Rope Diff + Tree-sitter highlight build: {:.2}ms",
            diff.build_ms
        );
    }

    #[test]
    fn indexed_children_match_loaded_parent_links_in_display_order() {
        let mut graph = build_benchmark_graph("filtered".to_owned(), 200);
        // A missing parent gets a placeholder edge to row 1 in the layout.
        graph.nodes[0].parents[0] = "not-in-page".to_owned();
        for row in 0..graph.nodes.len() {
            let expected: Vec<_> = graph
                .nodes
                .iter()
                .filter(|node| node.parents.contains(&graph.nodes[row].oid))
                .map(|node| node.oid.as_str())
                .collect();
            assert_eq!(graph.child_oids(row), expected);
        }
    }

    #[test]
    fn builds_100k_commit_dag_layout_in_rust() {
        let graph = build_benchmark_graph("test-100k".to_owned(), 100_000);
        assert_eq!(graph.nodes.len(), 100_000);
        assert_eq!(graph.layout.commit_count, 100_000);
        let visible = graph.layout.query_visible_edges(50_000, 50_040);
        assert!(!visible.is_empty());
        println!(
            "[Phase 1 Bench] 100k-commit DAG incremental layout: {:.2}ms (max_lane={})",
            graph.layout_ms, graph.layout.max_lane
        );
    }

    #[test]
    fn sample_conflict_smart_merge_and_undo_preserve_mixed_crlf_lf() {
        let sample = build_sample_conflict("c-test".to_owned());
        SESSIONS.put_conflict(sample);
        let (blocks, dirty, can_undo, _, eol) =
            apply_conflict_action("c-test", "smartMerge", 1).unwrap();
        assert_eq!(blocks, 0);
        assert!(dirty);
        assert!(can_undo);
        assert!(eol.contains("Mixed CRLF/LF"));

        // Verify the merged line combined BOTH ours (`120`, `"nsh-gpui"`) AND theirs (`"native-tree-sitter"`).
        let arc = SESSIONS.get_conflict("c-test").unwrap();
        let disk = arc.read().unwrap().buffer.serialize_for_disk();
        assert!(disk.contains("fps_cap: 120"));
        assert!(disk.contains("\"nsh-gpui\""));
        assert!(disk.contains("\"native-tree-sitter\""));
        assert!(disk.contains("pub struct RendererConfig {\r\n"));

        // Undo brings back the original conflict block cleanly.
        let (blocks_after_undo, dirty_after_undo, _, can_redo, _) =
            apply_conflict_action("c-test", "undo", 1).unwrap();
        assert_eq!(blocks_after_undo, 1);
        assert!(!dirty_after_undo);
        assert!(can_redo);
    }

    #[test]
    fn unified_rows_group_contiguous_deletions_before_additions() {
        let make = |index: usize,
                    is_hunk: bool,
                    is_change: bool,
                    old_line: Option<u32>,
                    new_line: Option<u32>| DiffRenderRow {
            index,
            hunk_index: 0,
            hunk_row_index: if is_hunk { None } else { Some(index) },
            is_hunk_header: is_hunk,
            is_change,
            old_line,
            new_line,
            old_text: String::new(),
            new_text: String::new(),
            old_spans: Vec::new(),
            new_spans: Vec::new(),
            old_inline_diff: Vec::new(),
            new_inline_diff: Vec::new(),
        };
        let rows = vec![
            make(0, true, false, None, None),
            make(1, false, false, Some(1), Some(1)),
            make(2, false, true, Some(2), Some(2)),
            make(3, false, true, Some(3), Some(3)),
            make(4, false, false, Some(4), Some(4)),
        ];
        let unified = build_unified_rows(&rows);
        assert_eq!(
            unified,
            vec![
                UnifiedDiffRow {
                    source_row_idx: 0,
                    kind: UnifiedDiffRowKind::HunkHeader
                },
                UnifiedDiffRow {
                    source_row_idx: 1,
                    kind: UnifiedDiffRowKind::Context
                },
                UnifiedDiffRow {
                    source_row_idx: 2,
                    kind: UnifiedDiffRowKind::Deletion
                },
                UnifiedDiffRow {
                    source_row_idx: 3,
                    kind: UnifiedDiffRowKind::Deletion
                },
                UnifiedDiffRow {
                    source_row_idx: 2,
                    kind: UnifiedDiffRowKind::Addition
                },
                UnifiedDiffRow {
                    source_row_idx: 3,
                    kind: UnifiedDiffRowKind::Addition
                },
                UnifiedDiffRow {
                    source_row_idx: 4,
                    kind: UnifiedDiffRowKind::Context
                },
            ]
        );
    }

    #[test]
    fn diff_lru_cache_bounds_eviction_and_invalidates_only_worktree_sessions() {
        let reg = SessionRegistry::default();
        let make_session = |id: &str, repo_id: &str| {
            let mut s = build_benchmark_diff(id.to_owned(), 20, &reg.syntax);
            s.repo_id = repo_id.to_owned();
            s.repo_revision = 7;
            s
        };

        let id = "diff:repo-a:workingTree:hunks:racing.rs";
        reg.put_diff(make_session(id, "repo-a"));
        let mut older = make_session(id, "repo-a");
        older.repo_revision = 6;
        assert_eq!(reg.put_diff(older).read().unwrap().repo_revision, 7);
        assert_eq!(reg.get_diff(id).unwrap().read().unwrap().repo_revision, 7);

        // Fill beyond MAX_CACHED_DIFF_SESSIONS and confirm oldest entries are evicted.
        for i in 0..(MAX_CACHED_DIFF_SESSIONS + 5) {
            reg.put_diff(make_session(
                &format!("diff:repo-a:workingTree:hunks:f{i}.rs"),
                "repo-a",
            ));
        }
        assert!(
            reg.get_diff("diff:repo-a:workingTree:hunks:f0.rs")
                .is_none()
        );
        assert!(
            reg.get_diff(&format!(
                "diff:repo-a:workingTree:hunks:f{}.rs",
                MAX_CACHED_DIFF_SESSIONS + 4
            ))
            .is_some()
        );

        // Insert immutable commit diff + another repo's worktree diff.
        reg.put_diff(make_session(
            "commit-diff:repo-a:abc123:hunks:main.rs",
            "repo-a",
        ));
        reg.put_diff(make_session(
            "diff:repo-b:workingTree:hunks:other.rs",
            "repo-b",
        ));

        // Invalidating repo-a worktree diffs marks repo-a workingTree/index entries stale
        // while keeping them readable (so active views do not blank out) and leaving immutable
        // commit diffs and repo-b entries fresh.
        reg.invalidate_repo_worktree_diffs("repo-a");
        let worktree_session = reg
            .get_diff(&format!(
                "diff:repo-a:workingTree:hunks:f{}.rs",
                MAX_CACHED_DIFF_SESSIONS + 4
            ))
            .expect("stale worktree session should remain readable until replaced");
        assert!(worktree_session.read().unwrap().stale);
        let commit_session = reg
            .get_diff("commit-diff:repo-a:abc123:hunks:main.rs")
            .expect("immutable commit diff should remain cached");
        assert!(!commit_session.read().unwrap().stale);
        let other_repo_session = reg
            .get_diff("diff:repo-b:workingTree:hunks:other.rs")
            .expect("other repo diff should remain cached");
        assert!(!other_repo_session.read().unwrap().stale);
    }
}
