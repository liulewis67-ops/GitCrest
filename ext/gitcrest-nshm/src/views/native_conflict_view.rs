use std::sync::Arc;

use gitcrest_core::layout::BlockChoice;
use gpui_kit::{
    AnyElement, App, AppContext, Entity, FocusHandle, InteractiveElement, IntoElement, MouseButton,
    ParentElement, SharedString, Styled, Subscription, Window,
    component::{
        ActiveTheme, Sizable,
        button::{Button, ButtonVariants},
        input::{Editor, EditorState, InputEvent},
    },
    div, prelude::FluentBuilder, px, rgb, rgba,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{bridge::notify_conflict_changed, sessions::SESSIONS};

pub const NAME: &str = "gitcrest.conflictView";

pub struct NativeConflictView {
    context: ComponentContext,
    session_id: String,
    synced_revision: u64,
    merged_input: Option<Entity<EditorState>>,
    _input_sub: Option<Subscription>,
    last_synced_text: String,
    focus: Option<FocusHandle>,
}

impl NativeConflictView {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            session_id: String::new(),
            synced_revision: 0,
            merged_input: None,
            _input_sub: None,
            last_synced_text: String::new(),
            focus: None,
        })
    }

    fn ensure_editor(&mut self, window: &mut Window, cx: &mut App, initial_text: &str) {
        if let Some(ref input) = self.merged_input {
            if self.last_synced_text != initial_text {
                let text = initial_text.to_owned();
                input.update(cx, |state, cx| {
                    state.set_value(text.clone(), window, cx);
                });
                self.last_synced_text = text;
            }
            return;
        }
        let initial = initial_text.to_owned();
        let input = cx.new(|cx| {
            EditorState::new(window, cx)
                .line_number(true)
                .default_value(initial.clone())
        });
        let session_id = self.session_id.clone();
        let context = self.context.clone();
        let sub = cx.subscribe(&input, move |state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let text = state.read(cx).value().to_string();
                if let Some(arc) = SESSIONS.get_conflict(&session_id) {
                    let (blocks, dirty) = {
                        let mut guard = arc.write().unwrap();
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
        self.last_synced_text = initial;
        self.merged_input = Some(input);
        self._input_sub = Some(sub);
    }
}

impl NativeComponent for NativeConflictView {
    fn takes_pointer(&self) -> bool {
        !crate::is_overlay_active()
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "sessionId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.session_id {
                    self.session_id = next;
                    self.merged_input = None;
                    self._input_sub = None;
                    self.last_synced_text.clear();
                }
            }
            "revision" => {
                self.synced_revision = value.and_then(Value::as_u64).unwrap_or(0);
            }
            _ => {}
        }
    }

    fn render(&mut self, window: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let is_dark = cx.theme().is_dark();
        let bg = if is_dark { rgb(0x171b21) } else { rgb(0xf1f3f5) };
        let pane_hdr = if is_dark { rgb(0x1d232b) } else { rgb(0xfafbfc) };
        let gutter_bg = if is_dark { rgb(0x20262e) } else { rgb(0xf4f6f8) };
        let border_col = if is_dark { rgb(0x333b46) } else { rgb(0xdfe4e9) };
        let fg = if is_dark { rgb(0xe6eaf0) } else { rgb(0x1d2732) };
        let muted = if is_dark { rgb(0x8693a2) } else { rgb(0x646f7d) };
        let ours_tint = if is_dark { rgba(0x6db6d820) } else { rgba(0x147ba516) };
        let theirs_tint = if is_dark { rgba(0x8fcba020) } else { rgba(0x287b4616) };

        let Some(session_arc) = SESSIONS.get_conflict(&self.session_id) else {
            return Some(
                div()
                    .id("native-conflict-empty")
                    .size_full()
                    .bg(bg)
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child("No active conflict session")
                    .into_any_element(),
            );
        };

        let (ours_lines, theirs_lines, merged_text, blocks_count, can_undo, can_redo) = {
            let guard = session_arc.read().unwrap();
            (
                guard
                    .buffer
                    .ours_normalized
                    .lines()
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
                guard
                    .buffer
                    .theirs_normalized
                    .lines()
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
                guard.buffer.merged_normalized.clone(),
                guard.buffer.blocks().len(),
                guard.buffer.can_undo(),
                guard.buffer.can_redo(),
            )
        };

        self.ensure_editor(window, cx, &merged_text);
        let editor_entity = self.merged_input.clone().unwrap();

        let make_action_btn = |id: &'static str,
                               label: &'static str,
                               action: &'static str,
                               session: Arc<std::sync::RwLock<crate::sessions::ConflictSessionData>>,
                               session_id: String,
                               editor: Entity<EditorState>,
                               ctx_evt: ComponentContext| {
            Button::new(id)
                .xsmall()
                .ghost()
                .label(label)
                .on_click(move |_, window, cx| {
                    let (updated_text, remaining, dirty) = {
                        let mut guard = session.write().unwrap();
                        match action {
                            "ours" => {
                                guard.buffer.accept_block(1, BlockChoice::Ours);
                            }
                            "theirs" => {
                                guard.buffer.accept_block(1, BlockChoice::Theirs);
                            }
                            "smart" => {
                                let _ = guard.buffer.smart_merge_block_at(1);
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
                    editor.update(cx, |state, cx| {
                        state.set_value(updated_text, window, cx);
                    });
                    notify_conflict_changed(&session_id);
                    ctx_evt.emit(
                        "dirtyChange",
                        json!({ "dirty": dirty, "remainingBlocks": remaining }),
                    );
                })
        };

        let left_pane = render_readonly_pane("Current version (Ours)", &ours_lines, pane_hdr, border_col, fg, muted, ours_tint);
        let right_pane = render_readonly_pane("Incoming version (Theirs)", &theirs_lines, pane_hdr, border_col, fg, muted, theirs_tint);

        let left_gutter = div()
            .w(px(40.0))
            .h_full()
            .bg(gutter_bg)
            .border_r_1()
            .border_color(border_col)
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.0))
            .child(make_action_btn(
                "conflict-accept-ours",
                "»",
                "ours",
                Arc::clone(&session_arc),
                self.session_id.clone(),
                editor_entity.clone(),
                self.context.clone(),
            ));

        let right_gutter = div()
            .w(px(40.0))
            .h_full()
            .bg(gutter_bg)
            .border_l_1()
            .border_color(border_col)
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.0))
            .child(make_action_btn(
                "conflict-accept-theirs",
                "«",
                "theirs",
                Arc::clone(&session_arc),
                self.session_id.clone(),
                editor_entity.clone(),
                self.context.clone(),
            ))
            .child(make_action_btn(
                "conflict-smart-merge",
                "⚡",
                "smart",
                Arc::clone(&session_arc),
                self.session_id.clone(),
                editor_entity.clone(),
                self.context.clone(),
            ));

        let center_pane = div()
            .flex_1()
            .h_full()
            .flex()
            .flex_col()
            .overflow_hidden()
            .child(
                div()
                    .h(px(28.0))
                    .px(px(10.0))
                    .bg(pane_hdr)
                    .border_b_1()
                    .border_color(border_col)
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(fg)
                            .child(SharedString::from(format!(
                                "Result · {blocks_count} conflict(s)"
                            ))),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap(px(4.0))
                            .when(can_undo, |d| {
                                d.child(make_action_btn(
                                    "conflict-undo",
                                    "Undo",
                                    "undo",
                                    Arc::clone(&session_arc),
                                    self.session_id.clone(),
                                    editor_entity.clone(),
                                    self.context.clone(),
                                ))
                            })
                            .when(can_redo, |d| {
                                d.child(make_action_btn(
                                    "conflict-redo",
                                    "Redo",
                                    "redo",
                                    Arc::clone(&session_arc),
                                    self.session_id.clone(),
                                    editor_entity.clone(),
                                    self.context.clone(),
                                ))
                            }),
                    ),
            )
            .child(
                div()
                    .flex_1()
                    .size_full()
                    .p(px(4.0))
                    .child(Editor::new(&editor_entity).h_full().w_full().appearance(false)),
            );

        Some(
            div()
                .id("native-conflict-root")
                .track_focus(&focus)
                .size_full()
                .bg(bg)
                .flex()
                .flex_row()
                .overflow_hidden()
                .on_mouse_down(MouseButton::Left, move |_, window, cx| {
                    window.focus(&focus, cx);
                })
                .child(left_pane)
                .child(left_gutter)
                .child(center_pane)
                .child(right_gutter)
                .child(right_pane)
                .into_any_element(),
        )
    }
}

