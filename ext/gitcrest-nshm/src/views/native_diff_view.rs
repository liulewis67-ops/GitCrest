use super::wheel::ListScroll;
use std::{ops::Range, sync::Arc};

use gitcrest_syntax::HighlightTokenKind;
use gpui_kit::{
    AnyElement, App, AppContext, Entity, FocusHandle, HighlightStyle, InteractiveElement,
    IntoElement, MouseButton, ParentElement, ScrollStrategy, SharedString, Styled, StyledText,
    Window, div, px, rgb, rgba, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    sessions::{DiffRenderRow, SESSIONS, UnifiedDiffRowKind},
    theme::{NativeThemePalette, current_code_font_family, current_palette, ui_text},
};

pub const NAME: &str = "gitcrest.diffView";

pub struct NativeDiffView {
    context: ComponentContext,
    session_id: String,
    split_layout: bool,
    interactive_staging: bool,
    scroll_to_line: u32,
    scroll_handle: ListScroll,
    focus: Option<FocusHandle>,
    state_entity: Option<Entity<u64>>,
    window_role: String,
    hunk_action_label: String,
}

impl NativeDiffView {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            session_id: String::new(),
            split_layout: true,
            interactive_staging: true,
            scroll_to_line: 0,
            scroll_handle: ListScroll::default(),
            focus: None,
            state_entity: None,
            window_role: "main".to_owned(),
            hunk_action_label: String::new(),
        })
    }

    fn bump_state(&self, cx: &mut App) {
        if let Some(ref entity) = self.state_entity {
            cx.update_entity(entity, |rev, cx| {
                *rev = rev.wrapping_add(1);
                cx.notify();
            });
        }
        self.context.redraw();
    }
}

impl NativeComponent for NativeDiffView {
    fn takes_pointer(&self) -> bool {
        !crate::is_overlay_active_for(&self.window_role)
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, cx: &mut App) {
        match name {
            "reduceMotion" => {
                let reduced = value.and_then(Value::as_bool).unwrap_or(false);
                self.scroll_handle.reduce_motion(reduced);
            }
            "windowRole" => {
                self.window_role = value.and_then(Value::as_str).unwrap_or("main").to_owned();
            }
            "hunkActionLabel" => {
                let next = value.and_then(Value::as_str).map(str::trim).unwrap_or("");
                if self.hunk_action_label != next {
                    self.hunk_action_label = next.to_owned();
                    self.bump_state(cx);
                }
            }
            // Same file and session ID, newly built patch. Keep the scroll position.
            "revision" => self.bump_state(cx),
            "sessionId" => {
                let next = value.and_then(Value::as_str).unwrap_or("");
                if self.session_id != next {
                    self.session_id = next.to_owned();
                    self.scroll_to_line = 0;
                    self.scroll_handle.scroll_to_item(0, ScrollStrategy::Top);
                    self.bump_state(cx);
                }
            }
            "layout" => {
                let next_split = value.and_then(Value::as_str).unwrap_or("split") != "unified";
                if self.split_layout != next_split {
                    self.split_layout = next_split;
                    self.bump_state(cx);
                }
            }
            "interactiveStaging" => {
                let next_interactive = value.and_then(Value::as_bool).unwrap_or(true);
                if self.interactive_staging != next_interactive {
                    self.interactive_staging = next_interactive;
                    self.bump_state(cx);
                }
            }
            "scrollToLine" => {
                let next_line = value.and_then(Value::as_u64).unwrap_or(0) as u32;
                if next_line > 0 && next_line != self.scroll_to_line {
                    self.scroll_to_line = next_line;
                    if let Some(session_arc) = SESSIONS.get_diff(&self.session_id) {
                        let guard = session_arc.read().unwrap_or_else(|e| e.into_inner());
                        let target_idx = if self.split_layout {
                            guard.rows.iter().position(|r| {
                                r.new_line == Some(next_line) || r.old_line == Some(next_line)
                            })
                        } else {
                            guard.unified_rows.iter().position(|u| {
                                let r = &guard.rows[u.source_row_idx];
                                match u.kind {
                                    UnifiedDiffRowKind::Deletion => r.old_line == Some(next_line),
                                    UnifiedDiffRowKind::Addition => r.new_line == Some(next_line),
                                    UnifiedDiffRowKind::Context => {
                                        r.new_line == Some(next_line)
                                            || r.old_line == Some(next_line)
                                    }
                                    UnifiedDiffRowKind::HunkHeader => false,
                                }
                            })
                        };
                        if let Some(target_idx) = target_idx {
                            self.scroll_handle
                                .scroll_to_item(target_idx, ScrollStrategy::Center);
                        }
                    }
                    self.bump_state(cx);
                } else if next_line == 0 {
                    self.scroll_to_line = 0;
                }
            }
            _ => {}
        }
    }

