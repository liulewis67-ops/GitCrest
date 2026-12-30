use super::wheel::ListScroll;
use std::{
    collections::HashSet,
    sync::{Arc, Mutex, RwLock, Weak},
};

use gitcrest_core::layout::BlockChoice;
use gpui_kit::{
    AnyElement, App, AppContext, Entity, FocusHandle, InteractiveElement, IntoElement,
    ParentElement, ScrollStrategy, SharedString, Styled, Subscription, Window,
    component::{
        Sizable,
        button::{Button, ButtonVariants},
        input::{Editor, EditorState, InputEvent},
    },
    div,
    prelude::FluentBuilder,
    px, rgb, rgba, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    bridge::notify_conflict_changed,
    sessions::{ConflictSessionData, SESSIONS},
    theme::{NativeThemePalette, current_code_font_family, current_palette, ui_text},
};

pub const NAME: &str = "gitcrest.conflictView";

// Ours/theirs never change during an edit. A reload can replace the
// underlying session without changing its ID, so track the allocation.
struct ConflictRows {
    session: Weak<RwLock<ConflictSessionData>>,
    ours: Arc<Vec<SharedString>>,
    theirs: Arc<Vec<SharedString>>,
    ours_hl: Arc<HashSet<usize>>,
    theirs_hl: Arc<HashSet<usize>>,
    anchors: Arc<Vec<(usize, usize)>>,
    revision: Option<u64>,
    block_lines: Vec<usize>,
}

pub struct NativeConflictView {
    context: ComponentContext,
    session_id: String,
    rows: Option<ConflictRows>,
    merged_input: Option<Entity<EditorState>>,
    _input_sub: Option<Subscription>,
    last_synced_text: Arc<Mutex<String>>,
    ours_scroll: ListScroll,
    theirs_scroll: ListScroll,
    active_block: Arc<Mutex<usize>>,
    compact_show_theirs: Arc<Mutex<bool>>,
    ui_rev: Option<Entity<u64>>,
    focus: Option<FocusHandle>,
}

impl NativeConflictView {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            session_id: String::new(),
            rows: None,
            merged_input: None,
            _input_sub: None,
            last_synced_text: Arc::new(Mutex::new(String::new())),
            ours_scroll: ListScroll::default(),
            theirs_scroll: ListScroll::default(),
            active_block: Arc::new(Mutex::new(1)),
            compact_show_theirs: Arc::new(Mutex::new(false)),
            ui_rev: None,
            focus: None,
        })
    }

    fn ensure_editor(&mut self, window: &mut Window, cx: &mut App, initial_text: &str) {
        if let Some(ref input) = self.merged_input {
            let needs_sync = {
                let synced = self
                    .last_synced_text
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *synced != initial_text
            };
            if needs_sync {
                let text = initial_text.to_owned();
                {
                    let mut synced = self
                        .last_synced_text
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    *synced = text.clone();
                }
                input.update(cx, |state, cx| {
                    state.set_value(text, window, cx);
                });
            }
            return;
        }
        let initial = initial_text.to_owned();
        {
            let mut synced = self
                .last_synced_text
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *synced = initial.clone();
        }
        let input = cx.new(|cx| {
            EditorState::new(window, cx)
                .line_number(true)
                .default_value(initial)
        });
        let session_id = self.session_id.clone();
        let context = self.context.clone();
        let synced_ref = Arc::clone(&self.last_synced_text);
        let sub = cx.subscribe(&input, move |state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let text = state.read(cx).value().to_string();
                {
                    let mut synced = synced_ref.lock().unwrap_or_else(|e| e.into_inner());
                    *synced = text.clone();
                }
                if let Some(arc) = SESSIONS.get_conflict(&session_id) {
                    let (blocks, dirty) = {
                        let mut guard = arc.write().unwrap_or_else(|e| e.into_inner());
                        guard.buffer.apply_text(text);
                        (guard.buffer.blocks().len(), guard.buffer.is_dirty())
                    };
                    notify_conflict_changed(&session_id);
                    context.emit(
                        "dirtyChange",
                        json!({ "dirty": dirty, "remainingBlocks": blocks }),
                    );
                }
            }
        });
        self.merged_input = Some(input);
        self._input_sub = Some(sub);
    }
}

