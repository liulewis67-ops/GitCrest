use std::{ops::Range, sync::Arc};

use gitcrest_syntax::HighlightTokenKind;
use gpui_kit::{
    AnyElement, App, FocusHandle, HighlightStyle, InteractiveElement, IntoElement, MouseButton,
    ParentElement, ScrollStrategy, SharedString, Styled, StyledText, UniformListScrollHandle,
    Window, component::ActiveTheme, div, px, rgb, rgba, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::sessions::{DiffRenderRow, SESSIONS};

pub const NAME: &str = "gitcrest.diffView";

pub struct NativeDiffView {
    context: ComponentContext,
    session_id: String,
    split_layout: bool,
    interactive_staging: bool,
    scroll_to_line: u32,
    scroll_handle: UniformListScrollHandle,
    focus: Option<FocusHandle>,
}

impl NativeDiffView {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            session_id: String::new(),
            split_layout: true,
            interactive_staging: true,
            scroll_to_line: 0,
            scroll_handle: UniformListScrollHandle::new(),
            focus: None,
        })
    }
}

impl NativeComponent for NativeDiffView {
    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "sessionId" => {
                self.session_id = value.and_then(Value::as_str).unwrap_or("").to_owned();
            }
            "layout" => {
                self.split_layout = value.and_then(Value::as_str).unwrap_or("split") != "unified";
            }
            "interactiveStaging" => {
                self.interactive_staging = value.and_then(Value::as_bool).unwrap_or(true);
            }
            "scrollToLine" => {
                let next_line = value.and_then(Value::as_u64).unwrap_or(0) as u32;
                if next_line > 0 && next_line != self.scroll_to_line {
                    self.scroll_to_line = next_line;
                    if let Some(session_arc) = SESSIONS.get_diff(&self.session_id) {
                        let guard = session_arc.read().unwrap();
                        if let Some(target_idx) = guard.rows.iter().position(|r| {
                            r.new_line == Some(next_line) || r.old_line == Some(next_line)
                        }) {
                            self.scroll_handle
                                .scroll_to_item(target_idx, ScrollStrategy::Center);
                        }
                    }
                } else if next_line == 0 {
                    self.scroll_to_line = 0;
                }
            }
            _ => {}
        }
    }

    fn render(&mut self, _: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let is_dark = cx.theme().is_dark();
        let bg = if is_dark { rgb(0x111318) } else { rgb(0xfbfbfc) };
        let header_bg = if is_dark { rgb(0x1a1f2b) } else { rgb(0xeef2f7) };
        let border_col = if is_dark { rgb(0x262b36) } else { rgb(0xe2e8f0) };
        let muted = if is_dark { rgb(0x7c8599) } else { rgb(0x64748b) };
        let fg = if is_dark { rgb(0xe6ebf5) } else { rgb(0x0f172a) };

        let Some(session_arc) = SESSIONS.get_diff(&self.session_id) else {
            return Some(
                div()
                    .id("native-diff-empty")
                    .size_full()
                    .bg(bg)
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child("Select a file or load a 10k-line benchmark diff")
                    .into_any_element(),
            );
        };

        let row_count = session_arc.read().unwrap().rows.len();
        let split_layout = self.split_layout;
        let interactive = self.interactive_staging;
        let context = self.context.clone();
        let session_for_list = Arc::clone(&session_arc);

        let list = uniform_list("gitcrest-native-diff-list", row_count, move |range, _, _| {
            let guard = session_for_list.read().unwrap();
            range
                .map(|row_idx| {
                    let row = &guard.rows[row_idx];
                    let is_selected = guard.selected_rows.contains(&row_idx);
                    if row.is_hunk_header {
                        return div()
                            .id(("diff-hdr", row_idx))
                            .h(px(24.0))
                            .w_full()
                            .px(px(12.0))
                            .bg(header_bg)
                            .border_y_1()
                            .border_color(border_col)
                            .flex()
                            .items_center()
                            .text_xs()
                            .text_color(muted)
                            .child(SharedString::from(row.old_text.clone()))
                            .into_any_element();
                    }

                    let session_click = Arc::clone(&session_for_list);
                    let ctx_click = context.clone();
                    let row_el = if split_layout {
                        render_split_row(row, is_dark, is_selected, fg, muted, border_col)
                    } else {
                        render_unified_row(row, is_dark, is_selected, fg, muted)
                    };

                    if interactive && row.is_change {
                        row_el
                            .cursor_pointer()
                            .on_mouse_down(MouseButton::Left, move |_, _, _| {
                                let mut w = session_click.write().unwrap();
                                let now_selected = if w.selected_rows.contains(&row_idx) {
                                    w.selected_rows.remove(&row_idx);
                                    false
                                } else {
                                    w.selected_rows.insert(row_idx);
                                    true
                                };
                                let count = w.selected_rows.len();
                                ctx_click.emit(
                                    "selectLine",
                                    json!({
                                        "rowIndex": row_idx,
                                        "selected": now_selected,
                                        "selectedCount": count,
                                    }),
                                );
                            })
                            .into_any_element()
                    } else {
                        row_el.into_any_element()
                    }
                })
                .collect()
        })
        .size_full()
        .track_scroll(&self.scroll_handle);

        Some(
            div()
                .id("native-diff-root")
                .track_focus(&focus)
                .size_full()
                .bg(bg)
                .font_family("Consolas")
                .text_size(px(12.5))
                .child(list)
                .into_any_element(),
        )
    }
}