    fn render(&mut self, _: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let state_entity = self
            .state_entity
            .get_or_insert_with(|| cx.new(|_| 0u64))
            .clone();
        let pal = current_palette();
        let bg = rgb(pal.surface);
        let header_bg = rgb(pal.surface_soft);
        let header_range_fg = rgb(pal.text_muted);
        let header_ctx_fg = rgb(pal.text_secondary);
        let border_col = rgb(pal.line);
        let header_border =
            NativeThemePalette::with_alpha(pal.line, if pal.is_dark { 0x99 } else { 0xaa });
        let muted = rgb(pal.text_muted);
        let fg = rgb(pal.text);
        let code_size = pal.code_font_size;
        // Every item in `uniform_list` (including hunk headers) MUST share the exact same height
        // so consecutive changed lines touch pixel-to-pixel as one seamless block with zero gaps.
        let row_height = (code_size * 1.7).round().clamp(20.0, 34.0);

        let Some(session_arc) = SESSIONS.get_diff(&self.session_id) else {
            return Some(
                div()
                    .id("native-diff-empty")
                    .size_full()
                    .bg(bg)
                    .text_size(px(pal.ui_font_size.clamp(12.0, 16.0)))
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(ui_text(
                        "选择一个文件以查看差异",
                        "Select a file to inspect diff",
                    ))
                    .into_any_element(),
            );
        };

        let split_layout = self.split_layout;
        let row_count = {
            let guard = session_arc.read().unwrap_or_else(|e| e.into_inner());
            log::trace!(
                target: "gitcrest::diff",
                "diff-render {} added={} removed={}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis(),
                guard.added_count,
                guard.removed_count,
            );
            if split_layout {
                guard.rows.len()
            } else {
                guard.unified_rows.len()
            }
        };
        let interactive = self.interactive_staging;
        let context = self.context.clone();
        let session_for_list = Arc::clone(&session_arc);
        let role_for_list = self.window_role.clone();
        let hunk_label_for_list = SharedString::from(if self.hunk_action_label.is_empty() {
            ui_text("暂存块", "Stage hunk").to_owned()
        } else {
            self.hunk_action_label.clone()
        });
        let hunk_btn_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x22 } else { 0x14 });
        let hunk_btn_hover_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x36 } else { 0x24 });
        let hunk_btn_fg = rgb(pal.accent_strong);
        let hunk_btn_radius = (4.0 * pal.radius_scale).round().clamp(2.0, 6.0);

        let list = uniform_list(
            "gitcrest-native-diff-list",
            row_count,
            move |range, _, cx| {
                let _rev = *state_entity.read(cx);
                let guard = session_for_list.read().unwrap_or_else(|e| e.into_inner());
                let state_for_click = state_entity.clone();
                range
                    .map(|display_idx| {
                        let (source_row_idx, unified_kind) = if split_layout {
                            let row = &guard.rows[display_idx];
                            let kind = if row.is_hunk_header {
                                UnifiedDiffRowKind::HunkHeader
                            } else {
                                UnifiedDiffRowKind::Context
                            };
                            (display_idx, kind)
                        } else {
                            let item = guard.unified_rows[display_idx];
                            (item.source_row_idx, item.kind)
                        };

                        let row = &guard.rows[source_row_idx];
                        let is_selected = guard.selected_rows.contains(&source_row_idx);
                        if unified_kind == UnifiedDiffRowKind::HunkHeader || row.is_hunk_header {
                            let hunk_idx = row.hunk_index;
                            let (range_part, context_part) = split_hunk_header(&row.old_text);
                            let mut hdr = div()
                                .id(("diff-hdr", display_idx))
                                .h(px(row_height))
                                .w_full()
                                .px(px(12.0))
                                .bg(header_bg)
                                .border_b_1()
                                .border_color(header_border)
                                .flex()
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .gap(px(8.0))
                                .text_size(px(12.0));
                            if display_idx > 0 {
                                hdr = hdr.border_t_1();
                            }
                            let mut label_row = div()
                                .flex_1()
                                .min_w_0()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap(px(10.0))
                                .child(
                                    div()
                                        .flex_shrink_0()
                                        .text_color(header_range_fg)
                                        .child(SharedString::from(range_part.to_owned())),
                                );
                            if !context_part.is_empty() {
                                label_row = label_row.child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .overflow_hidden()
                                        .whitespace_nowrap()
                                        .text_color(header_ctx_fg)
                                        .child(SharedString::from(context_part.to_owned())),
                                );
                            }
                            hdr = hdr.child(label_row);
                            if interactive {
                                let ctx_hunk = context.clone();
                                let role_hunk = role_for_list.clone();
                                let btn_label = hunk_label_for_list.clone();
                                hdr = hdr.child(
                                    div()
                                        .id(("diff-hunk-stage", display_idx))
                                        .px(px(9.0))
                                        .h(px((row_height - 5.0).max(18.0)))
                                        .rounded(px(hunk_btn_radius))
                                        .bg(hunk_btn_bg)
                                        .hover(move |s| s.bg(hunk_btn_hover_bg))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .cursor_pointer()
                                        .text_size(px(12.0))
                                        .text_color(hunk_btn_fg)
                                        .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                                            if crate::is_overlay_active_for(&role_hunk) {
                                                return;
                                            }
                                            cx.stop_propagation();
                                            ctx_hunk.emit(
                                                "stageHunk",
                                                json!({ "hunkIndex": hunk_idx }),
                                            );
                                        })
                                        .child(btn_label),
                                );
                            }
                            return hdr.into_any_element();
                        }

                        let session_click = Arc::clone(&session_for_list);
                        let ctx_click = context.clone();
                        let row_el = if split_layout {
                            render_split_row(
                                row,
                                &pal,
                                row_height,
                                is_selected,
                                fg,
                                muted,
                                border_col,
                            )
                        } else {
                            render_unified_row(
                                display_idx,
                                row,
                                unified_kind,
                                &pal,
                                row_height,
                                is_selected,
                                fg,
                                muted,
                            )
                        };

                        if interactive && row.is_change {
                            let entity_click = state_for_click.clone();
                            let role_click = role_for_list.clone();
                            row_el
                                .cursor_pointer()
                                .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                                    if crate::is_overlay_active_for(&role_click) {
                                        return;
                                    }
                                    cx.stop_propagation();
                                    let mut w =
                                        session_click.write().unwrap_or_else(|e| e.into_inner());
                                    let now_selected = if w.selected_rows.contains(&source_row_idx)
                                    {
                                        w.selected_rows.remove(&source_row_idx);
                                        false
                                    } else {
                                        w.selected_rows.insert(source_row_idx);
                                        true
                                    };
                                    let count = w.selected_rows.len();
                                    drop(w);
                                    cx.update_entity(&entity_click, |rev, cx| {
                                        *rev = rev.wrapping_add(1);
                                        cx.notify();
                                    });
                                    ctx_click.emit(
                                        "selectLine",
                                        json!({
                                            "rowIndex": source_row_idx,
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
            },
        )
        .size_full();
        let list = self
            .scroll_handle
            .track(list, crate::is_overlay_active_for(&self.window_role));

        Some(
            div()
                .id("native-diff-root")
                .track_focus(&focus)
                .size_full()
                .bg(bg)
                .font_family(SharedString::from(current_code_font_family()))
                .text_size(px(code_size))
                .child(list)
                .into_any_element(),
        )
    }
}

fn split_hunk_header(raw: &str) -> (&str, &str) {
    if let Some(rest) = raw.strip_prefix("@@")
        && let Some(end_idx) = rest.find("@@")
    {
        let split_at = 2 + end_idx + 2;
        return (&raw[..split_at], raw[split_at..].trim_start());
    }
    (raw, "")
}

fn render_split_row(
    row: &DiffRenderRow,
    pal: &NativeThemePalette,
    row_height: f32,
    is_selected: bool,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
    border_col: gpui_kit::Rgba,
) -> gpui_kit::Stateful<gpui_kit::Div> {
    let del_bg =
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x24 } else { 0x18 });
    let add_bg =
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x24 } else { 0x18 });
    let filler_bg =
        NativeThemePalette::with_alpha(pal.canvas, if pal.is_dark { 0x70 } else { 0x5c });
    let sel_ring =
        NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x36 } else { 0x24 });
    let gutter_neutral =
        NativeThemePalette::with_alpha(pal.surface_soft, if pal.is_dark { 0x70 } else { 0x8a });
    let gutter_del =
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x30 } else { 0x22 });
    let gutter_add =
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x30 } else { 0x22 });
    let gutter_line =
        NativeThemePalette::with_alpha(pal.line, if pal.is_dark { 0x55 } else { 0x70 });

    let left_is_del = row.is_change && row.old_line.is_some();
    let right_is_add = row.is_change && row.new_line.is_some();
    let left_is_filler = row.is_change && row.old_line.is_none() && row.new_line.is_some();
    let right_is_filler = row.is_change && row.new_line.is_none() && row.old_line.is_some();

    let left_bg = if is_selected {
        sel_ring
    } else if left_is_del {
        del_bg
    } else if left_is_filler {
        filler_bg
    } else {
        rgba(0x00000000)
    };
    let right_bg = if is_selected {
        sel_ring
    } else if right_is_add {
        add_bg
    } else if right_is_filler {
        filler_bg
    } else {
        rgba(0x00000000)
    };
    let left_gutter_bg = if is_selected {
        sel_ring
    } else if left_is_del {
        gutter_del
    } else if left_is_filler {
        filler_bg
    } else {
        gutter_neutral
    };
    let right_gutter_bg = if is_selected {
        sel_ring
    } else if right_is_add {
        gutter_add
    } else if right_is_filler {
        filler_bg
    } else {
        gutter_neutral
    };
    let left_marker = if left_is_del {
        rgb(pal.git_deleted)
    } else {
        rgba(0x00000000)
    };
    let right_marker = if right_is_add {
        rgb(pal.git_added)
    } else {
        rgba(0x00000000)
    };
    let left_num_color = if left_is_del {
        rgb(pal.git_deleted)
    } else {
        muted
    };
    let right_num_color = if right_is_add {
        rgb(pal.git_added)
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

    let old_styled = build_styled_code(
        &row.old_text,
        &row.old_spans,
        &row.old_inline_diff,
        pal,
        true,
    );
    let new_styled = build_styled_code(
        &row.new_text,
        &row.new_spans,
        &row.new_inline_diff,
        pal,
        false,
    );

    div()
        .id(("diff-split", row.index))
        .h(px(row_height))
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
                .child(div().w(px(2.5)).flex_shrink_0().h_full().bg(left_marker))
                .child(
                    div()
                        .w(px(48.0))
                        .h_full()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .px(px(6.0))
                        .bg(left_gutter_bg)
                        .border_r_1()
                        .border_color(gutter_line)
                        .text_color(left_num_color)
                        .child(SharedString::from(old_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .pl(px(10.0))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(old_styled),
                ),
        )
        .child(div().w(px(1.0)).flex_shrink_0().h_full().bg(border_col))
        .child(
            div()
                .w_1_2()
                .h_full()
                .bg(right_bg)
                .flex()
                .flex_row()
                .items_center()
                .overflow_hidden()
                .child(div().w(px(2.5)).flex_shrink_0().h_full().bg(right_marker))
                .child(
                    div()
                        .w(px(48.0))
                        .h_full()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .px(px(6.0))
                        .bg(right_gutter_bg)
                        .border_r_1()
                        .border_color(gutter_line)
                        .text_color(right_num_color)
                        .child(SharedString::from(new_no)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .pl(px(10.0))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(new_styled),
                ),
        )
}

#[allow(clippy::too_many_arguments)]
fn render_unified_row(
    display_idx: usize,
    row: &DiffRenderRow,
    kind: UnifiedDiffRowKind,
    pal: &NativeThemePalette,
    row_height: f32,
    is_selected: bool,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
) -> gpui_kit::Stateful<gpui_kit::Div> {
    let is_deletion = kind == UnifiedDiffRowKind::Deletion;
    let is_addition = kind == UnifiedDiffRowKind::Addition;
    let row_bg = if is_selected {
        NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x36 } else { 0x24 })
    } else if is_deletion {
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x24 } else { 0x18 })
    } else if is_addition {
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x24 } else { 0x18 })
    } else {
        rgba(0x00000000)
    };
    let gutter_bg = if is_selected {
        row_bg
    } else if is_deletion {
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x30 } else { 0x22 })
    } else if is_addition {
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x30 } else { 0x22 })
    } else {
        NativeThemePalette::with_alpha(pal.surface_soft, if pal.is_dark { 0x70 } else { 0x8a })
    };
    let gutter_line =
        NativeThemePalette::with_alpha(pal.line, if pal.is_dark { 0x55 } else { 0x70 });
    let edge_marker = if is_deletion {
        rgb(pal.git_deleted)
    } else if is_addition {
        rgb(pal.git_added)
    } else {
        rgba(0x00000000)
    };
    let use_new = !is_deletion && (!row.new_text.is_empty() || row.new_line.is_some());
    let text = if use_new {
        &row.new_text
    } else {
        &row.old_text
    };
    let spans = if use_new {
        &row.new_spans
    } else {
        &row.old_spans
    };
    let inline = if use_new {
        &row.new_inline_diff
    } else {
        &row.old_inline_diff
    };
    let styled = build_styled_code(text, spans, inline, pal, is_deletion);
    let prefix = if is_deletion {
        "-"
    } else if is_addition {
        "+"
    } else {
        " "
    };
    let prefix_color = if is_deletion {
        rgb(pal.git_deleted)
    } else if is_addition {
        rgb(pal.git_added)
    } else {
        muted
    };
    let old_no = if is_addition {
        "     ".to_owned()
    } else {
        row.old_line
            .map(|n| format!("{n:>5}"))
            .unwrap_or_else(|| "     ".to_owned())
    };
    let new_no = if is_deletion {
        "     ".to_owned()
    } else {
        row.new_line
            .map(|n| format!("{n:>5}"))
            .unwrap_or_else(|| "     ".to_owned())
    };

    div()
        .id(("diff-uni", display_idx))
        .h(px(row_height))
        .w_full()
        .bg(row_bg)
        .flex()
        .flex_row()
        .items_center()
        .overflow_hidden()
        .child(div().w(px(2.5)).flex_shrink_0().h_full().bg(edge_marker))
        .child(
            div()
                .h_full()
                .flex_shrink_0()
                .flex()
                .flex_row()
                .items_center()
                .bg(gutter_bg)
                .border_r_1()
                .border_color(gutter_line)
                .child(
                    div()
                        .w(px(45.0))
                        .flex_shrink_0()
                        .px(px(4.0))
                        .text_color(if is_deletion {
                            rgb(pal.git_deleted)
                        } else {
                            muted
                        })
                        .child(SharedString::from(old_no)),
                )
                .child(
                    div()
                        .w(px(48.0))
                        .flex_shrink_0()
                        .px(px(4.0))
                        .text_color(if is_addition {
                            rgb(pal.git_added)
                        } else {
                            muted
                        })
                        .child(SharedString::from(new_no)),
                ),
        )
        .child(
            div()
                .w(px(22.0))
                .pl(px(8.0))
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
    pal: &NativeThemePalette,
    is_old: bool,
) -> StyledText {
    let highlights =
        merge_non_overlapping_highlights(text, syntax_spans, inline_ranges, pal, is_old);
    StyledText::new(SharedString::from(text.to_owned())).with_highlights(highlights)
}

