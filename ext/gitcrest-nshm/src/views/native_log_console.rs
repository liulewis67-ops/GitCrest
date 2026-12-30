use super::wheel::ListScroll;
use gpui_kit::{
    AnyElement, App, FocusHandle, IntoElement, ParentElement, ScrollStrategy, SharedString, Styled,
    Window, div, px, rgb, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::Value;

use crate::{
    sessions::SESSIONS,
    theme::{current_code_font_family, current_palette, ui_text},
};

pub const NAME: &str = "gitcrest.logConsole";

pub struct NativeLogConsole {
    _context: ComponentContext,
    console_id: String,
    last_revision: u64,
    follow_tail: bool,
    scroll_handle: ListScroll,
    focus: Option<FocusHandle>,
}

impl NativeLogConsole {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            _context: context,
            console_id: String::new(),
            last_revision: 0,
            follow_tail: true,
            scroll_handle: ListScroll::default(),
            focus: None,
        })
    }
}

impl NativeComponent for NativeLogConsole {
    fn takes_pointer(&self) -> bool {
        !crate::is_overlay_active()
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "reduceMotion" => {
                let reduced = value.and_then(Value::as_bool).unwrap_or(false);
                self.scroll_handle.reduce_motion(reduced);
            }
            "consoleId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.console_id {
                    self.scroll_handle.cancel();
                    self.console_id = next;
                    self.last_revision = 0;
                }
            }
            "revision" => {
                let rev = value.and_then(Value::as_u64).unwrap_or(0);
                if rev != self.last_revision {
                    self.last_revision = rev;
                    if self.follow_tail {
                        if let Some(arc) = SESSIONS.get_log_console(&self.console_id) {
                            let count = arc.read().unwrap_or_else(|e| e.into_inner()).lines.len();
                            if count > 0 {
                                self.scroll_handle
                                    .scroll_to_item(count - 1, ScrollStrategy::Bottom);
                            }
                        }
                    }
                }
            }
            "followTail" => {
                self.follow_tail = value.and_then(Value::as_bool).unwrap_or(true);
            }
            _ => {}
        }
    }

    fn render(&mut self, _window: &mut Window, cx: &mut App) -> Option<AnyElement> {
        if self.focus.is_none() {
            self.focus = Some(cx.focus_handle());
        }
        let pal = current_palette();
        let bg = rgb(pal.canvas);
        let header_bg = rgb(pal.surface_soft);
        let border = rgb(pal.line);
        let fg_muted = rgb(pal.text_muted);
        let fg_text = rgb(pal.text_secondary);
        let fg_err = rgb(pal.danger);
        let fg_warn = rgb(pal.amber);
        let fg_ok = rgb(pal.green);
        let fg_cmd = rgb(pal.text);
        let code_size = pal.code_font_size.clamp(12.0, 20.0);
        let row_h = (code_size * 1.65).round().clamp(20.0, 32.0);
        let container_radius = (6.0 * pal.radius_scale).round().clamp(0.0, 12.0);
        let mono_font = SharedString::from(current_code_font_family());

        let Some(console_arc) = SESSIONS.get_log_console(&self.console_id) else {
            return Some(
                div()
                    .flex()
                    .flex_col()
                    .size_full()
                    .items_center()
                    .justify_center()
                    .bg(bg)
                    .text_color(fg_muted)
                    .text_size(px(12.0))
                    .child(ui_text(
                        "暂无执行日志输出。",
                        "No execution log output yet.",
                    ))
                    .into_any_element(),
            );
        };

        let (title, line_count) = {
            let guard = console_arc.read().unwrap_or_else(|e| e.into_inner());
            (guard.title.clone(), guard.lines.len())
        };

        let console_for_list = console_arc.clone();
        let list = uniform_list(
            SharedString::from(format!("log-console-{}", self.console_id)),
            line_count,
            move |range, _window, _cx| {
                let guard = console_for_list.read().unwrap_or_else(|e| e.into_inner());
                let mut items = Vec::with_capacity(range.len());
                for idx in range {
                    let line = guard.lines.get(idx).map(String::as_str).unwrap_or("");
                    let lower = line.to_ascii_lowercase();
                    let text_color = if lower.contains("error")
                        || lower.contains("fatal")
                        || lower.contains("failed")
                    {
                        fg_err
                    } else if lower.contains("warn") || lower.contains("conflict") {
                        fg_warn
                    } else if line.starts_with("$ ") || line.starts_with("> ") {
                        fg_cmd
                    } else if lower.contains("succeeded")
                        || lower.contains("completed")
                        || line.starts_with("✓")
                    {
                        fg_ok
                    } else {
                        fg_text
                    };

                    items.push(
                        div()
                            .h(px(row_h))
                            .w_full()
                            .flex()
                            .flex_row()
                            .items_center()
                            .px(px(10.0))
                            .gap(px(10.0))
                            .font_family(mono_font.clone())
                            .text_size(px(code_size))
                            .child(
                                div()
                                    .w(px(36.0))
                                    .flex_shrink_0()
                                    .text_color(fg_muted)
                                    .child(SharedString::from(format!("{:>4}", idx + 1))),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_color(text_color)
                                    .child(SharedString::from(line.to_owned())),
                            ),
                    );
                }
                items
            },
        )
        .flex_1()
        .w_full();
        let list = self.scroll_handle.track(list, crate::is_overlay_active());

        Some(
            div()
                .flex()
                .flex_col()
                .size_full()
                .bg(bg)
                .border_1()
                .border_color(border)
                .rounded(px(container_radius))
                .overflow_hidden()
                .child(
                    div()
                        .h(px(28.0))
                        .w_full()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .px(px(10.0))
                        .bg(header_bg)
                        .border_b_1()
                        .border_color(border)
                        .text_size(px(12.0))
                        .child(div().text_color(fg_text).child(SharedString::from(
                            if title.is_empty() {
                                ui_text("执行日志", "Execution Log").to_owned()
                            } else {
                                title
                            },
                        )))
                        .child(div().text_color(fg_muted).child(SharedString::from(format!(
                            "{line_count} {}",
                            ui_text("行", "lines")
                        )))),
                )
                .child(if line_count == 0 {
                    div()
                        .flex()
                        .flex_1()
                        .items_center()
                        .justify_center()
                        .text_size(px(12.0))
                        .text_color(fg_muted)
                        .child(ui_text("等待输出…", "Waiting for output…"))
                        .into_any_element()
                } else {
                    list.into_any_element()
                })
                .into_any_element(),
        )
    }
}