impl NativeComponent for NativeConflictView {
    fn takes_pointer(&self) -> bool {
        !crate::is_overlay_active_for("conflict")
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "reduceMotion" => {
                let reduced = value.and_then(Value::as_bool).unwrap_or(false);
                self.ours_scroll.reduce_motion(reduced);
                self.theirs_scroll.reduce_motion(reduced);
            }
            "sessionId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.session_id {
                    self.ours_scroll.cancel();
                    self.theirs_scroll.cancel();
                    self.session_id = next;
                    self.rows = None;
                    self.merged_input = None;
                    self._input_sub = None;
                    *self
                        .last_synced_text
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) = String::new();
                    *self.active_block.lock().unwrap_or_else(|e| e.into_inner()) = 1;
                }
            }
            _ => {}
        }
    }

    fn render(&mut self, window: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let ui_rev = self.ui_rev.get_or_insert_with(|| cx.new(|_| 0u64)).clone();
        let pal = current_palette();
        let bg = rgb(pal.canvas);
        let pane_hdr = rgb(pal.surface);
        let gutter_bg = rgb(pal.surface_soft);
        let border_col = rgb(pal.line);
        let fg = rgb(pal.text);
        let muted = rgb(pal.text_muted);
        let accent = rgb(pal.accent);
        let ours_tint =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x24 } else { 0x18 });
        let theirs_tint =
            NativeThemePalette::with_alpha(pal.green, if pal.is_dark { 0x24 } else { 0x18 });
        let code_size = pal.code_font_size.clamp(11.0, 20.0);
        let row_h = (code_size * 1.7).round().clamp(20.0, 34.0);
        let mono_font = SharedString::from(current_code_font_family());

        let Some(session_arc) = SESSIONS.get_conflict(&self.session_id) else {
            return Some(
                div()
                    .id("native-conflict-empty")
                    .size_full()
                    .bg(bg)
                    .text_size(px(pal.ui_font_size.clamp(12.0, 16.0)))
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(ui_text("当前无活动冲突会话", "No active conflict session"))
                    .into_any_element(),
            );
        };

        let guard = session_arc.read().unwrap_or_else(|e| e.into_inner());
        let buffer = &guard.buffer;
        if self
            .rows
            .as_ref()
            .is_none_or(|rows| rows.session.as_ptr() != Arc::as_ptr(&session_arc))
        {
            let lines = |s: &str| {
                Arc::new(
                    s.lines()
                        .map(|line| SharedString::from(line.to_owned()))
                        .collect(),
                )
            };
            let (ours_hl, theirs_hl, anchors) = buffer.side_highlights();
            self.rows = Some(ConflictRows {
                session: Arc::downgrade(&session_arc),
                ours: lines(&buffer.ours_normalized),
                theirs: lines(&buffer.theirs_normalized),
                ours_hl: Arc::new(ours_hl),
                theirs_hl: Arc::new(theirs_hl),
                anchors: Arc::new(anchors),
                revision: None,
                block_lines: Vec::new(),
            });
        }
        let rows = self.rows.as_mut().unwrap();
        let changed = rows.revision != Some(buffer.revision());
        if changed {
            rows.block_lines = buffer.blocks().iter().map(|b| b.line).collect();
            rows.revision = Some(buffer.revision());
        }
        let merged_text = changed.then(|| buffer.merged_normalized.clone());
        let can_undo = buffer.can_undo();
        let can_redo = buffer.can_redo();
        drop(guard);
        let blocks_count = rows.block_lines.len();
        let active_block_idx = {
            let mut active = self.active_block.lock().unwrap_or_else(|e| e.into_inner());
            if blocks_count == 0 {
                *active = 0;
            } else if *active == 0 || *active > blocks_count {
                *active = 1;
            }
            *active
        };
        let active_line = rows
            .block_lines
            .get(active_block_idx.saturating_sub(1))
            .copied()
            .unwrap_or(0);

        if let Some(text) = merged_text {
            self.ensure_editor(window, cx, &text);
        }
        let rows = self.rows.as_ref().unwrap();
        let editor_entity = self.merged_input.clone().unwrap();

        let make_action_btn =
            |id: SharedString,
             label: &'static str,
             action: &'static str,
             target_block: usize,
             session: Arc<std::sync::RwLock<crate::sessions::ConflictSessionData>>,
             session_id: String,
             editor: Entity<EditorState>,
             synced_ref: Arc<Mutex<String>>,
             ui_rev_entity: Entity<u64>,
             ctx_evt: ComponentContext| {
                Button::new(id)
                    .xsmall()
                    .ghost()
                    .label(label)
                    .on_click(move |_, window, cx| {
                        let (updated_text, remaining, dirty) = {
                            let mut guard = session.write().unwrap_or_else(|e| e.into_inner());
                            match action {
                                "ours" => {
                                    guard.buffer.accept_block(target_block, BlockChoice::Ours);
                                }
                                "theirs" => {
                                    guard.buffer.accept_block(target_block, BlockChoice::Theirs);
                                }
                                "both" => {
                                    guard.buffer.accept_block(target_block, BlockChoice::Both);
                                }
                                "smart" => {
                                    let _ = guard.buffer.smart_merge_block_at(target_block);
                                }
                                "undo" => {
                                    guard.buffer.undo();
                                }
                                "redo" => {
                                    guard.buffer.redo();
                                }
                                _ => {}
                            }
                            (
                                guard.buffer.merged_normalized.clone(),
                                guard.buffer.blocks().len(),
                                guard.buffer.is_dirty(),
                            )
                        };
                        {
                            let mut synced = synced_ref.lock().unwrap_or_else(|e| e.into_inner());
                            *synced = updated_text.clone();
                        }
                        editor.update(cx, |state, cx| {
                            state.set_value(updated_text, window, cx);
                        });
                        cx.update_entity(&ui_rev_entity, |r, cx| {
                            *r = r.wrapping_add(1);
                            cx.notify();
                        });
                        notify_conflict_changed(&session_id);
                        ctx_evt.emit(
                            "dirtyChange",
                            json!({ "dirty": dirty, "remainingBlocks": remaining }),
                        );
                    })
            };

        let viewport_w: f32 = window.viewport_size().width.into();
        let compact_mode = viewport_w > 0.0 && viewport_w < 920.0;
        let show_theirs_compact = *self
            .compact_show_theirs
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        let left_pane = render_virtual_readonly_pane(
            "conflict-ours-list",
            ui_text("当前版本 (Ours)", "Current (Ours)"),
            rgb(pal.accent),
            Arc::clone(&rows.ours),
            Arc::clone(&rows.ours_hl),
            self.ours_scroll.clone(),
            pane_hdr,
            border_col,
            fg,
            muted,
            ours_tint,
            mono_font.clone(),
            code_size,
            row_h,
        );
        let right_pane = render_virtual_readonly_pane(
            "conflict-theirs-list",
            ui_text("传入版本 (Theirs)", "Incoming (Theirs)"),
            rgb(pal.green),
            Arc::clone(&rows.theirs),
            Arc::clone(&rows.theirs_hl),
            self.theirs_scroll.clone(),
            pane_hdr,
            border_col,
            fg,
            muted,
            theirs_tint,
            mono_font.clone(),
            code_size,
            row_h,
        );

        let left_gutter = div()
            .w(px(44.0))
            .h_full()
            .bg(gutter_bg)
            .border_x_1()
            .border_color(border_col)
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.0))
            .when(blocks_count > 0, |d| {
                d.child(make_action_btn(
                    SharedString::from("conflict-accept-ours"),
                    ui_text("当前", "Ours"),
                    "ours",
                    active_block_idx,
                    Arc::clone(&session_arc),
                    self.session_id.clone(),
                    editor_entity.clone(),
                    Arc::clone(&self.last_synced_text),
                    ui_rev.clone(),
                    self.context.clone(),
                ))
                .child(make_action_btn(
                    SharedString::from("conflict-accept-both"),
                    ui_text("双方", "Both"),
                    "both",
                    active_block_idx,
                    Arc::clone(&session_arc),
                    self.session_id.clone(),
                    editor_entity.clone(),
                    Arc::clone(&self.last_synced_text),
                    ui_rev.clone(),
                    self.context.clone(),
                ))
            });

        let right_gutter = div()
            .w(px(44.0))
            .h_full()
            .bg(gutter_bg)
            .border_x_1()
            .border_color(border_col)
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.0))
            .when(blocks_count > 0, |d| {
                d.child(make_action_btn(
                    SharedString::from("conflict-accept-theirs"),
                    ui_text("传入", "Theirs"),
                    "theirs",
                    active_block_idx,
                    Arc::clone(&session_arc),
                    self.session_id.clone(),
                    editor_entity.clone(),
                    Arc::clone(&self.last_synced_text),
                    ui_rev.clone(),
                    self.context.clone(),
                ))
                .child(make_action_btn(
                    SharedString::from("conflict-smart-merge"),
                    ui_text("智能", "Auto"),
                    "smart",
                    active_block_idx,
                    Arc::clone(&session_arc),
                    self.session_id.clone(),
                    editor_entity.clone(),
                    Arc::clone(&self.last_synced_text),
                    ui_rev.clone(),
                    self.context.clone(),
                ))
            });

        let active_prev_ref = Arc::clone(&self.active_block);
        let ui_rev_prev = ui_rev.clone();
        let ours_scroll_prev = self.ours_scroll.clone();
        let theirs_scroll_prev = self.theirs_scroll.clone();
        let anchors_prev = Arc::clone(&rows.anchors);
        let ctx_prev = self.context.clone();

        let active_next_ref = Arc::clone(&self.active_block);
        let ui_rev_next = ui_rev.clone();
        let ours_scroll_next = self.ours_scroll.clone();
        let theirs_scroll_next = self.theirs_scroll.clone();
        let anchors_next = Arc::clone(&rows.anchors);
        let ctx_next = self.context.clone();

        let compact_toggle_ref = Arc::clone(&self.compact_show_theirs);
        let ui_rev_compact = ui_rev.clone();

        let header_title = if blocks_count > 0 {
            format!(
                "{} · #{active_block_idx}/{blocks_count} (L{active_line})",
                ui_text("合并结果", "Result")
            )
        } else {
            ui_text("合并结果 · 0 处冲突", "Result · 0 conflicts").to_owned()
        };

        let center_pane = div()
            .flex_1()
            .min_w(px(260.0))
            .h_full()
            .flex()
            .flex_col()
            .overflow_hidden()
            .child(
                div()
                    .h(px(36.0))
                    .px(px(10.0))
                    .bg(pane_hdr)
                    .border_b_1()
                    .border_color(border_col)
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap(px(6.0))
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(if blocks_count > 0 { accent } else { fg })
                            .child(SharedString::from(header_title)),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(4.0))
                            .when(compact_mode, |d| {
                                d.child(
                                    Button::new("conflict-compact-source")
                                        .xsmall()
                                        .ghost()
                                        .label(if show_theirs_compact {
                                            ui_text("显示当前", "Show Ours")
                                        } else {
                                            ui_text("显示传入", "Show Theirs")
                                        })
                                        .on_click(move |_, _, cx| {
                                            let mut flag = compact_toggle_ref
                                                .lock()
                                                .unwrap_or_else(|e| e.into_inner());
                                            *flag = !*flag;
                                            drop(flag);
                                            cx.update_entity(&ui_rev_compact, |r, cx| {
                                                *r = r.wrapping_add(1);
                                                cx.notify();
                                            });
                                        }),
                                )
                            })
                            .when(blocks_count > 1, |d| {
                                d.child(
                                    Button::new("conflict-prev-block")
                                        .xsmall()
                                        .ghost()
                                        .label(ui_text("上一处", "Prev"))
                                        .on_click(move |_, _, cx| {
                                            let next_idx = {
                                                let mut cur = active_prev_ref
                                                    .lock()
                                                    .unwrap_or_else(|e| e.into_inner());
                                                *cur =
                                                    if *cur <= 1 { blocks_count } else { *cur - 1 };
                                                *cur
                                            };
                                            if let Some((o_ln, t_ln)) =
                                                anchors_prev.get(next_idx.saturating_sub(1))
                                            {
                                                ours_scroll_prev
                                                    .scroll_to_item(*o_ln, ScrollStrategy::Center);
                                                theirs_scroll_prev
                                                    .scroll_to_item(*t_ln, ScrollStrategy::Center);
                                            }
                                            ctx_prev.emit(
                                                "activeBlockChange",
                                                json!({ "blockIndex": next_idx }),
                                            );
                                            cx.update_entity(&ui_rev_prev, |r, cx| {
                                                *r = r.wrapping_add(1);
                                                cx.notify();
                                            });
                                        }),
                                )
                                .child(
                                    Button::new("conflict-next-block")
                                        .xsmall()
                                        .ghost()
                                        .label(ui_text("下一处", "Next"))
                                        .on_click(move |_, _, cx| {
                                            let next_idx = {
                                                let mut cur = active_next_ref
                                                    .lock()
                                                    .unwrap_or_else(|e| e.into_inner());
                                                *cur =
                                                    if *cur >= blocks_count { 1 } else { *cur + 1 };
                                                *cur
                                            };
                                            if let Some((o_ln, t_ln)) =
                                                anchors_next.get(next_idx.saturating_sub(1))
                                            {
                                                ours_scroll_next
                                                    .scroll_to_item(*o_ln, ScrollStrategy::Center);
                                                theirs_scroll_next
                                                    .scroll_to_item(*t_ln, ScrollStrategy::Center);
                                            }
                                            ctx_next.emit(
                                                "activeBlockChange",
                                                json!({ "blockIndex": next_idx }),
                                            );
                                            cx.update_entity(&ui_rev_next, |r, cx| {
                                                *r = r.wrapping_add(1);
                                                cx.notify();
                                            });
                                        }),
                                )
                            })
                            .when(can_undo, |d| {
                                d.child(make_action_btn(
                                    SharedString::from("conflict-undo"),
                                    ui_text("撤销", "Undo"),
                                    "undo",
                                    active_block_idx,
                                    Arc::clone(&session_arc),
                                    self.session_id.clone(),
                                    editor_entity.clone(),
                                    Arc::clone(&self.last_synced_text),
                                    ui_rev.clone(),
                                    self.context.clone(),
                                ))
                            })
                            .when(can_redo, |d| {
                                d.child(make_action_btn(
                                    SharedString::from("conflict-redo"),
                                    ui_text("重做", "Redo"),
                                    "redo",
                                    active_block_idx,
                                    Arc::clone(&session_arc),
                                    self.session_id.clone(),
                                    editor_entity.clone(),
                                    Arc::clone(&self.last_synced_text),
                                    ui_rev.clone(),
                                    self.context.clone(),
                                ))
                            }),
                    ),
            )
            .child(
                div()
                    .flex_1()
                    .size_full()
                    .bg(rgb(pal.surface))
                    .text_color(fg)
                    .font_family(mono_font.clone())
                    .text_size(px(code_size))
                    .p(px(4.0))
                    .child(
                        Editor::new(&editor_entity)
                            .h_full()
                            .w_full()
                            .appearance(false),
                    ),
            );

        let mut root = div()
            .id("native-conflict-root")
            .track_focus(&focus)
            .size_full()
            .bg(bg)
            .flex()
            .flex_row()
            .overflow_hidden();

        if compact_mode {
            if show_theirs_compact {
                root = root
                    .child(center_pane)
                    .child(right_gutter)
                    .child(right_pane);
            } else {
                root = root.child(left_pane).child(left_gutter).child(center_pane);
            }
        } else {
            root = root
                .child(left_pane)
                .child(left_gutter)
                .child(center_pane)
                .child(right_gutter)
                .child(right_pane);
        }

        Some(root.into_any_element())
    }
}