fn render_readonly_pane(
    title: &'static str,
    lines: &[String],
    hdr_bg: gpui_kit::Rgba,
    border_col: gpui_kit::Rgba,
    fg: gpui_kit::Rgba,
    muted: gpui_kit::Rgba,
    accent_tint: gpui_kit::Rgba,
) -> gpui_kit::Div {
    let mut body = div()
        .flex_1()
        .w_full()
        .overflow_hidden()
        .font_family("Consolas")
        .text_size(px(12.0))
        .py(px(4.0));

    for (idx, line) in lines.iter().enumerate() {
        let is_changed = line.contains("fps_cap") || line.contains("syntax_engine");
        body = body.child(
            div()
                .h(px(20.0))
                .w_full()
                .px(px(6.0))
                .bg(if is_changed { accent_tint } else { rgba(0x00000000) })
                .flex()
                .flex_row()
                .items_center()
                .gap(px(8.0))
                .overflow_hidden()
                .child(
                    div()
                        .w(px(26.0))
                        .text_color(muted)
                        .child(SharedString::from(format!("{:>3}", idx + 1))),
                )
                .child(
                    div()
                        .flex_1()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_color(fg)
                        .child(SharedString::from(line.clone())),
                ),
        );
    }

    div()
        .w(px(300.0))
        .h_full()
        .border_x_1()
        .border_color(border_col)
        .flex()
        .flex_col()
        .overflow_hidden()
        .child(
            div()
                .h(px(28.0))
                .px(px(10.0))
                .bg(hdr_bg)
                .border_b_1()
                .border_color(border_col)
                .flex()
                .items_center()
                .text_xs()
                .text_color(muted)
                .child(title),
        )
        .child(body)
}
