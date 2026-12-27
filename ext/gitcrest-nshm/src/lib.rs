pub mod bridge;
pub mod handles;
pub mod host_commands;
pub mod preferences;
pub mod sessions;
pub mod theme;
pub mod updater;
pub mod views;

use std::{
    rc::Rc,
    sync::atomic::{AtomicBool, Ordering},
};

use nsh_platform_gpui::AppView;

static MAIN_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);
static DIFF_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);
static CONFLICT_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);

fn overlay_slot(role: &str) -> &'static AtomicBool {
    match role {
        "diff" => &DIFF_OVERLAY_ACTIVE,
        "conflict" => &CONFLICT_OVERLAY_ACTIVE,
        _ => &MAIN_OVERLAY_ACTIVE,
    }
}

/// Whether an NSH overlay (popover, context menu, command palette, modal dialog) is open above
/// hosted GPUI native components in the given window role (`"main"` | `"diff"` | `"conflict"`).
pub fn is_overlay_active_for(role: &str) -> bool {
    overlay_slot(role).load(Ordering::Acquire)
}

/// Update window-scoped overlay-active state from JS so overlays in one OS window never block
/// pointer/scroll events in another open OS window.
pub fn set_overlay_active_for(role: &str, active: bool) {
    overlay_slot(role).store(active, Ordering::Release);
}

/// Backward-compatible accessor for the main window overlay state.
pub fn is_overlay_active() -> bool {
    is_overlay_active_for("main")
}

/// Backward-compatible setter for the main window overlay state.
pub fn set_overlay_active(active: bool) {
    set_overlay_active_for("main", active);
}

pub use bridge::{init_host_runtime, record_first_frame_ms, registry, scoped_core_handle};
pub use host_commands::{
    ConflictWindowOpenRequest, DiffWindowOpenRequest, HostCommand, init_host_commands,
};

/// Register all GitCrest high-frequency 120Hz GPUI native views onto an NSH `AppView`.
pub fn register_native_components(view: &AppView) {
    view.register_component(
        views::native_diff_view::NAME,
        Rc::new(views::native_diff_view::NativeDiffView::make),
    );
    view.register_component(
        views::native_commit_graph::NAME,
        Rc::new(views::native_commit_graph::NativeCommitGraph::make),
    );
    view.register_component(
        views::native_conflict_view::NAME,
        Rc::new(views::native_conflict_view::NativeConflictView::make),
    );
    view.register_component(
        views::native_log_console::NAME,
        Rc::new(views::native_log_console::NativeLogConsole::make),
    );
}
