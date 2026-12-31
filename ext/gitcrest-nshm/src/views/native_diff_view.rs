use super::wheel::ListScroll;
use std::{
    cell::RefCell,
    cmp::Reverse,
    collections::BinaryHeap,
    ops::Range,
    rc::Rc,
    sync::{Arc, RwLock},
};

use gitcrest_syntax::HighlightTokenKind;
use gpui_kit::{
    AnyElement, App, AppContext, Bounds, ContentMask, Context, Entity, FocusHandle, HighlightStyle,
    InteractiveElement, IntoElement, MouseButton, ParentElement, Pixels, Point, Render,
    ScrollStrategy, ShapedLine, SharedString, StyleRefinement, Styled, TextAlign, TextRun,
    TextStyle, UniformListDecoration, Window, canvas, div, fill, point, px, rgb, size,
    uniform_list,
};
use nsh_platform_gpui::{ComponentContext, NativeComponent};
use serde_json::{Value, json};

use crate::{
    sessions::{DiffRenderRow, DiffSessionData, SESSIONS, UnifiedDiffRowKind},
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
    pane: Option<Entity<DiffPane>>,
    window_role: String,
    hunk_action_label: String,
}

// Keep the diff as a separate GPUI view. Scrolling the adjacent NSH file
// tree can replay its last frame without rebuilding and shaping every row.
struct DiffPane {
    session: Arc<RwLock<DiffSessionData>>,
    context: ComponentContext,
    focus: FocusHandle,
    scroll_handle: ListScroll,
    split_layout: bool,
    interactive_staging: bool,
    window_role: String,
    hunk_label: SharedString,
    palette: NativeThemePalette,
    font: SharedString,
    blocked: bool,
    rows: Rc<RefCell<RowCache>>,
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
            pane: None,
            window_role: "main".to_owned(),
            hunk_action_label: String::new(),
        })
    }

    fn invalidate_pane(&mut self) {
        self.pane = None;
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

    fn set_prop(&mut self, name: &str, value: Option<&Value>, _: &mut Window, _: &mut App) {
        match name {
            "reduceMotion" => {
                let reduced = value.and_then(Value::as_bool).unwrap_or(false);
                self.scroll_handle.reduce_motion(reduced);
                self.invalidate_pane();
            }
            "windowRole" => {
                self.window_role = value.and_then(Value::as_str).unwrap_or("main").to_owned();
                self.invalidate_pane();
            }
            "hunkActionLabel" => {
                let next = value.and_then(Value::as_str).map(str::trim).unwrap_or("");
                if self.hunk_action_label != next {
                    self.hunk_action_label = next.to_owned();
                    self.invalidate_pane();
                }
            }
            // Same file and session ID, newly built patch. Keep the scroll position.
            "revision" => self.invalidate_pane(),
            "sessionId" => {
                let next = value.and_then(Value::as_str).unwrap_or("");
                if self.session_id != next {
                    self.session_id = next.to_owned();
                    self.scroll_to_line = 0;
                    self.scroll_handle.scroll_to_item(0, ScrollStrategy::Top);
                    self.invalidate_pane();
                }
            }
            "layout" => {
                let next_split = value.and_then(Value::as_str).unwrap_or("split") != "unified";
                if self.split_layout != next_split {
                    self.split_layout = next_split;
                    self.invalidate_pane();
                }
            }
            "interactiveStaging" => {
                let next_interactive = value.and_then(Value::as_bool).unwrap_or(true);
                if self.interactive_staging != next_interactive {
                    self.interactive_staging = next_interactive;
                    self.invalidate_pane();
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
                    self.invalidate_pane();
                } else if next_line == 0 {
                    self.scroll_to_line = 0;
                }
            }
            _ => {}
        }
    }

    fn render(&mut self, _: &mut Window, cx: &mut App) -> Option<AnyElement> {
        let focus = self.focus.get_or_insert_with(|| cx.focus_handle()).clone();
        let pal = current_palette();
        let bg = rgb(pal.surface);
        let muted = rgb(pal.text_muted);
        let Some(session_arc) = SESSIONS.get_diff(&self.session_id) else {
            self.pane = None;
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

        // A refresh may replace the Arc while keeping the same session ID.
        // Theme, locale and overlay changes also arrive independently of props.
        let blocked = !self.takes_pointer();
        let font = current_code_font_family();
        let label = if self.hunk_action_label.is_empty() {
            ui_text("暂存块", "Stage hunk")
        } else {
            &self.hunk_action_label
        };
        if self.pane.as_ref().is_none_or(|pane| {
            let pane = pane.read(cx);
            !Arc::ptr_eq(&pane.session, &session_arc)
                || pane.palette != pal
                || pane.blocked != blocked
                || pane.font.as_ref() != font
                || pane.hunk_label.as_ref() != label
        }) {
            self.pane = Some(cx.new(|_| DiffPane {
                session: session_arc,
                context: self.context.clone(),
                focus,
                scroll_handle: self.scroll_handle.clone(),
                split_layout: self.split_layout,
                interactive_staging: self.interactive_staging,
                window_role: self.window_role.clone(),
                hunk_label: label.to_owned().into(),
                palette: pal,
                font: font.into(),
                blocked,
                rows: Rc::new(RefCell::new(RowCache::new())),
            }));
        }
        Some(
            self.pane
                .as_ref()?
                .clone()
                .cached(StyleRefinement::default().size_full())
                .into_any_element(),
        )
    }
}

impl Render for DiffPane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view_id = cx.entity_id();
        let pal = self.palette;
        let bg = rgb(pal.surface);
        let header_bg = rgb(pal.surface_soft);
        let header_range_fg = rgb(pal.text_muted);
        let header_ctx_fg = rgb(pal.text_secondary);
        let rows = self.rows.clone();
        let header_border =
            NativeThemePalette::with_alpha(pal.line, if pal.is_dark { 0x99 } else { 0xaa });
        let code_size = pal.code_font_size;
        // Hunk headers and ordinary rows must share the same uniform height.
        let row_height = (code_size * 1.7).round().clamp(20.0, 34.0);
        let split_layout = self.split_layout;
        let row_count = {
            let guard = self.session.read().unwrap_or_else(|e| e.into_inner());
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
        let session_for_list = Arc::clone(&self.session);
        let role_for_list = self.window_role.clone();
        let hunk_label_for_list = self.hunk_label.clone();
        let hunk_btn_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x22 } else { 0x14 });
        let hunk_btn_hover_bg =
            NativeThemePalette::with_alpha(pal.accent, if pal.is_dark { 0x36 } else { 0x24 });
        let hunk_btn_fg = rgb(pal.accent_strong);
        let hunk_btn_radius = (4.0 * pal.radius_scale).round().clamp(2.0, 6.0);

        let list = uniform_list(
            "gitcrest-native-diff-list",
            row_count,
            move |range, _, _| {
                let guard = session_for_list.read().unwrap_or_else(|e| e.into_inner());
                range
                    .map(|display_idx| {
                        let (source_row_idx, kind) = row_at(&guard, display_idx, split_layout);
                        let row = &guard.rows[source_row_idx];
                        if kind == UnifiedDiffRowKind::HunkHeader || row.is_hunk_header {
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

                        let row_el = div()
                            .id(("diff-row", display_idx))
                            .w_full()
                            .h(px(row_height));
                        if interactive && row.is_change {
                            let session_click = Arc::clone(&session_for_list);
                            let ctx_click = context.clone();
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
                                    cx.notify(view_id);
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
        .with_decoration(CodeViewport {
            session: self.session.clone(),
            split: split_layout,
            pal,
            rows,
        })
        .size_full();
        let list = self.scroll_handle.track(list, self.blocked);

        div()
            .id("native-diff-root")
            .track_focus(&self.focus)
            .size_full()
            .bg(bg)
            .font_family(self.font.clone())
            .text_size(px(code_size))
            .child(list)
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

fn row_at(session: &DiffSessionData, index: usize, split: bool) -> (usize, UnifiedDiffRowKind) {
    if split {
        let kind = if session.rows[index].is_hunk_header {
            UnifiedDiffRowKind::HunkHeader
        } else {
            UnifiedDiffRowKind::Context
        };
        (index, kind)
    } else {
        let item = session.unified_rows[index];
        (item.source_row_idx, item.kind)
    }
}

// Keep hitboxes and hunk buttons on the list. Only paint glyphs for visible
// rows: when GPUI promotes the list to a scroll layer, it also builds rows
// several screens away. Rasterizing all of their glyphs stalls the first scroll.
struct CodeViewport {
    session: Arc<RwLock<DiffSessionData>>,
    split: bool,
    pal: NativeThemePalette,
    rows: Rc<RefCell<RowCache>>,
}

impl UniformListDecoration for CodeViewport {
    fn compute(
        &self,
        range: Range<usize>,
        bounds: Bounds<Pixels>,
        offset: Point<Pixels>,
        height: Pixels,
        _: usize,
        window: &mut Window,
        _: &mut App,
    ) -> AnyElement {
        let mut text = window.text_style();
        text.color = rgb(self.pal.text).into();
        let style = RowStyle {
            window,
            pal: &self.pal,
            text,
        };
        let mut cache = self.rows.borrow_mut();
        let session = self.session.read().unwrap_or_else(|e| e.into_inner());
        let viewport = Bounds::new(bounds.origin - offset, bounds.size);
        let mut visible = Vec::with_capacity(range.len());
        for index in range {
            let (source, kind) = row_at(&session, index, self.split);
            let row = &session.rows[source];
            if kind == UnifiedDiffRowKind::HunkHeader || row.is_hunk_header {
                continue;
            }
            visible.push(RowPaint {
                cells: cache.row(index, row.old_text.len() + row.new_text.len(), || {
                    style.build(index, row, self.split, kind)
                }),
                palette: self.pal,
                selected: session.selected_rows.contains(&source),
            });
        }

        canvas(
            |_, _, _| (),
            move |_, (), window, cx| {
                window.with_content_mask(Some(ContentMask { bounds: viewport }), |window| {
                    for row in &visible {
                        // Match uniform_list's fractional scroll and item placement.
                        let top = height.to_f64() * row.cells.index as f64 + offset.y.to_f64();
                        let origin = viewport.origin + point(offset.x, Pixels::from(top));
                        row.paint(
                            Bounds::new(origin, size(bounds.size.width, height)),
                            window,
                            cx,
                        );
                    }
                });
            },
        )
        .size_full()
        .into_any_element()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CellKind {
    Context,
    Added,
    Deleted,
    Filler,
}

struct DiffCell {
    kind: CellKind,
    // Logical x offsets relative to the cell, including the gutter.
    labels: Vec<(f32, ShapedLine)>,
}

struct PaintedRow {
    index: usize,
    left: DiffCell,
    right: Option<DiffCell>,
}

// A pane belongs to exactly one session, layout and theme. Cache a bounded
// neighborhood, independent of file length. New revisions replace the pane.
const CACHE_ROWS: usize = 192;
struct RowCache {
    slots: Vec<Option<Rc<PaintedRow>>>,
}

impl RowCache {
    fn new() -> Self {
        Self {
            slots: vec![None; CACHE_ROWS],
        }
    }

    fn row(
        &mut self,
        index: usize,
        bytes: usize,
        build: impl FnOnce() -> PaintedRow,
    ) -> Rc<PaintedRow> {
        let slot = &mut self.slots[index % CACHE_ROWS];
        if let Some(hit) = slot
            && hit.index == index
        {
            return hit.clone();
        }
        let built = Rc::new(build());
        // Do not keep unusually wide generated or minified lines alive.
        if bytes <= 2048 {
            *slot = Some(built.clone());
        }
        built
    }
}

struct RowStyle<'a> {
    window: &'a Window,
    pal: &'a NativeThemePalette,
    text: TextStyle,
}

impl RowStyle<'_> {
    fn shape(&self, text: SharedString, runs: &[TextRun]) -> ShapedLine {
        self.window
            .text_system()
            .shape_line(text, px(self.pal.code_font_size), runs, None)
    }

    fn cell(&self, row: &DiffRenderRow, kind: CellKind, old: bool, split: bool) -> DiffCell {
        let mut labels = Vec::with_capacity(if split { 2 } else { 4 });
        let mut label = |x, text: SharedString, color| {
            let mut run = self.text.to_run(text.len());
            run.color = rgb(color).into();
            labels.push((x, self.shape(text, &[run])));
        };
        let pal = self.pal;
        let old_color = if kind == CellKind::Deleted {
            pal.git_deleted
        } else {
            pal.text_muted
        };
        let new_color = if kind == CellKind::Added {
            pal.git_added
        } else {
            pal.text_muted
        };
        if let Some(n) = row.old_line
            && (if split { old } else { kind != CellKind::Added })
        {
            label(
                if split { 8.5 } else { 6.5 },
                format!("{n:>5}").into(),
                old_color,
            );
        }
        if let Some(n) = row.new_line
            && (if split {
                !old
            } else {
                kind != CellKind::Deleted
            })
        {
            label(
                if split { 8.5 } else { 51.5 },
                format!("{n:>5}").into(),
                new_color,
            );
        }
        if !split {
            match kind {
                CellKind::Deleted => label(104.5, "-".into(), old_color),
                CellKind::Added => label(104.5, "+".into(), new_color),
                _ => {}
            }
        }
        let (text, spans, inline) = if old {
            (&row.old_text, &row.old_spans, &row.old_inline_diff)
        } else {
            (&row.new_text, &row.new_spans, &row.new_inline_diff)
        };
        let text = text
            .split_once('\n')
            .map_or(text.as_str(), |(line, _)| line);
        if !text.is_empty() {
            let highlights = merge_non_overlapping_highlights(text, spans, inline, pal, old);
            let mut runs = Vec::with_capacity(highlights.len() * 2 + 1);
            let mut start = 0;
            for (range, style) in highlights {
                if start < range.start {
                    runs.push(self.text.to_run(range.start - start));
                }
                runs.push(self.text.clone().highlight(style).to_run(range.len()));
                start = range.end;
            }
            if start < text.len() {
                runs.push(self.text.to_run(text.len() - start));
            }
            labels.push((
                if split { 60.5 } else { 118.5 },
                self.shape(text.to_owned().into(), &runs),
            ));
        }
        DiffCell { kind, labels }
    }

    fn build(
        &self,
        index: usize,
        row: &DiffRenderRow,
        split: bool,
        kind: UnifiedDiffRowKind,
    ) -> PaintedRow {
        let (left, right) = if split {
            let (left, right) = split_kinds(row.is_change, row.old_line, row.new_line);
            (
                self.cell(row, left, true, true),
                Some(self.cell(row, right, false, true)),
            )
        } else {
            let cell_kind = match kind {
                UnifiedDiffRowKind::Deletion => CellKind::Deleted,
                UnifiedDiffRowKind::Addition => CellKind::Added,
                _ => CellKind::Context,
            };
            let old = cell_kind == CellKind::Deleted
                || (row.new_line.is_none() && row.new_text.is_empty());
            (self.cell(row, cell_kind, old, false), None)
        };
        PaintedRow { index, left, right }
    }
}

fn split_kinds(change: bool, old: Option<u32>, new: Option<u32>) -> (CellKind, CellKind) {
    use CellKind::*;
    match (change, old, new) {
        (true, Some(_), Some(_)) => (Deleted, Added),
        (true, Some(_), None) => (Deleted, Filler),
        (true, None, Some(_)) => (Filler, Added),
        _ => (Context, Context),
    }
}

struct RowPaint {
    cells: Rc<PaintedRow>,
    palette: NativeThemePalette,
    selected: bool,
}

impl RowPaint {
    fn paint(&self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        if let Some(right) = &self.cells.right {
            let width = ((bounds.size.width - px(1.0)) / 2.).max(px(0.));
            let half = size(width, bounds.size.height);
            self.paint_cell(
                &self.cells.left,
                Bounds::new(bounds.origin, half),
                window,
                cx,
            );
            let divider = point(bounds.origin.x + width, bounds.origin.y);
            window.paint_quad(fill(
                Bounds::new(divider, size(px(1.), half.height)),
                rgb(self.palette.line),
            ));
            self.paint_cell(
                right,
                Bounds::new(point(divider.x + px(1.), divider.y), half),
                window,
                cx,
            );
        } else {
            self.paint_cell(&self.cells.left, bounds, window, cx);
        }
    }

    fn paint_cell(
        &self,
        cell: &DiffCell,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let pal = &self.palette;
        let tint = |color, dark, light| {
            NativeThemePalette::with_alpha(color, if pal.is_dark { dark } else { light })
        };
        let marker = match cell.kind {
            CellKind::Deleted => Some(pal.git_deleted),
            CellKind::Added => Some(pal.git_added),
            _ => None,
        };
        let (bg, gutter) = if self.selected {
            let selected = tint(pal.accent, 0x36, 0x24);
            (Some(selected), selected)
        } else if let Some(color) = marker {
            (Some(tint(color, 0x24, 0x18)), tint(color, 0x30, 0x22))
        } else if cell.kind == CellKind::Filler {
            let filler = tint(pal.canvas, 0x70, 0x5c);
            (Some(filler), filler)
        } else {
            (None, tint(pal.surface_soft, 0x70, 0x8a))
        };
        let gutter_width = if self.cells.right.is_some() {
            48.0
        } else {
            94.0
        };
        let origin = |x| point(bounds.origin.x + px(x), bounds.origin.y);
        let rect = |x, w| Bounds::new(origin(x), size(px(w), bounds.size.height));
        window.with_content_mask(Some(ContentMask { bounds }), |window| {
            if let Some(bg) = bg {
                window.paint_quad(fill(bounds, bg));
            }
            if let Some(marker) = marker {
                window.paint_quad(fill(rect(0., 2.5), rgb(marker)));
            }
            window.paint_quad(fill(rect(2.5, gutter_width), gutter));
            window.paint_quad(fill(
                rect(1.5 + gutter_width, 1.),
                tint(pal.line, 0x55, 0x70),
            ));
            for (x, line) in &cell.labels {
                let pos = origin(*x);
                let height = bounds.size.height;
                if let Err(err) = line
                    .paint_background(pos, height, TextAlign::Left, None, window, cx)
                    .and_then(|_| line.paint(pos, height, TextAlign::Left, None, window, cx))
                {
                    log::warn!("Failed to draw diff text: {err}");
                }
            }
        });
    }
}

/// Split and merge potentially overlapping Tree-sitter syntax spans (foreground) and
/// inline diff highlight ranges (background) into strictly sorted, non-overlapping
/// `(Range<usize>, HighlightStyle)` runs for GPUI text shaping.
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

    let valid = |s, e| s < e && e <= len && text.is_char_boundary(s) && text.is_char_boundary(e);
    let inline_bg = if is_old {
        NativeThemePalette::with_alpha(pal.git_deleted, if pal.is_dark { 0x5c } else { 0x46 })
    } else {
        NativeThemePalette::with_alpha(pal.git_added, if pal.is_dark { 0x5c } else { 0x46 })
    };

    let mut merged: Vec<(Range<usize>, HighlightStyle)> =
        Vec::with_capacity(syntax_spans.len() + inline_ranges.len());
    let mut append = |a, b, token: Option<HighlightTokenKind>, inline: bool| {
        let style = HighlightStyle {
            color: token.map(|kind| token_color(kind, pal).into()),
            background_color: inline.then(|| inline_bg.into()),
            ..Default::default()
        };
        if let Some((last_range, last_style)) = merged.last_mut()
            && last_range.end == a
            && *last_style == style
        {
            last_range.end = b;
            return;
        }
        merged.push((a..b, style));
    };
    // Most lines already arrive in display order with no inline background.
    if inline_ranges.is_empty()
        && syntax_spans.windows(2).all(|p| p[0].1 <= p[1].0)
        && syntax_spans.iter().all(|&(s, e, _)| valid(s, e))
    {
        for &(s, e, kind) in syntax_spans {
            append(s, e, Some(kind), false);
        }
        return merged;
    }

    // Sweep each boundary once. A heap chooses the narrowest active span,
    // breaking ties in input order, without rescanning a long line per token.
    enum Start {
        Syntax(usize),
        Inline(usize),
        End,
    }
    let mut events = Vec::with_capacity((syntax_spans.len() + inline_ranges.len()) * 2);
    for (i, &(s, e, _)) in syntax_spans.iter().enumerate() {
        if valid(s, e) {
            events.push((s, Start::Syntax(i)));
            events.push((e, Start::End));
        }
    }
    for &(s, e) in inline_ranges {
        if valid(s, e) {
            events.push((s, Start::Inline(e)));
            events.push((e, Start::End));
        }
    }
    events.sort_unstable_by_key(|event| event.0);
    let mut active = BinaryHeap::<Reverse<(usize, usize)>>::new();
    let mut inline_end = 0;
    let mut pos = 0;
    for (next, event) in events {
        if next > pos {
            while active
                .peek()
                .is_some_and(|&Reverse((_, i))| syntax_spans[i].1 <= pos)
            {
                active.pop();
            }
            let token = active.peek().map(|&Reverse((_, i))| syntax_spans[i].2);
            if token.is_some() || pos < inline_end {
                append(pos, next, token, pos < inline_end);
            }
            pos = next;
        }
        match event {
            Start::Syntax(i) => active.push(Reverse((syntax_spans[i].1 - next, i))),
            Start::Inline(end) => inline_end = inline_end.max(end),
            Start::End => {}
        }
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
    fn shaped_rows_are_bounded_and_do_not_alias_after_long_scrolls() {
        let mut cache = RowCache::new();
        let build = |index| PaintedRow {
            index,
            left: DiffCell {
                kind: CellKind::Context,
                labels: vec![],
            },
            right: None,
        };
        let first = cache.row(0, 10, || build(0));
        assert!(Rc::ptr_eq(
            &first,
            &cache.row(0, 10, || panic!("cache miss"))
        ));
        assert_eq!(
            cache.row(CACHE_ROWS, 10, || build(CACHE_ROWS)).index,
            CACHE_ROWS
        );
        assert!(!Rc::ptr_eq(&first, &cache.row(0, 10, || build(0))));
        let wide = cache.row(1, 50_000, || build(1));
        assert!(!Rc::ptr_eq(&wide, &cache.row(1, 50_000, || build(1))));
    }

    #[test]
    fn split_rows_keep_both_sides_and_missing_line_fillers() {
        use CellKind::*;
        assert_eq!(split_kinds(false, Some(1), Some(2)), (Context, Context));
        assert_eq!(split_kinds(true, Some(1), Some(2)), (Deleted, Added));
        assert_eq!(split_kinds(true, Some(1), None), (Deleted, Filler));
        assert_eq!(split_kinds(true, None, Some(2)), (Filler, Added));
    }

    #[test]
    fn adjacent_tokens_coalesce_in_both_highlight_paths() {
        let pal = NativeThemePalette::dark_default();
        let mut spans = vec![
            (0, 3, HighlightTokenKind::Keyword),
            (3, 5, HighlightTokenKind::Keyword),
        ];
        let fast = merge_non_overlapping_highlights("const", &spans, &[], &pal, false);
        assert_eq!(fast.len(), 1);
        assert_eq!(fast[0].0, 0..5);
        spans.reverse();
        assert_eq!(
            fast,
            merge_non_overlapping_highlights("const", &spans, &[], &pal, false)
        );
    }

    #[test]
    fn nested_and_crossing_spans_keep_narrowest_color_and_union_of_inline_ranges() {
        use HighlightTokenKind::*;
        let pal = NativeThemePalette::dark_default();
        let text = "甲abcdefghij";
        let spans = [
            (7, 11, Keyword),
            (0, 13, Comment),
            (5, 9, String),
            (7, 8, Number),
            (7, 8, Property),
            (1, 3, Tag),
            (12, 14, Tag),
        ];
        let runs = merge_non_overlapping_highlights(
            text,
            &spans,
            &[(7, 10), (4, 8), (0, 2), (10, 10), (11, 99)],
            &pal,
            true,
        );
        for (i, _) in text.char_indices() {
            let matching: Vec<_> = runs
                .iter()
                .filter(|(range, _)| range.contains(&i))
                .collect();
            assert_eq!(matching.len(), 1);
            let expected = match i {
                7 => Number,
                8..=10 => Keyword,
                5..=6 => String,
                _ => Comment,
            };
            let style = &matching[0].1;
            assert_eq!(style.color, Some(token_color(expected, &pal).into()));
            assert_eq!(style.background_color.is_some(), (4..10).contains(&i));
        }
    }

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
