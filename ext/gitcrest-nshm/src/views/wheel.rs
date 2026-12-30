//! Animate discrete wheel steps on GPUI's virtual lists. Pixel gestures,
//! fractional high-resolution steps and page scrolling stay with GPUI.
use std::{
    cell::Cell,
    ops::Range,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui_kit::{
    AnyElement, App, Bounds, DispatchPhase, EntityId, HitboxBehavior, IntoElement, Pixels, Point,
    ScrollDelta, ScrollEvent, ScrollStrategy, Styled, UniformList, UniformListDecoration,
    UniformListScrollHandle, Window, canvas, px,
};

const DURATION: Duration = Duration::from_millis(140);

#[derive(Clone, Copy)]
struct Glide {
    start: Instant,
    from: Pixels,
    last: Pixels,
    target: Pixels,
}

impl Glide {
    fn step(
        previous: Option<Self>,
        now: Instant,
        current: Pixels,
        delta: Pixels,
        max: Pixels,
    ) -> Self {
        // A second notch adds to the destination, not the partial displacement.
        let base = previous
            .filter(|g| g.last == current)
            .map_or(current, |g| g.target);
        Self {
            start: now,
            from: current,
            last: current,
            target: (base + delta).clamp(-max, px(0.)),
        }
    }

    fn position(&self, now: Instant) -> Pixels {
        let t = now.duration_since(self.start).as_secs_f32() / DURATION.as_secs_f32();
        let remaining = (1. - t).max(0.);
        self.target + (self.from - self.target) * (remaining * remaining)
    }
}

#[derive(Default)]
struct Wheel {
    handle: UniformListScrollHandle,
    glide: Cell<Option<Glide>>,
    scheduled: Cell<bool>,
    reduced: Cell<bool>,
}

#[derive(Clone, Default)]
pub(super) struct ListScroll(Rc<Wheel>);

impl ListScroll {
    pub fn reduce_motion(&self, reduced: bool) {
        self.0.reduced.set(reduced);
        if reduced {
            self.cancel();
        }
    }

    pub fn cancel(&self) {
        self.0.glide.set(None);
    }

    pub fn scroll_to_item(&self, index: usize, strategy: ScrollStrategy) {
        self.cancel();
        self.0.handle.scroll_to_item(index, strategy);
    }

    pub fn track(&self, list: UniformList, blocked: bool) -> UniformList {
        let list = list.track_scroll(&self.0.handle);
        if blocked {
            self.cancel();
            list.overflow_y_hidden()
        } else if self.0.reduced.get() {
            list
        } else {
            list.with_decoration(self.clone())
        }
    }

    fn schedule(&self, window: &Window, view: EntityId) {
        if self.0.scheduled.replace(true) {
            return;
        }
        let weak = Rc::downgrade(&self.0);
        window.on_next_frame(move |window, cx| {
            let Some(state) = weak.upgrade() else { return };
            state.scheduled.set(false);
            let Some(mut glide) = state.glide.take() else {
                return;
            };
            let scroll = &state.handle.0.borrow().base_handle;
            let mut offset = scroll.offset();
            if offset.y != glide.last {
                return; // Layout or another input already repositioned the list.
            }
            glide.target = glide.target.clamp(-scroll.max_offset().y, px(0.));
            offset.y = glide
                .position(Instant::now())
                .clamp(-scroll.max_offset().y, px(0.));
            scroll.set_offset(offset);
            cx.notify(view);
            if offset.y != glide.target {
                glide.last = offset.y;
                state.glide.set(Some(glide));
                Self(state.clone()).schedule(window, view);
            }
        });
    }
}

// Decorations paint after the list's own wheel handler, so their bubble
// listener gets first refusal without taking clicks or hover away from rows.
impl UniformListDecoration for ListScroll {
    fn compute(
        &self,
        _: Range<usize>,
        bounds: Bounds<Pixels>,
        offset: Point<Pixels>,
        _: Pixels,
        _: usize,
        _: &mut Window,
        _: &mut App,
    ) -> AnyElement {
        let viewport = Bounds::new(bounds.origin - offset, bounds.size);
        let wheel = self.clone();
        canvas(
            move |_, window, _| window.insert_hitbox(viewport, HitboxBehavior::Normal),
            move |_, hitbox, window, _| {
                let view = window.current_view();
                let line = window.line_height();
                log::trace!(target: "gitcrest::scroll", "viewport={:?} y={}", viewport.origin, f32::from(offset.y));
                window.on_mouse_event(move |event: &ScrollEvent, phase, window, cx| {
                    if phase != DispatchPhase::Bubble || !hitbox.should_handle_scroll(window) {
                        return;
                    }
                    let ScrollDelta::Lines(lines) = event.delta else {
                        wheel.cancel();
                        return;
                    };
                    if lines.y.abs() < 1. || lines.x != 0. || cx.reduce_motion() || wheel.0.reduced.get() {
                        wheel.cancel();
                        return;
                    }
                    let scroll = &wheel.0.handle.0.borrow().base_handle;
                    let y = scroll.offset().y;
                    let pending = wheel.0.glide.take();
                    let glide = Glide::step(pending, Instant::now(), y, line * lines.y, scroll.max_offset().y);
                    // Opposite notches can cancel before the next frame. Consume
                    // both, but let a wheel at rest on an edge bubble normally.
                    if glide.target != y || pending.is_some() {
                        cx.stop_propagation();
                    }
                    if glide.target != y {
                        wheel.0.glide.set(Some(glide));
                        wheel.schedule(window, view);
                    }
                });
            },
        ).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_based_motion_finishes_on_both_refresh_rates() {
        let now = Instant::now();
        let step = Glide::step(None, now, px(0.), px(-48.), px(100.));
        for hz in [60., 120.] {
            let mut prev = px(0.);
            for frame in 1..=(0.14_f64 * hz).ceil() as u32 {
                let y = step.position(now + Duration::from_secs_f64(frame as f64 / hz));
                assert!(y < prev && y >= px(-48.));
                prev = y;
            }
            assert_eq!(prev, px(-48.));
        }
    }

    #[test]
    fn wheel_accumulates_clamps_reverses_and_respects_external_jumps() {
        let now = Instant::now();
        let mut g = Glide::step(None, now, px(0.), px(-48.), px(80.));
        g.last = g.position(now + DURATION / 2);
        let next = |g: Glide, current, dy| Glide::step(Some(g), now, current, px(dy), px(80.));
        let bottom = next(g, g.last, -48.);
        assert_eq!(bottom.target, px(-80.));
        assert_eq!(next(bottom, bottom.last, 48.).target, px(-32.));
        assert_eq!(next(g, px(-10.), -48.).target, px(-58.));
        assert_eq!(next(g, g.last, 96.).target, px(0.));
    }
}
