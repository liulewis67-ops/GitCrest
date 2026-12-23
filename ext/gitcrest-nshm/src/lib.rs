pub mod bridge;
pub mod handles;
pub mod host_commands;
pub mod sessions;
pub mod theme;
pub mod updater;
pub mod views;

use std::{
    rc::Rc,
    sync::atomic::{AtomicBool, Ordering},
};

use nsh_platform_gpui::AppView;

static OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Whether an NSH overlay (popover, context menu, command palette, modal dialog) is open above
/// hosted GPUI native components.
pub fn is_overlay_active() -> bool {
    OVERLAY_ACTIVE.load(Ordering::Acquire)
}

/// Update global overlay-active state from JS so native components yield pointer events cleanly.
pub fn set_overlay_active(active: bool) {
    OVERLAY_ACTIVE.store(active, Ordering::Release);
}

pub use bridge::{init_host_runtime, record_first_frame_ms, registry, scoped_core_handle};
pub use host_commands::{
    init_host_commands, ConflictWindowOpenRequest, DiffWindowOpenRequest, HostCommand,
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
