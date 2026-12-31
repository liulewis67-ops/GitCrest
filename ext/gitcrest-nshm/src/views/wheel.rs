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
        let pending = previous.filter(|g| g.last == current);
        let base = pending.map_or(current, |g| g.target);
        let target = (base + delta).clamp(-max, px(0.));
        // A notch can land just before the frame callback. Starting over
        // from the last painted offset would discard almost a frame's motion
        // on every such event, or stall completely under sustained input.
        let from = match pending {
            Some(g) if target == base => return g,
            Some(g) if (base < current && delta < px(0.)) || (base > current && delta > px(0.)) => {
                g.position(now).clamp(-max, px(0.))
            }
            _ => current,
        };
        Self {
            start: now,
            from,
            last: current,
            target,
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
    #[cfg(target_os = "windows")]
    pending: Cell<Option<Instant>>,
    #[cfg(target_os = "windows")]
    watching: Cell<bool>,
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
        #[cfg(target_os = "windows")]
        self.0.pending.set(None);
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

// On Windows a scroll can be waiting for a platform frame even though the
// foreground thread is servicing input. Request one normal paint if that
// frame is overdue. Never draw directly or keep an idle animation running.
#[cfg(any(test, target_os = "windows"))]
fn frame_deadline(interval: Option<Duration>) -> Duration {
    let interval = interval.unwrap_or(Duration::from_secs(1) / 60);
    (interval + interval / 3).clamp(Duration::from_millis(10), Duration::from_millis(50))
}

#[cfg(target_os = "windows")]
impl ListScroll {
    fn expect_frame(&self, window: &Window, cx: &mut App) {
        if self.0.pending.get().is_none() {
            self.0.pending.set(Some(Instant::now()));
        }
        if self.0.watching.replace(true) {
            return;
        }
        let weak = Rc::downgrade(&self.0);
        let limit = frame_deadline(window.refresh_interval(cx));
        window.spawn(cx, async move |cx| {
            // Only one timer per moving list. Later input must not keep
            // postponing the deadline of an already outstanding frame.
            loop {
                let Some(state) = weak.upgrade() else { return };
                let Some(start) = state.pending.get() else {
                    state.watching.set(false);
                    return;
                };
                let remaining = limit.saturating_sub(start.elapsed());
                if remaining.is_zero() {
                    state.watching.set(false);
                    state.pending.set(None);
                    let _ = cx.update(|window, _| {
                        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                        if !window.is_visible() { return; }
                        let Ok(handle) = HasWindowHandle::window_handle(window) else { return };
                        let RawWindowHandle::Win32(win) = handle.as_raw() else { return };
                        log::trace!(target: "gitcrest::scroll", "overdue frame after {:?}", start.elapsed());
                        // SAFETY: this live GPUI window owns the non-null HWND.
                        // No handle escapes this foreground callback. A null
                        // rectangle invalidates this window's client area.
                        unsafe {
                            windows_sys::Win32::Graphics::Gdi::InvalidateRect(
                                win.hwnd.get() as _, std::ptr::null(), 0,
                            );
                        }
                    });
                    return;
                }
                drop(state);
                cx.background_executor().timer(remaining).await;
            }
        }).detach();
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
        item_count: usize,
        _: &mut Window,
        _: &mut App,
    ) -> AnyElement {
        let viewport = Bounds::new(bounds.origin - offset, bounds.size);
        let wheel = self.clone();
        canvas(
            move |_, window, _| window.insert_hitbox(viewport, HitboxBehavior::Normal),
            move |_, hitbox, window, _cx| {
                let view = window.current_view();
                let line = window.line_height();
                #[cfg(target_os = "windows")]
                {
                    wheel.0.pending.set(None);
                    if wheel.0.glide.get().is_some() && wheel.0.scheduled.get() {
                        wheel.expect_frame(window, _cx);
                    }
                }
                // Stamp inside the app. A delayed stderr reader can otherwise
                // look like a missed frame even when the list kept moving.
                static EPOCH: std::sync::LazyLock<Instant> = std::sync::LazyLock::new(Instant::now);
                log::trace!(target: "gitcrest::scroll", "at_us={} viewport={:?} rows={} y={}", EPOCH.elapsed().as_micros(), viewport.origin, item_count, f32::from(offset.y));
                window.on_mouse_event(move |event: &ScrollEvent, phase, window, cx| {
                    if phase != DispatchPhase::Bubble || !hitbox.should_handle_scroll(window) {
                        return;
                    }
                    #[cfg(target_os = "windows")]
                    wheel.expect_frame(window, cx);
                    let ScrollDelta::Lines(lines) = event.delta else {
                        wheel.0.glide.set(None);
                        return;
                    };
                    if lines.y.abs() < 1. || lines.x != 0. || cx.reduce_motion() || wheel.0.reduced.get() {
                        wheel.0.glide.set(None);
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
    fn frame_deadline_waits_for_vsync_but_not_a_second_tick() {
        for hz in [30, 60, 90, 120, 144] {
            let interval = Duration::from_secs(1) / hz;
            let limit = frame_deadline(Some(interval));
            assert!(limit > interval && limit < interval * 2);
        }
        assert_eq!(
            frame_deadline(None),
            frame_deadline(Some(Duration::from_secs(1) / 60))
        );
    }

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

    #[test]
    fn notches_arriving_at_frame_boundaries_do_not_starve_motion() {
        let start = Instant::now();
        for hz in [60., 120.] {
            let mut g = Glide::step(None, start, px(0.), px(-48.), px(480.));
            for frame in 1..=12 {
                let now = start + Duration::from_secs_f64(frame as f64 / hz);
                let before = g.position(now);
                g = Glide::step(Some(g), now, g.last, px(-48.), px(480.));
                let y = g.position(now);
                assert!(y < g.last && (f32::from(y - before)).abs() < 0.001);
                g.last = y;
            }
            assert_eq!(g.position(start + Duration::from_secs(1)), px(-480.));
        }
    }
}