/// Split and merge potentially overlapping Tree-sitter syntax spans (foreground) and
/// inline diff highlight ranges (background) into strictly sorted, non-overlapping
/// `(Range<usize>, HighlightStyle)` runs as required by GPUI `StyledText::compute_runs`.
fn merge_non_overlapping_highlights(
    text: &str,
    syntax_spans: &[(usize, usize, HighlightTokenKind)],
    inline_ranges: &[(usize, usize)],
    pal: &NativeThemePalette,
    is_old: bool,
) -> Vec<(Range<usize>, HighlightStyle)> {
    let len = text.len();
    if len == 0 || (syntax_spans.is_empty() && inline_ranges.is_empty()) {
        return Vec::new();
    }

    let valid_syntax: Vec<(usize, usize, HighlightTokenKind)> = syntax_spans
        .iter()
        .copied()
        .filter(|&(s, e, _)| {
            s < e && e <= len && text.is_char_boundary(s) && text.is_char_boundary(e)
        })
        .collect();
    let valid_inline: Vec<(usize, usize)> = inline_ranges
        .iter()
        .copied()
        .filter(|&(s, e)| s < e && e <= len && text.is_char_boundary(s) && text.is_char_boundary(e))
        .collect();

    if valid_syntax.is_empty() && valid_inline.is_empty() {
        return Vec::new();
    }

    let mut points: Vec<usize> = Vec::with_capacity((valid_syntax.len() + valid_inline.len()) * 2);
    for &(s, e, _) in &valid_syntax {
        points.push(s);
        points.push(e);
    }
    for &(s, e) in &valid_inline {
        points.push(s);
        points.push(e);
    }
    points.sort_unstable();
    points.dedup();

    let inline_bg = if is_old {
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x5c } else { 0x46 })
    } else {
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x5c } else { 0x46 })
    };

    let mut merged: Vec<(Range<usize>, HighlightStyle)> = Vec::with_capacity(points.len());
    for pair in points.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if a >= b {
            continue;
        }
        // Pick the narrowest (or latest) syntax span covering [a, b).
        let fg = valid_syntax
            .iter()
            .filter(|&&(s, e, _)| s <= a && e >= b)
            .min_by_key(|&&(s, e, _)| e - s)
            .map(|&(_, _, kind)| token_color(kind, pal).into());
        let bg = valid_inline
            .iter()
            .any(|&(s, e)| s <= a && e >= b)
            .then(|| inline_bg.into());

        if fg.is_none() && bg.is_none() {
            continue;
        }
        let style = HighlightStyle {
            color: fg,
            background_color: bg,
            ..Default::default()
        };
        if let Some((last_range, last_style)) = merged.last_mut() {
            if last_range.end == a && *last_style == style {
                last_range.end = b;
                continue;
            }
        }
        merged.push((a..b, style));
    }
    merged
}

