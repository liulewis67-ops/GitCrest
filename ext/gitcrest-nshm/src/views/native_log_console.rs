use gpui_kit::{
    AnyElement, App, FocusHandle, IntoElement, ParentElement, ScrollStrategy,
    SharedString, Styled, UniformListScrollHandle, Window, component::ActiveTheme, div, px, rgb,
    uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::Value;

use crate::sessions::SESSIONS;

pub const NAME: &str = "gitcrest.logConsole";

pub struct NativeLogConsole {
    _context: ComponentContext,
    console_id: String,
    last_revision: u64,
    follow_tail: bool,
    scroll_handle: UniformListScrollHandle,
    focus: Option<FocusHandle>,
}

impl NativeLogConsole {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            _context: context,
            console_id: String::new(),
            last_revision: 0,
            follow_tail: true,
            scroll_handle: UniformListScrollHandle::new(),
            focus: None,
        })
    }
}

impl NativeComponent for NativeLogConsole {
    fn takes_pointer(&self) -> bool {
        false
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "consoleId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.console_id {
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
                            let count = arc.read().unwrap().lines.len();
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
        let is_dark = cx.theme().mode.is_dark();
        let bg = if is_dark { rgb(0x171b21) } else { rgb(0xf1f3f5) };
        let header_bg = if is_dark { rgb(0x20262e) } else { rgb(0xf4f6f8) };
        let border = if is_dark { rgb(0x333b46) } else { rgb(0xdfe4e9) };
        let fg_muted = if is_dark { rgb(0x8693a2) } else { rgb(0x646f7d) };
        let fg_text = if is_dark { rgb(0xa4afbd) } else { rgb(0x505c6a) };
        let fg_err = if is_dark { rgb(0xd98787) } else { rgb(0xab4d4d) };
        let fg_warn = if is_dark { rgb(0xd4b477) } else { rgb(0x8a641f) };
        let fg_ok = if is_dark { rgb(0x8fcba0) } else { rgb(0x287b46) };
        let fg_cmd = if is_dark { rgb(0xe6eaf0) } else { rgb(0x1d2732) };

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
                .text_xs()
                .child("No execution log output yet.")
                .into_any_element(),
            );
        };

        let (title, line_count) = {
            let guard = console_arc.read().unwrap();
            (guard.title.clone(), guard.lines.len())
        };

        let console_for_list = console_arc.clone();
        let list = uniform_list(
            SharedString::from(format!("log-console-{}", self.console_id)),
            line_count,
            move |range, _window, _cx| {
                let guard = console_for_list.read().unwrap();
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
                            .h(px(20.0))
                            .w_full()
                            .flex()
                            .flex_row()
                            .items_center()
                            .px(px(10.0))
                            .gap(px(10.0))
                            .text_xs()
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
        .w_full()
        .track_scroll(&self.scroll_handle);

        Some(
            div()
                .flex()
                .flex_col()
                .size_full()
                .bg(bg)
                .border_1()
                .border_color(border)
                .rounded(px(6.0))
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
                    .text_xs()
                    .child(
                        div()
                            .text_color(fg_text)
                            .child(SharedString::from(if title.is_empty() {
                                "Execution Log".to_owned()
                            } else {
                                title
                            })),
                    )
                    .child(
                        div()
                            .text_color(fg_muted)
                            .child(SharedString::from(format!("{line_count} lines"))),
                    ),
            )
            .child(if line_count == 0 {
                div()
                    .flex()
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .text_xs()
                    .text_color(fg_muted)
                    .child("Waiting for output…")
                    .into_any_element()
            } else {
                list.into_any_element()
            })
            .into_any_element(),
        )
    }
}
