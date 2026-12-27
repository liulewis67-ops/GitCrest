use std::{cell::Cell, rc::Rc, sync::Arc};

use gpui_kit::{
    AnyElement, App, AppContext, Bounds, Entity, FocusHandle, InteractiveElement, IntoElement,
    KeyDownEvent, MouseButton, ParentElement, PathBuilder, Pixels, ScrollStrategy, SharedString,
    Styled, UniformListScrollHandle, Window, canvas, div, fill, point, px, rgb, rgba, size,
    uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    sessions::SESSIONS,
    theme::{NativeThemePalette, current_code_font_family, current_palette, ui_text},
};

pub const NAME: &str = "gitcrest.commitGraph";

const LANE_SPACING: f32 = 15.0;
const LANE_OFFSET_X: f32 = 16.0;

pub struct NativeCommitGraph {
    context: ComponentContext,
    graph_id: String,
    selected_oid: String,
    scroll_handle: UniformListScrollHandle,
    focus: Option<FocusHandle>,
    state_entity: Option<Entity<u64>>,
    placed_bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
}

impl NativeCommitGraph {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            graph_id: String::new(),
            selected_oid: String::new(),
            scroll_handle: UniformListScrollHandle::new(),
            focus: None,
            state_entity: None,
            placed_bounds: Rc::new(Cell::new(None)),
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

impl NativeComponent for NativeCommitGraph {
    fn placed(&mut self, bounds: Option<Bounds<Pixels>>) {
        self.placed_bounds.set(bounds);
    }