fn token_color(kind: HighlightTokenKind, pal: &NativeThemePalette) -> gpui_kit::Rgba {
    match kind {
        HighlightTokenKind::Comment => rgb(pal.syntax_comment),
        HighlightTokenKind::Keyword => rgb(pal.syntax_keyword),
        HighlightTokenKind::String => rgb(pal.syntax_string),
        HighlightTokenKind::Number => rgb(pal.syntax_number),
        HighlightTokenKind::Type => rgb(pal.syntax_type),
        HighlightTokenKind::Function => rgb(pal.syntax_function),
        HighlightTokenKind::Property => rgb(pal.syntax_property),
        HighlightTokenKind::Constant => rgb(pal.syntax_constant),
        HighlightTokenKind::Attribute => rgb(pal.syntax_number),
        HighlightTokenKind::Tag => rgb(pal.syntax_tag),
        HighlightTokenKind::Operator | HighlightTokenKind::Punctuation => rgb(pal.text_secondary),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_non_overlapping_highlights_splits_overlaps_and_preserves_utf8() {
        let pal = NativeThemePalette::dark_default();
        let text = "let 标题 = \"hello world\";";
        let kw_end = "let".len();
        let str_start = text.find('"').unwrap();
        let str_end = text.rfind('"').unwrap() + 1;
        // Syntax spans for `let` and string literal; inline diff overlaps partway into string literal.
        let syntax = vec![
            (0, kw_end, HighlightTokenKind::Keyword),
            (str_start, str_end, HighlightTokenKind::String),
        ];
        let inline_start = text.find("标题").unwrap();
        let inline_end = text.find("world").unwrap();
        let inline = vec![(inline_start, inline_end)];

        let runs = merge_non_overlapping_highlights(text, &syntax, &inline, &pal, false);
        assert!(!runs.is_empty());

        // Verify strict non-overlapping ordering and valid UTF-8 boundaries.
        let mut prev_end = 0usize;
        for (range, _style) in &runs {
            assert!(range.start < range.end);
            assert!(range.start >= prev_end, "overlapping runs: {runs:?}");
            assert!(text.is_char_boundary(range.start));
            assert!(text.is_char_boundary(range.end));
            prev_end = range.end;
        }
        assert!(prev_end <= text.len());

        // The overlapping slice [str_start..inline_end) must carry BOTH fg color and inline bg.
        let overlap = runs
            .iter()
            .find(|(r, _)| r.start == str_start && r.end == inline_end)
            .expect("expected merged overlap segment");
        assert!(overlap.1.color.is_some());
        assert!(overlap.1.background_color.is_some());

        // The trailing string slice [inline_end..str_end) keeps fg color without bg.
        let tail = runs
            .iter()
            .find(|(r, _)| r.start == inline_end && r.end == str_end)
            .expect("expected trailing syntax segment");
        assert!(tail.1.color.is_some());
        assert!(tail.1.background_color.is_none());
    }
}
