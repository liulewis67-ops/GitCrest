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
    fn takes_pointer(&self) -> bool {
        false
    }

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
        // Exact GitCrest v0.1.13 diff palette from `src/styles/tokens.css`.
        let bg = if is_dark { rgb(0x1d232b) } else { rgb(0xfafbfc) };
        let canvas_sep = if is_dark { rgb(0x171b21) } else { rgb(0xf1f3f5) };
        let header_bg = if is_dark { rgba(0x6db6d821) } else { rgba(0x147ba517) };
        let header_fg = if is_dark { rgb(0x81c8e8) } else { rgb(0x086d98) };
        let border_col = if is_dark { rgb(0x333b46) } else { rgb(0xdfe4e9) };
        let muted = if is_dark { rgb(0x8693a2) } else { rgb(0x646f7d) };
        let fg = if is_dark { rgb(0xe6eaf0) } else { rgb(0x1d2732) };

        let Some(session_arc) = SESSIONS.get_diff(&self.session_id) else {
            return Some(
                div()
                    .id("native-diff-empty")
                    .size_full()
                    .bg(canvas_sep)
                    .text_size(px(13.0))
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child("Select a file to inspect diff")
                    .into_any_element(),
            );
        };

        let row_count = session_arc.read().unwrap().rows.len();
        let split_layout = self.split_layout;
        let interactive = self.interactive_staging && !crate::is_overlay_active();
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
                            .h(px(26.0))
                            .w_full()
                            .px(px(12.0))
                            .bg(header_bg)
                            .border_y_1()
                            .border_color(border_col)
                            .flex()
                            .items_center()
                            .text_size(px(12.0))
                            .text_color(header_fg)
                            .child(SharedString::from(row.old_text.clone()))
                            .into_any_element();
                    }

                    let session_click = Arc::clone(&session_for_list);
                    let ctx_click = context.clone();
                    let row_el = if split_layout {
                        render_split_row(row, is_dark, is_selected, fg, muted, border_col, canvas_sep)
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
                .text_size(px(13.0))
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
    canvas_sep: gpui_kit::Rgba,
) -> gpui_kit::Stateful<gpui_kit::Div> {
    let del_bg = if is_dark { rgba(0xd987871c) } else { rgba(0xab4d4d18) };
    let add_bg = if is_dark { rgba(0x8fcba01c) } else { rgba(0x287b4618) };
    let sel_ring = if is_dark { rgba(0x6db6d834) } else { rgba(0x147ba524) };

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
        .h(px(21.0))
        .w_full()
        .flex()
        .flex_row()
        .overflow_hidden()
        .child(
            div()
                .w_1_2()
                .h_full()
                .bg(left_bg)
                .flex()
                .flex_row()
                .items_center()
                .overflow_hidden()
                .child(
                    div()
                        .w(px(50.0))
                        .flex_shrink_0()
                        .px(px(6.0))
                        .text_color(muted)
                        .child(SharedString::from(old_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(old_styled),
                ),
        )
        .child(
            div()
                .w(px(6.0))
                .flex_shrink_0()
                .h_full()
                .bg(canvas_sep)
                .border_x_1()
                .border_color(border_col),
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
                        .w(px(50.0))
                        .flex_shrink_0()
                        .px(px(6.0))
                        .text_color(muted)
                        .child(SharedString::from(new_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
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
    let is_deletion = row.is_change && row.old_line.is_some() && row.new_line.is_none();
    let is_addition = row.is_change && row.new_line.is_some();
    let row_bg = if is_selected {
        if is_dark { rgba(0x6db6d834) } else { rgba(0x147ba524) }
    } else if is_deletion {
        if is_dark { rgba(0xd987871c) } else { rgba(0xab4d4d18) }
    } else if is_addition {
        if is_dark { rgba(0x8fcba01c) } else { rgba(0x287b4618) }
    } else {
        rgba(0x00000000)
    };
    let use_new = !is_deletion && (!row.new_text.is_empty() || row.new_line.is_some());
    let text = if use_new { &row.new_text } else { &row.old_text };
    let spans = if use_new { &row.new_spans } else { &row.old_spans };
    let inline = if use_new { &row.new_inline_diff } else { &row.old_inline_diff };
    let styled = build_styled_code(text, spans, inline, is_dark, is_deletion);
    let prefix = if is_deletion {
        "-"
    } else if is_addition {
        "+"
    } else {
        " "
    };
    let prefix_color = if is_deletion {
        if is_dark { rgb(0xd98787) } else { rgb(0xab4d4d) }
    } else if is_addition {
        if is_dark { rgb(0x8fcba0) } else { rgb(0x287b46) }
    } else {
        muted
    };
    let old_no = row
        .old_line
        .map(|n| format!("{n:>5}"))
        .unwrap_or_else(|| "     ".to_owned());
    let new_no = row
        .new_line
        .map(|n| format!("{n:>5}"))
        .unwrap_or_else(|| "     ".to_owned());

    div()
        .id(("diff-uni", row.index))
        .h(px(21.0))
        .w_full()
        .bg(row_bg)
        .flex()
        .flex_row()
        .items_center()
        .overflow_hidden()
        .child(
            div()
                .w(px(48.0))
                .flex_shrink_0()
                .px(px(4.0))
                .text_color(muted)
                .child(SharedString::from(old_no)),
        )
        .child(
            div()
                .w(px(48.0))
                .flex_shrink_0()
                .px(px(4.0))
                .text_color(muted)
                .child(SharedString::from(new_no)),
        )
        .child(
            div()
                .w(px(16.0))
                .flex_shrink_0()
                .text_color(prefix_color)
                .child(SharedString::from(prefix)),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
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
        if is_dark { rgba(0xd987874d) } else { rgba(0xab4d4d3e) }
    } else if is_dark {
        rgba(0x8fcba04d)
    } else {
        rgba(0x287b463e)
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

// Exact GitCrest v0.1.13 `--syntax-*` palette from `src/styles/tokens.css`.
fn token_color(kind: HighlightTokenKind, is_dark: bool) -> gpui_kit::Rgba {
    if is_dark {
        match kind {
            HighlightTokenKind::Comment => rgb(0x8693a2),
            HighlightTokenKind::Keyword => rgb(0xbd6dd8),
            HighlightTokenKind::String => rgb(0x8fcba0),
            HighlightTokenKind::Number => rgb(0xd4b477),
            HighlightTokenKind::Type => rgb(0x6dd8d4),
            HighlightTokenKind::Function => rgb(0x81c8e8),
            HighlightTokenKind::Property => rgb(0xd8a0c4),
            HighlightTokenKind::Constant => rgb(0xe3a06f),
            HighlightTokenKind::Attribute => rgb(0xd4b477),
            HighlightTokenKind::Tag => rgb(0xd79981),
            HighlightTokenKind::Operator => rgb(0xa4afbd),
            HighlightTokenKind::Punctuation => rgb(0xa4afbd),
        }
    } else {
        match kind {
            HighlightTokenKind::Comment => rgb(0x646f7d),
            HighlightTokenKind::Keyword => rgb(0x8114a5),
            HighlightTokenKind::String => rgb(0x287b46),
            HighlightTokenKind::Number => rgb(0x8a641f),
            HighlightTokenKind::Type => rgb(0x0f7c78),
            HighlightTokenKind::Function => rgb(0x086d98),
            HighlightTokenKind::Property => rgb(0x8e2a63),
            HighlightTokenKind::Constant => rgb(0xa8561a),
            HighlightTokenKind::Attribute => rgb(0x8a641f),
            HighlightTokenKind::Tag => rgb(0x9e563b),
            HighlightTokenKind::Operator => rgb(0x505c6a),
            HighlightTokenKind::Punctuation => rgb(0x505c6a),
        }
    }
}