#[allow(clippy::too_many_arguments)]
fn render_virtual_readonly_pane(
    list_id: &'static str,
    title: &'static str,
    dot_color: gpui_kit::Rgba,
    lines: Arc<Vec<SharedString>>,
    highlights: Arc<HashSet<usize>>,
    scroll_handle: ListScroll,
    hdr_bg: gpui_kit::Rgba,
    border_col: gpui_kit::Rgba,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
    accent_tint: gpui_kit::Rgba,
    mono_font: SharedString,
    code_size: f32,
    row_h: f32,
) -> gpui_kit::Div {
    let line_count = lines.len();
    let list = uniform_list(list_id, line_count, move |range, _, _| {
        range
            .map(|idx| {
                let is_changed = highlights.contains(&idx);
                div()
                    .h(px(row_h))
                    .w_full()
                    .px(px(6.0))
                    .bg(if is_changed {
                        accent_tint
                    } else {
                        rgba(0x00000000)
                    })
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.0))
                    .overflow_hidden()
                    .child(
                        div()
                            .w(px(32.0))
                            .text_color(muted)
                            .child(SharedString::from(format!("{:>4}", idx + 1))),
                    )
                    .child(
                        div()
                            .flex_1()
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_color(fg)
                            .child(lines[idx].clone()),
                    )
                    .into_any_element()
            })
            .collect()
    })
    .size_full();
    let list = scroll_handle.track(list, crate::is_overlay_active_for("conflict"));

    div()
        .flex_1()
        .min_w(px(160.0))
        .h_full()
        .flex()
        .flex_col()
        .overflow_hidden()
        .child(
            div()
                .h(px(36.0))
                .px(px(10.0))
                .bg(hdr_bg)
                .border_b_1()
                .border_color(border_col)
                .flex()
                .flex_row()
                .items_center()
                .gap(px(7.0))
                .text_size(px(12.0))
                .text_color(fg)
                .child(
                    div()
                        .w(px(7.0))
                        .h(px(7.0))
                        .rounded(px(4.0))
                        .bg(dot_color)
                        .flex_shrink_0(),
                )
                .child(title),
        )
        .child(
            div()
                .flex_1()
                .size_full()
                .font_family(mono_font)
                .text_size(px(code_size))
                .child(list),
        )
}