fn render_split_row(
    row: &DiffRenderRow,
    is_dark: bool,
    is_selected: bool,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
    border_col: gpui_kit::Rgba,
) -> gpui_kit::Stateful<gpui_kit::Div> {
    let del_bg = if is_dark { rgba(0xef444424) } else { rgba(0xfee2e2cc) };
    let add_bg = if is_dark { rgba(0x22c55e24) } else { rgba(0xdcfce7cc) };
    let sel_ring = if is_dark { rgba(0x3b82f644) } else { rgba(0x3b82f628) };

    let left_bg = if is_selected {
        sel_ring
    } else if row.is_change && row.old_line.is_some() {
        del_bg
    } else {
        rgba(0x00000000)
    };
    let right_bg = if is_selected {
        sel_ring
    } else if row.is_change && row.new_line.is_some() {
        add_bg
    } else {
        rgba(0x00000000)
    };

    let old_no = row
        .old_line
        .map(|n| format!("{n:>5}"))
        .unwrap_or_else(|| "     ".to_owned());
    let new_no = row
        .new_line
        .map(|n| format!("{n:>5}"))
        .unwrap_or_else(|| "     ".to_owned());

    let old_styled = build_styled_code(
        &row.old_text,
        &row.old_spans,
        &row.old_inline_diff,
        is_dark,
        true,
    );
    let new_styled = build_styled_code(
        &row.new_text,
        &row.new_spans,
        &row.new_inline_diff,
        is_dark,
        false,
    );

    div()
        .id(("diff-split", row.index))
        .h(px(22.0))
        .w_full()
        .flex()
        .flex_row()
        .overflow_hidden()
        .child(
            div()
                .w_1_2()
                .h_full()
                .bg(left_bg)
                .border_r_1()
                .border_color(border_col)
                .flex()
                .flex_row()
                .items_center()
                .overflow_hidden()
                .child(
                    div()
                        .w(px(46.0))
                        .px(px(6.0))
                        .text_color(muted)
                        .child(SharedString::from(old_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(old_styled),
                ),
        )
        .child(
            div()
                .w_1_2()
                .h_full()
                .bg(right_bg)
                .flex()
                .flex_row()
                .items_center()
                .overflow_hidden()
                .child(
                    div()
                        .w(px(46.0))
                        .px(px(6.0))
                        .text_color(muted)
                        .child(SharedString::from(new_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(new_styled),
                ),
        )
}

fn render_unified_row(
    row: &DiffRenderRow,
    is_dark: bool,
    is_selected: bool,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
) -> gpui_kit::Stateful<gpui_kit::Div> {
    let row_bg = if is_selected {
        rgba(0x3b82f636)
    } else if row.is_change {
        if is_dark {
            rgba(0x22c55e22)
        } else {
            rgba(0xdcfce7cc)
        }
    } else {
        rgba(0x00000000)
    };
    let text = if !row.new_text.is_empty() {
        &row.new_text
    } else {
        &row.old_text
    };
    let spans = if !row.new_text.is_empty() {
        &row.new_spans
    } else {
        &row.old_spans
    };
    let inline = if !row.new_text.is_empty() {
        &row.new_inline_diff
    } else {
        &row.old_inline_diff
    };
    let styled = build_styled_code(text, spans, inline, is_dark, false);
    let prefix = if row.is_change { "+" } else { " " };
    let line_no = row
        .new_line
        .or(row.old_line)
        .map(|n| format!("{n:>5}"))
        .unwrap_or_else(|| "     ".to_owned());

    div()
        .id(("diff-uni", row.index))
        .h(px(22.0))
        .w_full()
        .bg(row_bg)
        .flex()
        .flex_row()
        .items_center()
        .overflow_hidden()
        .child(
            div()
                .w(px(54.0))
                .px(px(6.0))
                .text_color(muted)
                .child(SharedString::from(format!("{line_no} {prefix}"))),
        )
        .child(
            div()
                .flex_1()
                .overflow_hidden()
                .whitespace_nowrap()
                .text_color(fg)
                .child(styled),
        )
}

fn build_styled_code(
    text: &str,
    syntax_spans: &[(usize, usize, HighlightTokenKind)],
    inline_ranges: &[(usize, usize)],
    is_dark: bool,
    is_old: bool,
) -> StyledText {
    let mut highlights: Vec<(Range<usize>, HighlightStyle)> =
        Vec::with_capacity(syntax_spans.len() + inline_ranges.len());
    for &(s, e, kind) in syntax_spans {
        if s < e && e <= text.len() && text.is_char_boundary(s) && text.is_char_boundary(e) {
            highlights.push((
                s..e,
                HighlightStyle {
                    color: Some(token_color(kind, is_dark).into()),
                    ..Default::default()
                },
            ));
        }
    }
    let inline_bg = if is_old {
        if is_dark { rgba(0xef444455) } else { rgba(0xfca5a5aa) }
    } else if is_dark {
        rgba(0x22c55e55)
    } else {
        rgba(0x86efacaa)
    };
    for &(s, e) in inline_ranges {
        if s < e && e <= text.len() && text.is_char_boundary(s) && text.is_char_boundary(e) {
            highlights.push((
                s..e,
                HighlightStyle {
                    background_color: Some(inline_bg.into()),
                    ..Default::default()
                },
            ));
        }
    }
    highlights.sort_by_key(|(r, _)| (r.start, r.end));
    StyledText::new(SharedString::from(text.to_owned())).with_highlights(highlights)
}

fn token_color(kind: HighlightTokenKind, is_dark: bool) -> gpui_kit::Rgba {
    if is_dark {
        match kind {
            HighlightTokenKind::Comment => rgb(0x6b7280),
            HighlightTokenKind::Keyword => rgb(0xc084fc),
            HighlightTokenKind::String => rgb(0x86efac),
            HighlightTokenKind::Number => rgb(0xfbbf24),
            HighlightTokenKind::Type => rgb(0x67e8f9),
            HighlightTokenKind::Function => rgb(0x60a5fa),
            HighlightTokenKind::Property => rgb(0xf9a8d4),
            HighlightTokenKind::Constant => rgb(0xfb923c),
            HighlightTokenKind::Attribute => rgb(0xfde047),
            HighlightTokenKind::Tag => rgb(0xf87171),
            HighlightTokenKind::Operator => rgb(0x94a3b8),
            HighlightTokenKind::Punctuation => rgb(0x94a3b8),
        }
    } else {
        match kind {
            HighlightTokenKind::Comment => rgb(0x64748b),
            HighlightTokenKind::Keyword => rgb(0x7c3aed),
            HighlightTokenKind::String => rgb(0x15803d),
            HighlightTokenKind::Number => rgb(0xb45309),
            HighlightTokenKind::Type => rgb(0x0e7490),
            HighlightTokenKind::Function => rgb(0x1d4ed8),
            HighlightTokenKind::Property => rgb(0xbe185d),
            HighlightTokenKind::Constant => rgb(0xc2410c),
            HighlightTokenKind::Attribute => rgb(0xa16207),
            HighlightTokenKind::Tag => rgb(0xdc2626),
            HighlightTokenKind::Operator => rgb(0x475569),
            HighlightTokenKind::Punctuation => rgb(0x475569),
        }
    }
}
