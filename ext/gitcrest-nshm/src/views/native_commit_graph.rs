use super::wheel::ListScroll;
use gitcrest_core::layout::{CommitGraphEdge, IncrementalCommitGraphLayout};
use std::{cell::Cell, ops::Range, rc::Rc, sync::Arc};

use gpui_kit::{
    AnyElement, App, AppContext, Bounds, ContentMask, Entity, FocusHandle, InteractiveElement,
    IntoElement, KeyDownEvent, MouseButton, ParentElement, PathBuilder, Pixels, ScrollStrategy,
    SharedString, Styled, TextAlign, TextStyle, TruncateFrom, Window, canvas, div, fill, point, px,
    rgb, rgba, size, uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    handles::history_handle::HistoryClock,
    sessions::SESSIONS,
    theme::{NativeThemePalette, current_code_font_family, current_palette, ui_text},
};

pub const NAME: &str = "gitcrest.commitGraph";

const LANE_SPACING: f32 = 15.0;
const LANE_OFFSET_X: f32 = 16.0;

// The graph, badges and row hitbox still use GPUI layout. The text area has
// a single flexible subject followed by right-anchored metadata. Reserve the
// subject first when badges or a narrow inspector leave little room.
fn history_columns(width: f32, author: f32, size: f32) -> [(f32, f32); 4] {
    let mut end = width.max(0.);
    let mut cols = [(0., 0.); 4];
    for (index, w) in [(3, size * 4.8), (2, size * 5.5), (1, author)] {
        let start = end - w;
        if start < size * 9. + 8. {
            break;
        }
        cols[index] = (start, w);
        end = start - 8.;
    }
    cols[0].1 = end;
    cols
}

fn paint_history_label(
    text: &str,
    col: Bounds<Pixels>,
    style: &TextStyle,
    font_size: Pixels,
    align: TextAlign,
    window: &mut Window,
    cx: &mut App,
) {
    let text = text.split_once('\n').map_or(text, |(first, _)| first);
    let runs = [style.to_run(text.len())];
    let mut line = window
        .text_system()
        .shape_line(text.to_owned().into(), font_size, &runs, None);
    if line.width() > col.size.width {
        let mut wrapper = cx.text_system().line_wrapper(style.font(), font_size);
        let (label, runs) =
            wrapper.truncate_line(line.text, col.size.width, "…", &runs, TruncateFrom::End);
        line = window
            .text_system()
            .shape_line(label, font_size, &runs, None);
    }

    window.with_content_mask(Some(ContentMask { bounds: col }), |window| {
        if let Err(err) = line.paint(
            col.origin,
            col.size.height,
            align,
            Some(col.size.width),
            window,
            cx,
        ) {
            log::warn!("Failed to paint history label: {err}");
        }
    });
}

#[test]
fn metadata_yields_to_the_subject_on_narrow_rows() {
    for width in [0., 80., 180., 250., 320., 460., 900.] {
        let cols = history_columns(width, 90., 12.);
        let mut edge = 0.;
        for (start, w) in cols {
            if w > 0. {
                assert!(start >= edge && start + w <= width);
                edge = start + w;
            }
        }
        assert!(cols[0].1 >= width.min(108.));
    }
    let full = history_columns(620., 90., 12.);
    let shorter = history_columns(490., 90., 12.);
    for i in 1..4 {
        assert!((full[i].0 - shorter[i].0 - 130.).abs() < 0.001);
    }
}

#[test]
fn batched_edges_match_row_queries_across_buckets() {
    use gitcrest_core::layout::CommitGraphNodeInput;
    let nodes: Vec<_> = (0..160)
        .map(|i| CommitGraphNodeInput {
            oid: i.to_string(),
            parents: [i + 1, i + 71]
                .into_iter()
                .filter(|&j| j < 160 && (j == i + 1 || i % 10 == 0))
                .map(|j| j.to_string())
                .collect(),
        })
        .collect();
    let mut layout = IncrementalCommitGraphLayout::default();
    layout.update(&nodes);
    for range in [0..0, 0..1, 60..72, 90..156, 159..160] {
        let rows = edges_by_row(&layout, range.clone());
        assert_eq!(rows.len(), range.len());
        for (i, row) in range.zip(rows) {
            assert_eq!(row, layout.query_visible_edges(i, i));
        }
    }
}

// Query the bucket index once per GPUI batch instead of scanning the same
// bucket for each row. Clip long branches to this batch before expanding.
fn edges_by_row(
    layout: &IncrementalCommitGraphLayout,
    range: Range<usize>,
) -> Vec<Vec<CommitGraphEdge>> {
    if range.is_empty() {
        return Vec::new();
    }
    let edges = layout.query_visible_edges(range.start, range.end - 1);
    if range.len() == 1 {
        return vec![edges];
    }
    let mut rows = vec![Vec::new(); range.len()];
    for edge in edges {
        let start = edge.from.min(edge.to).max(range.start) - range.start;
        let end = edge.from.max(edge.to).min(range.end - 1) - range.start;
        for row in &mut rows[start..=end] {
            row.push(edge);
        }
    }
    rows
}

