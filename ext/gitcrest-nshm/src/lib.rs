pub mod bridge;
pub mod handles;
pub mod host_commands;
pub mod sessions;
pub mod updater;
pub mod views;

use std::rc::Rc;

use nsh_platform_gpui::AppView;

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
