use std::sync::Arc;

use gpui_kit::{
    AnyElement, App, Bounds, FocusHandle, InteractiveElement, IntoElement, MouseButton,
    ParentElement, PathBuilder, Pixels, SharedString, Styled,
    UniformListScrollHandle, Window, canvas, div, fill, point, px, rgb,
    rgba, size, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    sessions::SESSIONS,
    theme::{NativeThemePalette, current_palette},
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
}

impl NativeCommitGraph {
    pub fn make(context: ComponentContext) -> Box<dyn NativeComponent> {
        Box::new(Self {
            context,
            graph_id: String::new(),
            selected_oid: String::new(),
            scroll_handle: UniformListScrollHandle::new(),
            focus: None,
        })
    }
}

impl NativeComponent for NativeCommitGraph {
    fn takes_pointer(&self) -> bool {
        false
    }

    fn focus_handle(&self) -> Option<FocusHandle> {
        self.focus.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "graphId" => {
                self.graph_id = value.and_then(Value::as_str).unwrap_or("").to_owned();
            }
            "selectedOid" => {
                self.selected_oid = value.and_then(Value::as_str).unwrap_or("").to_owned();
            }
            _ => {}
        }
    }

    fn render(&mut self, _: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let pal = current_palette();
        let lane_palette = pal.effective_lanes();
        let row_height = pal.graph_row_height;
        let bg = rgb(pal.canvas);
        let fg = rgb(pal.text);
        let secondary = rgb(pal.text_secondary);
        let muted = rgb(pal.text_muted);
        let row_line = NativeThemePalette::with_alpha(pal.line, if pal.is_dark { 0xb5 } else { 0xcc });
        let hover_bg = NativeThemePalette::with_alpha(pal.surface_raised, if pal.is_dark { 0xb8 } else { 0xcc });
        let sel_bg = NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x22 } else { 0x18 });
        let badge_bg = rgb(pal.surface_raised);
        let badge_border = rgb(pal.line_strong);
        let accent_strong = rgb(pal.accent_strong);
        let head_badge_bg = NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x2c } else { 0x1a });
        let head_badge_border = rgb(pal.accent);
        let amber = rgb(pal.amber);

        let Some(graph) = SESSIONS.get_graph(&self.graph_id) else {
            return Some(
                div()
                    .id("native-graph-empty")
                    .size_full()
                    .bg(bg)
                    .text_color(muted)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child("No commit graph loaded")
                    .into_any_element(),
            );
        };

        let row_count = graph.nodes.len();
        let selected_oid = self.selected_oid.clone();
        let overlay_active = crate::is_overlay_active();
        let context = self.context.clone();
        let graph_for_list = Arc::clone(&graph);

        let list = uniform_list("gitcrest-native-commit-graph", row_count, move |range, _, _| {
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
                    let lane_width = ((text_lane + 1) as f32 * LANE_SPACING + LANE_OFFSET_X + 8.0)
                        .clamp(32.0, 260.0);
                    let visible_edges = graph_for_list.layout.query_visible_edges(row, row);
                    let is_selected = node.oid == selected_oid;
                    let is_merge = node.is_merge;
                    let is_head = node.is_head;
                    let dot_bg = bg;

                    // GPU-native lane lines + Bezier curves + commit node circle.
                    let lane_canvas = canvas(
                        |_, _, _| (),
                        move |bounds: Bounds<Pixels>, (), window: &mut Window, _cx: &mut App| {
                            let origin_x: f32 = bounds.origin.x.into();
                            let origin_y: f32 = bounds.origin.y.into();
                            let mid_y = origin_y + row_height * 0.5;
                            let bot_y = origin_y + row_height;

                            for edge in &visible_edges {
                                let color_hex = lane_palette[edge.to_lane % lane_palette.len()];
                                let stroke_color = rgb(color_hex);
                                let from_x = origin_x + LANE_OFFSET_X + edge.from_lane as f32 * LANE_SPACING;
                                let to_x = origin_x + LANE_OFFSET_X + edge.to_lane as f32 * LANE_SPACING;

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
                            let cx_pos = origin_x + LANE_OFFSET_X + own_lane as f32 * LANE_SPACING;
                            let dot_color = rgb(lane_palette[own_lane % lane_palette.len()]);
                            if is_head {
                                let halo = 7.5;
                                window.paint_quad(
                                    fill(
                                        Bounds::new(
                                            point(px(cx_pos - halo), px(mid_y - halo)),
                                            size(px(halo * 2.0), px(halo * 2.0)),
                                        ),
                                        head_badge_bg,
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
                    let ctx_click = context.clone();
                    let oid_ctx = node.oid.clone();
                    let subject_ctx = node.subject.clone();
                    let ctx_right = context.clone();

                    let meta_color = if is_selected { secondary } else { muted };
                    let mut row_div = div()
                        .id(("graph-row", row))
                        .h(px(row_height))
                        .w_full()
                        .bg(if is_selected { sel_bg } else { rgba(0x00000000) })
                        .border_b_1()
                        .border_color(row_line)
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(8.0))
                        .pr(px(12.0));
                    if !overlay_active {
                        row_div = row_div
                            .hover(move |s| s.bg(if is_selected { sel_bg } else { hover_bg }))
                            .cursor_pointer()
                            .on_mouse_down(MouseButton::Left, move |_, _, _| {
                                ctx_click.emit(
                                    "selectCommit",
                                    json!({ "oid": oid_click, "row": row, "subject": subject_click }),
                                );
                            })
                            .on_mouse_down(MouseButton::Right, move |_, _, _| {
                                ctx_right.emit(
                                    "contextCommit",
                                    json!({ "oid": oid_ctx, "row": row, "subject": subject_ctx }),
                                );
                            });
                    }
                    row_div = row_div.child(lane_canvas);

                    for r in &node.refs {
                        let is_head_ref = r.starts_with("HEAD");
                        row_div = row_div.child(
                            div()
                                .px(px(6.0))
                                .py(px(1.5))
                                .rounded(px(4.0))
                                .border_1()
                                .border_color(if is_head_ref { head_badge_border } else { badge_border })
                                .bg(if is_head_ref { head_badge_bg } else { badge_bg })
                                .text_size(px(12.0))
                                .text_color(accent_strong)
                                .child(SharedString::from(r.clone())),
                        );
                    }

                    row_div
                        .child(
                            div()
                                .flex_1()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_size(px(13.0))
                                .text_color(fg)
                                .child(SharedString::from(node.subject.clone())),
                        )
                        .child(
                            div()
                                .w(px(108.0))
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_size(px(12.0))
                                .text_color(meta_color)
                                .child(SharedString::from(node.author.clone())),
                        )
                        .child(
                            div()
                                .w(px(68.0))
                                .text_size(px(12.0))
                                .text_color(meta_color)
                                .child(SharedString::from(node.time_ago.clone())),
                        )
                        .child(
                            div()
                                .w(px(64.0))
                                .font_family("Consolas")
                                .text_size(px(12.0))
                                .text_color(meta_color)
                                .child(SharedString::from(node.short_oid.clone())),
                        )
                        .into_any_element()
                })
                .collect()
        })
        .size_full()
        .track_scroll(&self.scroll_handle);

        Some(
            div()
                .id("native-graph-root")
                .track_focus(&focus)
                .size_full()
                .bg(bg)
                .child(list)
                .into_any_element(),
        )
    }
}