pub struct NativeCommitGraph {
    context: ComponentContext,
    graph_id: String,
    selected_oid: String,
    scroll_handle: ListScroll,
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
            scroll_handle: ListScroll::default(),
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
            "reduceMotion" => {
                let reduced = value.and_then(Value::as_bool).unwrap_or(false);
                self.scroll_handle.reduce_motion(reduced);
            }
            "revision" => self.bump_state(cx),
            "graphId" => {
                let next = value.and_then(Value::as_str).unwrap_or("").to_owned();
                if next != self.graph_id {
                    self.scroll_handle.cancel();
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
                        && let Some(&target_row) = graph.layout.index_by_oid.get(&next)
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

        let list = uniform_list(
            "gitcrest-native-commit-graph",
            row_count,
            move |range, _, cx| {
                // Track entity dependency so gpui-fast list layers invalidate rows on graph/selection changes.
                let _rev = *state_entity.read(cx);
                let clock = HistoryClock::now();
                let width = placed_bounds
                    .get()
                    .map_or(620., |bounds| f32::from(bounds.size.width));
                let author_width = (width * 0.14).clamp(64., 108.);
                let edges = edges_by_row(&graph_for_list.layout, range.clone());
                range
                    .zip(edges)
                    .map(|(row, visible_edges)| {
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

                                    if edge.from == row && edge.to == row {
                                        continue;
                                    }
                                    const STROKE: f32 = 1.85;
                                    if edge.from == row && edge.from_lane != edge.to_lane {
                                        // Tessellate only lane transitions. Straight segments
                                        // use the same batched quads as the commit markers.
                                        let mut path = PathBuilder::stroke(px(STROKE));
                                        path.move_to(point(px(from_x), px(mid_y)));
                                        path.cubic_bezier_to(
                                            point(px(to_x), px(bot_y)),
                                            point(px(from_x), px(mid_y + row_height * 0.45)),
                                            point(px(to_x), px(mid_y + row_height * 0.15)),
                                        );
                                        if let Ok(built) = path.build() {
                                            window.paint_path(built, stroke_color);
                                        }
                                    } else {
                                        let top = if edge.from == row { mid_y } else { origin_y };
                                        let bottom = if edge.to == row { mid_y } else { bot_y };
                                        window.paint_quad(fill(
                                            Bounds::new(
                                                point(px(to_x - STROKE * 0.5), px(top)),
                                                size(px(STROKE), px(bottom - top)),
                                            ),
                                            stroke_color,
                                        ));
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

                        let ctx_click = context.clone();
                        let graph_click = Arc::clone(&graph_for_list);
                        let focus_click = focus_for_click.clone();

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
                                    let node = &graph_click.nodes[row];
                                    ctx_click.emit(
                                        "selectCommit",
                                        json!({
                                            "oid": node.oid,
                                            "row": row,
                                            "subject": node.subject,
                                            "parentOids": node.parents,
                                            "childOids": graph_click.child_oids(row),
                                        }),
                                    );
                                })
                                .on_mouse_down(MouseButton::Right, move |event, window, cx| {
                                    if crate::is_overlay_active() {
                                        return;
                                    }
                                    cx.stop_propagation();
                                    let node = &graph_right.nodes[row];
                                    let first_parent_parents = match node.parents.as_slice() {
                                        [parent] => graph_right
                                            .layout
                                            .index_by_oid
                                            .get(parent)
                                            .map(|&i| &graph_right.nodes[i].parents),
                                        _ => None,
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
                                            "oid": node.oid,
                                            "row": row,
                                            "subject": node.subject,
                                            "x": local_x,
                                            "y": local_y,
                                            "viewportWidth": vw,
                                            "viewportHeight": vh,
                                            "windowX": win_x,
                                            "windowY": win_y,
                                            "windowWidth": win_w,
                                            "windowHeight": win_h,
                                            "parentOids": node.parents,
                                            "childOids": graph_right.child_oids(row),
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
                                    .max_w(px((width * 0.2).clamp(68., 154.)))
                                    .truncate()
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

                        // Shape only the final column widths. Four independent
                        // text elements make Taffy probe truncation repeatedly
                        // while scrolling and extending the retained rows.
                        let graph = Arc::clone(&graph_for_list);
                        let age = clock.label(node.committed_at_ms);
                        let mono = mono_font.clone();
                        let labels = canvas(
                            |_, _, _| (),
                            move |bounds, (), window, cx| {
                                let node = &graph.nodes[row];
                                let cols = history_columns(
                                    f32::from(bounds.size.width),
                                    author_width,
                                    meta_size,
                                );
                                let mut style = window.text_style();
                                let texts = [&node.subject, &node.author, &age, &node.short_oid];
                                for (i, (x, w)) in cols.into_iter().enumerate() {
                                    if w <= 0. || texts[i].is_empty() {
                                        continue;
                                    }
                                    let col = Bounds::new(
                                        point(bounds.origin.x + px(x), bounds.origin.y),
                                        size(px(w), bounds.size.height),
                                    );
                                    if i == 3 {
                                        style.font_family = mono.clone();
                                    }
                                    style.color = match i {
                                        0 => fg,
                                        3 if is_selected => accent_strong,
                                        _ => meta_color,
                                    }
                                    .into();
                                    let font_size =
                                        px(if i == 0 { subject_size } else { meta_size });
                                    let align = if i < 2 {
                                        TextAlign::Left
                                    } else {
                                        TextAlign::Right
                                    };
                                    paint_history_label(
                                        texts[i], col, &style, font_size, align, window, cx,
                                    );
                                }
                            },
                        )
                        .flex_1()
                        .min_w_0()
                        .h_full();
                        row_div.child(labels).into_any_element()
                    })
                    .collect()
            },
        )
        .size_full();
        let list = self.scroll_handle.track(list, crate::is_overlay_active());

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
                        .layout
                        .index_by_oid
                        .get(&selected_for_keys)
                        .copied();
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
                    ctx_for_keys.emit(
                        "selectCommit",
                        json!({
                            "oid": node.oid,
                            "row": row,
                            "subject": node.subject,
                            "parentOids": node.parents,
                            "childOids": graph_for_keys.child_oids(row),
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