    fn takes_pointer(&self) -> bool {
        !crate::is_overlay_active()
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, cx: &mut App) {
        match name {
            "graphId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.graph_id {
                    self.graph_id = next;
                    self.bump_state(cx);
                }
            }
            "selectedOid" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.selected_oid {
                    self.selected_oid = next.clone();
                    if !next.is_empty()
                        && let Some(graph) = SESSIONS.get_graph(&self.graph_id)
                        && let Some(target_row) = graph.nodes.iter().position(|n| n.oid == next)
                    {
                        self.scroll_handle
                            .scroll_to_item(target_row, ScrollStrategy::Nearest);
                    }
                    self.bump_state(cx);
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
        let lane_palette = pal.effective_lanes();
        let row_height = pal.graph_row_height;
        let bg = rgb(pal.surface);
        let fg = rgb(pal.text);
        let secondary = rgb(pal.text_secondary);
        let muted = rgb(pal.text_muted);
        let hover_bg = NativeThemePalette::with_alpha(
            pal.surface_raised,
            if pal.is_dark { 0x9c } else { 0xcc },
        );
        let sel_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x26 } else { 0x1a });
        let sel_bar = rgb(pal.accent);
        let head_halo =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x38 } else { 0x28 });
        let badge_bg = rgb(pal.surface_raised);
        let badge_border =
            NativeThemePalette::with_alpha(pal.line_strong, if pal.is_dark { 0x99 } else { 0xaa });
        let remote_badge_bg = rgb(pal.surface_soft);
        let remote_badge_border = rgba(0x00000000);
        let accent_strong = rgb(pal.accent_strong);
        let head_badge_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x28 } else { 0x18 });
        let head_badge_border =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x60 } else { 0x48 });
        let tag_badge_bg =
            NativeThemePalette::with_alpha(pal.amber, if pal.is_dark { 0x20 } else { 0x16 });
        let tag_badge_border =
            NativeThemePalette::with_alpha(pal.amber, if pal.is_dark { 0x52 } else { 0x42 });
        let amber = rgb(pal.amber);
        let subject_size = pal.ui_font_size.clamp(12.0, 16.0);
        let meta_size = (pal.ui_font_size - 1.0).clamp(12.0, 15.0);
        let badge_radius = (4.0 * pal.radius_scale).round().clamp(0.0, 8.0);
        let mono_font = SharedString::from(current_code_font_family());

        let Some(graph) = SESSIONS.get_graph(&self.graph_id) else {
            return Some(
                div()
                    .id("native-graph-empty")
                    .size_full()
                    .bg(bg)
                    .text_size(px(subject_size))
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(ui_text("尚未加载提交图", "No commit graph loaded"))
                    .into_any_element(),
            );
        };

        let row_count = graph.nodes.len();
        let selected_oid = self.selected_oid.clone();
        let context = self.context.clone();
        let graph_for_list = Arc::clone(&graph);
        let placed_bounds = Rc::clone(&self.placed_bounds);
        let focus_for_click = focus.clone();

        let mut list = uniform_list(
            "gitcrest-native-commit-graph",
            row_count,
            move |range, _, cx| {
                // Track entity dependency so gpui-fast list layers invalidate rows on graph/selection changes.
                let _rev = *state_entity.read(cx);
                range
                    .map(|row| {
                        let node = &graph_for_list.nodes[row];
                        let own_lane = graph_for_list.layout.own_lane(row);
                        let text_lane = graph_for_list
                            .layout
                            .text_lane_by_row
                            .get(row)
                            .copied()
                            .unwrap_or(own_lane);
                        let lane_width =
                            ((text_lane + 1) as f32 * LANE_SPACING + LANE_OFFSET_X + 8.0)
                                .clamp(32.0, 260.0);
                        let visible_edges = graph_for_list.layout.query_visible_edges(row, row);
                        let is_selected = node.oid == selected_oid;
                        let is_merge = node.is_merge;
                        let is_head = node.is_head;
                        let dot_bg = bg;

                        // GPU-native lane lines + Bezier curves + commit node circle.
                        let lane_canvas = canvas(
                            |_, _, _| (),
                            move |bounds: Bounds<Pixels>,
                                  (),
                                  window: &mut Window,
                                  _cx: &mut App| {
                                let origin_x: f32 = bounds.origin.x.into();
                                let origin_y: f32 = bounds.origin.y.into();
                                let mid_y = origin_y + row_height * 0.5;
                                let bot_y = origin_y + row_height;

                                for edge in &visible_edges {
                                    let color_hex = lane_palette[edge.to_lane % lane_palette.len()];
                                    let stroke_color = rgb(color_hex);
                                    let from_x = origin_x
                                        + LANE_OFFSET_X
                                        + edge.from_lane as f32 * LANE_SPACING;
                                    let to_x = origin_x
                                        + LANE_OFFSET_X
                                        + edge.to_lane as f32 * LANE_SPACING;

                                    let mut path = PathBuilder::stroke(px(1.85));
                                    if edge.from == row && edge.to == row {
                                        continue;
                                    } else if edge.from == row {
                                        // Edge starts at this commit's center and curves downward.
                                        path.move_to(point(px(from_x), px(mid_y)));
                                        if edge.from_lane == edge.to_lane {
                                            path.line_to(point(px(to_x), px(bot_y)));
                                        } else {
                                            path.cubic_bezier_to(
                                                point(px(to_x), px(bot_y)),
                                                point(px(from_x), px(mid_y + row_height * 0.45)),
                                                point(px(to_x), px(mid_y + row_height * 0.15)),
                                            );
                                        }
                                    } else if edge.to == row {
                                        // Edge arrives at this commit's center from above.
                                        path.move_to(point(px(to_x), px(origin_y)));
                                        path.line_to(point(px(to_x), px(mid_y)));
                                    } else {
                                        // Vertical pass-through lane across this row.
                                        path.move_to(point(px(to_x), px(origin_y)));
                                        path.line_to(point(px(to_x), px(bot_y)));
                                    }
                                    if let Ok(built) = path.build() {
                                        window.paint_path(built, stroke_color);
                                    }
                                }

                                // Commit dot matching v0.1.13 `.commitGraphNode`:
                                // hollow ringed circle for normal commits, solid circle with canvas halo for merge,
                                // soft accent halo for HEAD.
                                let cx_pos =
                                    origin_x + LANE_OFFSET_X + own_lane as f32 * LANE_SPACING;
                                let dot_color = rgb(lane_palette[own_lane % lane_palette.len()]);
                                if is_head {
                                    let halo = 8.0;
                                    window.paint_quad(
                                        fill(
                                            Bounds::new(
                                                point(px(cx_pos - halo), px(mid_y - halo)),
                                                size(px(halo * 2.0), px(halo * 2.0)),
                                            ),
                                            head_halo,
                                        )
                                        .corner_radii(px(halo)),
                                    );
                                }
                                let outer = if is_head { 5.25 } else { 4.75 };
                                window.paint_quad(
                                    fill(
                                        Bounds::new(
                                            point(px(cx_pos - outer), px(mid_y - outer)),
                                            size(px(outer * 2.0), px(outer * 2.0)),
                                        ),
                                        if is_merge { amber } else { dot_color },
                                    )
                                    .corner_radii(px(outer)),
                                );
                                if !is_merge {
                                    let inner = 2.6;
                                    window.paint_quad(
                                        fill(
                                            Bounds::new(
                                                point(px(cx_pos - inner), px(mid_y - inner)),
                                                size(px(inner * 2.0), px(inner * 2.0)),
                                            ),
                                            dot_bg,
                                        )
                                        .corner_radii(px(inner)),
                                    );
                                }
                            },
                        )
                        .w(px(lane_width))
                        .h_full();

                        let oid_click = node.oid.clone();
                        let subject_click = node.subject.clone();
                        let parents_click = node.parents.clone();
                        let ctx_click = context.clone();
                        let graph_click = Arc::clone(&graph_for_list);
                        let focus_click = focus_for_click.clone();

                        let oid_ctx = node.oid.clone();
                        let subject_ctx = node.subject.clone();
                        let parents_ctx = node.parents.clone();
                        let ctx_right = context.clone();
                        let graph_right = Arc::clone(&graph_for_list);
                        let placed_right = Rc::clone(&placed_bounds);

                        let meta_color = if is_selected { secondary } else { muted };
                        let mut row_div =
                            div()
                                .id(("graph-row", row))
                                .h(px(row_height))
                                .w_full()
                                .bg(if is_selected {
                                    sel_bg
                                } else {
                                    rgba(0x00000000)
                                })
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap(px(8.0))
                                .pr(px(14.0))
                                .hover(move |s| s.bg(if is_selected { sel_bg } else { hover_bg }))
                                .cursor_pointer()
                                .on_mouse_down(MouseButton::Left, move |_, window, cx| {
                                    if crate::is_overlay_active() {
                                        return;
                                    }
                                    window.focus(&focus_click, cx);
                                    cx.stop_propagation();
                                    let child_oids: Vec<String> = graph_click
                                        .nodes
                                        .iter()
                                        .filter(|n| n.parents.iter().any(|p| p == &oid_click))
                                        .map(|n| n.oid.clone())
                                        .collect();
                                    ctx_click.emit(
                                        "selectCommit",
                                        json!({
                                            "oid": oid_click,
                                            "row": row,
                                            "subject": subject_click,
                                            "parentOids": parents_click,
                                            "childOids": child_oids,
                                        }),
                                    );
                                })
                                .on_mouse_down(MouseButton::Right, move |event, window, cx| {
                                    if crate::is_overlay_active() {
                                        return;
                                    }
                                    cx.stop_propagation();
                                    let child_oids: Vec<String> = graph_right
                                        .nodes
                                        .iter()
                                        .filter(|n| n.parents.iter().any(|p| p == &oid_ctx))
                                        .map(|n| n.oid.clone())
                                        .collect();
                                    let first_parent_parents: Option<Vec<String>> =
                                        if parents_ctx.len() == 1 {
                                            graph_right
                                                .nodes
                                                .iter()
                                                .find(|n| n.oid == parents_ctx[0])
                                                .map(|n| n.parents.clone())
                                        } else {
                                            None
                                        };
                                    let win_x = f32::from(event.position.x);
                                    let win_y = f32::from(event.position.y);
                                    let vp = window.viewport_size();
                                    let win_w = f32::from(vp.width).max(0.0);
                                    let win_h = f32::from(vp.height).max(0.0);
                                    let (local_x, local_y, vw, vh) =
                                        if let Some(b) = placed_right.get() {
                                            (
                                                (win_x - f32::from(b.origin.x)).max(0.0),
                                                (win_y - f32::from(b.origin.y)).max(0.0),
                                                f32::from(b.size.width).max(0.0),
                                                f32::from(b.size.height).max(0.0),
                                            )
                                        } else {
                                            (win_x, win_y, win_w, win_h)
                                        };
                                    ctx_right.emit(
                                        "contextCommit",
                                        json!({
                                            "oid": oid_ctx,
                                            "row": row,
                                            "subject": subject_ctx,
                                            "x": local_x,
                                            "y": local_y,
                                            "viewportWidth": vw,
                                            "viewportHeight": vh,
                                            "windowX": win_x,
                                            "windowY": win_y,
                                            "windowWidth": win_w,
                                            "windowHeight": win_h,
                                            "parentOids": parents_ctx,
                                            "childOids": child_oids,
                                            "firstParentParentOids": first_parent_parents,
                                        }),
                                    );
                                })
                                .child(div().w(px(2.5)).h_full().flex_shrink_0().bg(
                                    if is_selected {
                                        sel_bar
                                    } else {
                                        rgba(0x00000000)
                                    },
                                ))
                                .child(lane_canvas);

                        for r in &node.refs {
                            let is_head_ref =
                                r.starts_with("HEAD") || (node.is_head && !r.contains('/'));
                            let is_tag_ref = r.starts_with("tag:");
                            let is_remote_ref = r.contains('/');
                            let (b_bg, b_border, b_fg) = if is_head_ref {
                                (head_badge_bg, head_badge_border, accent_strong)
                            } else if is_tag_ref {
                                (tag_badge_bg, tag_badge_border, amber)
                            } else if is_remote_ref {
                                (remote_badge_bg, remote_badge_border, secondary)
                            } else {
                                (badge_bg, badge_border, fg)
                            };
                            row_div = row_div.child(
                                div()
                                    .px(px(6.0))
                                    .py(px(1.5))
                                    .rounded(px(badge_radius))
                                    .border_1()
                                    .border_color(b_border)
                                    .bg(b_bg)
                                    .text_size(px(meta_size))
                                    .text_color(b_fg)
                                    .child(SharedString::from(r.clone())),
                            );
                        }

                        row_div
                            .child(
                                div()
                                    .flex_1()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_size(px(subject_size))
                                    .text_color(fg)
                                    .child(SharedString::from(node.subject.clone())),
                            )
                            .child(
                                div()
                                    .w(px(108.0))
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_size(px(meta_size))
                                    .text_color(meta_color)
                                    .child(SharedString::from(node.author.clone())),
                            )
                            .child(
                                div()
                                    .w(px(72.0))
                                    .flex()
                                    .justify_end()
                                    .text_size(px(meta_size))
                                    .text_color(meta_color)
                                    .child(SharedString::from(node.time_ago.clone())),
                            )
                            .child(
                                div()
                                    .w(px(64.0))
                                    .flex()
                                    .justify_end()
                                    .font_family(mono_font.clone())
                                    .text_size(px(meta_size))
                                    .text_color(meta_color)
                                    .child(SharedString::from(node.short_oid.clone())),
                            )
                            .into_any_element()
                    })
                    .collect()
            },
        )
        .size_full()
        .track_scroll(&self.scroll_handle);
        if crate::is_overlay_active() {
            list = list.overflow_y_hidden();
        }

        let graph_for_keys = Arc::clone(&graph);
        let selected_for_keys = self.selected_oid.clone();
        let ctx_for_keys = self.context.clone();
        let scroll_for_keys = self.scroll_handle.clone();

        Some(
            div()
                .id("native-graph-root")
                .track_focus(&focus)
                .on_key_down(move |event: &KeyDownEvent, _window, cx| {
                    if crate::is_overlay_active() {
                        return;
                    }
                    let mods = &event.keystroke.modifiers;
                    if mods.control || mods.platform || mods.alt {
                        return;
                    }
                    let total = graph_for_keys.nodes.len();
                    if total == 0 {
                        return;
                    }
                    let current_idx = graph_for_keys
                        .nodes
                        .iter()
                        .position(|n| n.oid == selected_for_keys);
                    let next_idx = match event.keystroke.key.as_str() {
                        "down" => Some(current_idx.map_or(0, |i| (i + 1).min(total - 1))),
                        "up" => Some(current_idx.map_or(0, |i| i.saturating_sub(1))),
                        "home" => Some(0),
                        "end" => Some(total - 1),
                        "pagedown" => Some(current_idx.map_or(0, |i| (i + 10).min(total - 1))),
                        "pageup" => Some(current_idx.map_or(0, |i| i.saturating_sub(10))),
                        _ => None,
                    };
                    let Some(row) = next_idx else {
                        return;
                    };
                    if Some(row) == current_idx {
                        return;
                    }
                    cx.stop_propagation();
                    scroll_for_keys.scroll_to_item(row, ScrollStrategy::Nearest);
                    let node = &graph_for_keys.nodes[row];
                    let child_oids: Vec<String> = graph_for_keys
                        .nodes
                        .iter()
                        .filter(|n| n.parents.iter().any(|p| p == &node.oid))
                        .map(|n| n.oid.clone())
                        .collect();
                    ctx_for_keys.emit(
                        "selectCommit",
                        json!({
                            "oid": node.oid,
                            "row": row,
                            "subject": node.subject,
                            "parentOids": node.parents,
                            "childOids": child_oids,
                        }),
                    );
                })
                .size_full()
                .bg(bg)
                .child(list)
                .into_any_element(),
        )
    }
}
