use std::sync::Arc;

use gpui_kit::{
    AnyElement, App, Bounds, FocusHandle, InteractiveElement, IntoElement, MouseButton,
    ParentElement, PathBuilder, Pixels, SharedString, Styled,
    UniformListScrollHandle, Window, canvas, component::ActiveTheme, div, fill, point, px, rgb,
    rgba, size, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::sessions::SESSIONS;

pub const NAME: &str = "gitcrest.commitGraph";

const ROW_HEIGHT: f32 = 28.0;
const LANE_SPACING: f32 = 14.0;
const LANE_OFFSET_X: f32 = 14.0;

const LANE_PALETTE: [u32; 8] = [
    0x3b82f6, // blue
    0x10b981, // emerald
    0xf59e0b, // amber
    0xec4899, // pink
    0x8b5cf6, // violet
    0x06b6d4, // cyan
    0xf97316, // orange
    0x84cc16, // lime
];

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
        let is_dark = cx.theme().is_dark();
        let bg = if is_dark { rgb(0x111318) } else { rgb(0xfbfbfc) };
        let fg = if is_dark { rgb(0xe6ebf5) } else { rgb(0x0f172a) };
        let muted = if is_dark { rgb(0x7c8599) } else { rgb(0x64748b) };
        let sel_bg = if is_dark { rgba(0x3b82f630) } else { rgba(0x3b82f61e) };
        let badge_bg = if is_dark { rgb(0x1e293b) } else { rgb(0xe2e8f0) };
        let head_badge_bg = rgb(0x2563eb);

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
                            let mid_y = origin_y + ROW_HEIGHT * 0.5;
                            let bot_y = origin_y + ROW_HEIGHT;

                            for edge in &visible_edges {
                                let color_hex = LANE_PALETTE[edge.to_lane % LANE_PALETTE.len()];
                                let stroke_color = rgb(color_hex);
                                let from_x = origin_x + LANE_OFFSET_X + edge.from_lane as f32 * LANE_SPACING;
                                let to_x = origin_x + LANE_OFFSET_X + edge.to_lane as f32 * LANE_SPACING;

                                let mut path = PathBuilder::stroke(px(1.75));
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
                                            point(px(from_x), px(mid_y + ROW_HEIGHT * 0.45)),
                                            point(px(to_x), px(mid_y + ROW_HEIGHT * 0.15)),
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

                            // Commit dot (HEAD highlight halo / merge double-ring / normal dot).
                            let cx_pos = origin_x + LANE_OFFSET_X + own_lane as f32 * LANE_SPACING;
                            let dot_color = rgb(LANE_PALETTE[own_lane % LANE_PALETTE.len()]);
                            let radius = if is_head { 5.0 } else if is_merge { 4.5 } else { 3.5 };
                            window.paint_quad(
                                fill(
                                    Bounds::new(
                                        point(px(cx_pos - radius), px(mid_y - radius)),
                                        size(px(radius * 2.0), px(radius * 2.0)),
                                    ),
                                    dot_color,
                                )
                                .corner_radii(px(radius)),
                            );
                            if is_merge {
                                let inner = 2.0;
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

                    let mut row_div = div()
                        .id(("graph-row", row))
                        .h(px(ROW_HEIGHT))
                        .w_full()
                        .bg(if is_selected { sel_bg } else { rgba(0x00000000) })
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(6.0))
                        .pr(px(12.0))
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
                        })
                        .child(lane_canvas);

                    for r in &node.refs {
                        let is_head_ref = r.starts_with("HEAD");
                        row_div = row_div.child(
                            div()
                                .px(px(6.0))
                                .py(px(1.0))
                                .rounded(px(4.0))
                                .bg(if is_head_ref { head_badge_bg } else { badge_bg })
                                .text_xs()
                                .text_color(if is_head_ref { rgb(0xffffff) } else { fg })
                                .child(SharedString::from(r.clone())),
                        );
                    }

                    row_div
                        .child(
                            div()
                                .flex_1()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_sm()
                                .text_color(fg)
                                .child(SharedString::from(node.subject.clone())),
                        )
                        .child(
                            div()
                                .w(px(64.0))
                                .font_family("Consolas")
                                .text_xs()
                                .text_color(muted)
                                .child(SharedString::from(node.short_oid.clone())),
                        )
                        .child(
                            div()
                                .w(px(90.0))
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_xs()
                                .text_color(muted)
                                .child(SharedString::from(node.author.clone())),
                        )
                        .child(
                            div()
                                .w(px(66.0))
                                .text_xs()
                                .text_color(muted)
                                .child(SharedString::from(node.time_ago.clone())),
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
