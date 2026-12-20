use std::{
    cell::RefCell,
    rc::Rc,
    sync::{Arc, LazyLock, OnceLock},
    time::Instant,
};

use gitcrest_core::{
    ChangeCategory, CoreEngine, DiffContext, DiffScope, ScopedCoreHandle, WindowCapability,
};
use nsh_core::prelude::*;
use tokio::sync::watch;

use crate::sessions::{
    apply_conflict_action, build_benchmark_diff, build_benchmark_graph,
    build_diff_session_from_document, build_sample_conflict, describe_eol, SESSIONS,
};

struct CoreHostRuntime {
    tokio_handle: tokio::runtime::Handle,
    main_handle: ScopedCoreHandle,
}

static HOST_RUNTIME: OnceLock<CoreHostRuntime> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DesktopState {
    pub revision: u32,
    pub repo_id: String,
    pub repo_path: String,
    pub branch: String,
    pub total_files: u32,
    pub total_branches: u32,
    pub open_ms: f64,
    pub active_diff_session: String,
    pub active_diff_path: String,
    pub active_diff_rows: u32,
    pub active_diff_build_ms: f64,
    pub active_graph_id: String,
    pub active_graph_commits: u32,
    pub active_graph_layout_ms: f64,
    pub active_conflict_session: String,
    pub active_conflict_blocks: u32,
    pub active_conflict_dirty: bool,
    pub active_conflict_eol: String,
    pub cold_start_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StatusRowDto {
    pub path: String,
    pub status_code: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

static STATE: LazyLock<watch::Sender<DesktopState>> = LazyLock::new(|| {
    watch::Sender::new(DesktopState {
        revision: 1,
        repo_id: String::new(),
        repo_path: String::new(),
        branch: String::new(),
        total_files: 0,
        total_branches: 0,
        open_ms: 0.0,
        active_diff_session: String::new(),
        active_diff_path: String::new(),
        active_diff_rows: 0,
        active_diff_build_ms: 0.0,
        active_graph_id: String::new(),
        active_graph_commits: 0,
        active_graph_layout_ms: 0.0,
        active_conflict_session: String::new(),
        active_conflict_blocks: 0,
        active_conflict_dirty: false,
        active_conflict_eol: String::new(),
        cold_start_ms: 0.0,
    })
});

/// Initialize the in-process `CoreEngine` binding before mounting any NSH `AppView`.
pub fn init_host_runtime(
    engine: Arc<CoreEngine>,
    tokio_handle: tokio::runtime::Handle,
    started_at: Instant,
) {
    let main_handle = engine.scoped(WindowCapability::MainReadWrite);
    let _ = HOST_RUNTIME.set(CoreHostRuntime {
        tokio_handle,
        main_handle,
    });

    // Seed lightweight initial Phase 1 sessions so cold startup stays instantaneous (<10ms);
    // users can trigger 10k/50k Diff and 100k Commit Graph stress tests on demand from the toolbar.
    let diff = build_benchmark_diff("bench-diff-500".to_owned(), 500, &SESSIONS.syntax);
    let diff_rows = diff.rows.len() as u32;
    let diff_path = diff.path.clone();
    let diff_ms = diff.build_ms;
    SESSIONS.put_diff(diff);

    let graph = build_benchmark_graph("bench-graph-2k".to_owned(), 2_000);
    let graph_commits = graph.nodes.len() as u32;
    let graph_ms = graph.layout_ms;
    SESSIONS.put_graph(graph);

    let conflict = build_sample_conflict("sample-conflict-1".to_owned());
    let conflict_blocks = conflict.buffer.blocks().len() as u32;
    let conflict_eol = describe_eol(&conflict.buffer.serialize_for_disk());
    SESSIONS.put_conflict(conflict);

    STATE.send_modify(|s| {
        s.revision += 1;
        s.active_diff_session = "bench-diff-500".to_owned();
        s.active_diff_path = diff_path;
        s.active_diff_rows = diff_rows;
        s.active_diff_build_ms = diff_ms;
        s.active_graph_id = "bench-graph-2k".to_owned();
        s.active_graph_commits = graph_commits;
        s.active_graph_layout_ms = graph_ms;
        s.active_conflict_session = "sample-conflict-1".to_owned();
        s.active_conflict_blocks = conflict_blocks;
        s.active_conflict_dirty = false;
        s.active_conflict_eol = conflict_eol;
        s.cold_start_ms = started_at.elapsed().as_secs_f64() * 1000.0;
    });
}

pub fn record_first_frame_ms(ms: f64) {
    STATE.send_modify(|s| {
        s.revision += 1;
        s.cold_start_ms = ms;
    });
}

pub fn notify_conflict_changed(session_id: &str) {
    if let Some(arc) = SESSIONS.get_conflict(session_id) {
        let guard = arc.read().unwrap();
        let blocks = guard.buffer.blocks().len() as u32;
        let dirty = guard.buffer.is_dirty();
        let eol = describe_eol(&guard.buffer.serialize_for_disk());
        STATE.send_modify(|s| {
            if s.active_conflict_session == session_id {
                s.revision += 1;
                s.active_conflict_blocks = blocks;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol;
            }
        });
    }
}

/// Native module exposed to NSH TSX via `nativeModule("gitcrest/core")`.
#[module]
pub struct GitCrest;

#[module]
impl GitCrest {
    /// Current lightweight desktop snapshot (metadata + session IDs only; bulk buffers stay in Rust).
    pub fn snapshot() -> DesktopState {
        STATE.borrow().clone()
    }

    /// Open a local Git repository directly via in-process `CoreEngine::open_and_first_snapshot`.
    pub async fn open_repo(path: String) -> Result<DesktopState, String> {
        let runtime = HOST_RUNTIME
            .get()
            .ok_or_else(|| "CoreEngine host runtime is not initialized".to_owned())?;
        let handle = runtime.main_handle.clone();
        let started = Instant::now();
        let first = runtime
            .tokio_handle
            .spawn(async move { handle.open_and_first_snapshot(&path).await })
            .await
            .map_err(|e| format!("Core worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let open_ms = started.elapsed().as_secs_f64() * 1000.0;

        let total_files = first.status.files.len() as u32;
        let total_branches = first.branches.branches.len() as u32;
        let first_file_path = first.status.files.first().map(|f| f.path.clone());
        SESSIONS.set_status_files(first.status.files);

        // If the repository has dirty files, eagerly open the first file's diff in Rust memory.
        if let Some(ref rel_path) = first_file_path {
            let diff_handle = runtime.main_handle.clone();
            let repo_id = first.repository.repo_id.clone();
            let rel_clone = rel_path.clone();
            if let Ok(Ok(doc)) = runtime
                .tokio_handle
                .spawn(async move {
                    diff_handle
                        .read_file_diff(&repo_id, &rel_clone, DiffScope::WorkingTree, DiffContext::Hunks)
                        .await
                })
                .await
            {
                let session_id = format!("diff:{}:{rel_path}", first.repository.repo_id);
                let session = build_diff_session_from_document(session_id.clone(), &doc, &SESSIONS.syntax);
                let rows = session.rows.len() as u32;
                let build_ms = session.build_ms;
                SESSIONS.put_diff(session);
                STATE.send_modify(|s| {
                    s.active_diff_session = session_id;
                    s.active_diff_path = rel_path.clone();
                    s.active_diff_rows = rows;
                    s.active_diff_build_ms = build_ms;
                });
            }
        }

        let branch = first
            .repository
            .branch
            .unwrap_or_else(|| "HEAD (detached)".to_owned());
        STATE.send_modify(|s| {
            s.revision += 1;
            s.repo_id = first.repository.repo_id.clone();
            s.repo_path = first.repository.path.clone();
            s.branch = branch;
            s.total_files = total_files;
            s.total_branches = total_branches;
            s.open_ms = open_ms;
        });
        Ok(STATE.borrow().clone())
    }

    /// Viewport-sliced status rows (returns only visible rows `[start, start + count)`).
    pub fn read_status_slice(start: u32, count: u32) -> Vec<StatusRowDto> {
        SESSIONS
            .read_status_slice(start as usize, count as usize)
            .into_iter()
            .map(|f| StatusRowDto {
                path: f.path,
                status_code: if f.worktree_status != "." {
                    f.worktree_status
                } else {
                    f.index_status
                },
                staged: f.categories.contains(&ChangeCategory::Staged),
                unstaged: f.categories.contains(&ChangeCategory::Unstaged),
                untracked: f.categories.contains(&ChangeCategory::Untracked),
            })
            .collect()
    }

    /// Open a real file diff in the currently open repository.
    pub async fn open_file_diff(path: String) -> Result<DesktopState, String> {
        let runtime = HOST_RUNTIME
            .get()
            .ok_or_else(|| "CoreEngine host runtime is not initialized".to_owned())?;
        let repo_id = STATE.borrow().repo_id.clone();
        if repo_id.is_empty() {
            return Err("No repository is currently open".to_owned());
        }
        let handle = runtime.main_handle.clone();
        let repo_id_clone = repo_id.clone();
        let path_clone = path.clone();
        let doc = runtime
            .tokio_handle
            .spawn(async move {
                handle
                    .read_file_diff(&repo_id_clone, &path_clone, DiffScope::WorkingTree, DiffContext::Hunks)
                    .await
            })
            .await
            .map_err(|e| format!("Diff worker failed: {e}"))?
            .map_err(|e| e.to_string())?;
        let session_id = format!("diff:{repo_id}:{path}");
        let session = build_diff_session_from_document(session_id.clone(), &doc, &SESSIONS.syntax);
        let rows = session.rows.len() as u32;
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_diff_session = session_id;
            s.active_diff_path = path;
            s.active_diff_rows = rows;
            s.active_diff_build_ms = build_ms;
        });
        Ok(STATE.borrow().clone())
    }

    /// Generate a fresh N-line Rust diff benchmark session (`10_000` or `50_000` lines).
    pub fn load_benchmark_diff(lines: u32) -> DesktopState {
        let count = (lines as usize).clamp(100, 100_000);
        let session_id = format!("bench-diff-{count}");
        let session = build_benchmark_diff(session_id.clone(), count, &SESSIONS.syntax);
        let rows = session.rows.len() as u32;
        let path = session.path.clone();
        let build_ms = session.build_ms;
        SESSIONS.put_diff(session);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_diff_session = session_id;
            s.active_diff_path = path;
            s.active_diff_rows = rows;
            s.active_diff_build_ms = build_ms;
        });
        STATE.borrow().clone()
    }

    /// Generate an N-commit synthetic DAG benchmark session (`100_000` commits).
    pub fn load_benchmark_graph(commits: u32) -> DesktopState {
        let count = (commits as usize).clamp(100, 200_000);
        let graph_id = format!("bench-graph-{count}");
        let graph = build_benchmark_graph(graph_id.clone(), count);
        let total = graph.nodes.len() as u32;
        let layout_ms = graph.layout_ms;
        SESSIONS.put_graph(graph);
        STATE.send_modify(|s| {
            s.revision += 1;
            s.active_graph_id = graph_id;
            s.active_graph_commits = total;
            s.active_graph_layout_ms = layout_ms;
        });
        STATE.borrow().clone()
    }

    /// Apply a conflict resolution action (`ours`, `theirs`, `both`, `smartMerge`, `undo`, `redo`).
    pub fn conflict_action(action: String, block_index: u32) -> DesktopState {
        let session_id = STATE.borrow().active_conflict_session.clone();
        if let Some((blocks, dirty, _undo, _redo, eol)) =
            apply_conflict_action(&session_id, &action, block_index as usize)
        {
            STATE.send_modify(|s| {
                s.revision += 1;
                s.active_conflict_blocks = blocks as u32;
                s.active_conflict_dirty = dirty;
                s.active_conflict_eol = eol;
            });
        }
        STATE.borrow().clone()
    }

    /// Subscribe to fine-grained desktop state revision updates.
    pub fn on(event: String, listener: Callback<DesktopState>, cx: CallCx<'_>) -> Result<Stop, String> {
        if event != "change" {
            return Err(format!("Unknown GitCrest event: `{event}`"));
        }
        let listener = Rc::new(RefCell::new(Some(listener)));
        let held = listener.clone();
        cx.start(async move {
            let mut rx = STATE.subscribe();
            let initial = rx.borrow_and_update().clone();
            if let Some(cb) = held.borrow().as_ref() {
                let _ = cb.call(initial);
            }
            while rx.changed().await.is_ok() {
                let next = rx.borrow_and_update().clone();
                if let Some(cb) = held.borrow().as_ref() {
                    let _ = cb.call(next);
                } else {
                    break;
                }
            }
        });
        Ok(Stop::new(move || {
            listener.borrow_mut().take();
        }))
    }
}

/// Build the NSH UI module registry (`gitcrest/core`) registered via `set_ui_sets`.
pub fn registry() -> Registry {
    let mut registry = Registry::ui_set("gitcrest/core");
    registry.module::<GitCrest>();
    registry
}
