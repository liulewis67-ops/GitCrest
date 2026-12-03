import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import {
  computeVirtualWindow,
  DEFAULT_DIFF_OVERSCAN_PX,
  DEFAULT_DIFF_ROW_HEIGHT_PX,
  DEFAULT_FALLBACK_VIEWPORT_PX,
  logicalOffsetForIndex,
  VIRTUALIZE_ROW_THRESHOLD,
  type HunkLogicalLayout,
  type LogicalDiffRow,
  type VirtualWindow,
} from "../model/diff-layout";

export interface VirtualDiffRowsHandle {
  scrollToRow: (rowIndex: number) => void;
}

interface VirtualDiffRowsProps {
  layout: HunkLogicalLayout;
  /** Force virtualization even when this hunk alone is small (e.g. many hunks in a 10k-line file). */
  virtualize: boolean;
  overscanPx?: number;
  estimatedRowHeight?: number;
  renderRow: (item: LogicalDiffRow, logicalIndex: number) => ReactNode;
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && current.scrollHeight > 0) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export const VirtualDiffRows = forwardRef<VirtualDiffRowsHandle, VirtualDiffRowsProps>(function VirtualDiffRows(
  {
    layout,
    virtualize,
    overscanPx = DEFAULT_DIFF_OVERSCAN_PX,
    estimatedRowHeight = DEFAULT_DIFF_ROW_HEIGHT_PX,
    renderRow,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const containerWidthRef = useRef<number>(0);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [viewport, setViewport] = useState<{ topInContainer: number; height: number }>({
    topInContainer: 0,
    height: DEFAULT_FALLBACK_VIEWPORT_PX,
  });

  const shouldVirtualize = virtualize || layout.rows.length > VIRTUALIZE_ROW_THRESHOLD;

  // Reset measured heights when the underlying logical row list changes.
  useEffect(() => {
    measuredHeightsRef.current.clear();
  }, [layout]);

  const measureViewport = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const scroller = findScrollContainer(container);
    const containerRect = container.getBoundingClientRect();
    const width = Math.round(containerRect.width);
    if (width > 0 && containerWidthRef.current > 0 && Math.abs(width - containerWidthRef.current) > 2) {
      // Width changed: wrapped row heights may have changed, so invalidate height cache.
      measuredHeightsRef.current.clear();
      setMeasureVersion((v) => v + 1);
    }
    if (width > 0) containerWidthRef.current = width;

    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      const viewportHeight = scroller.clientHeight || scrollerRect.height || DEFAULT_FALLBACK_VIEWPORT_PX;
      const topInContainer = scrollerRect.top - containerRect.top;
      setViewport((current) =>
        Math.abs(current.topInContainer - topInContainer) < 1 && Math.abs(current.height - viewportHeight) < 1
          ? current
          : { topInContainer, height: viewportHeight },
      );
      return;
    }

    const viewportHeight = window.innerHeight || DEFAULT_FALLBACK_VIEWPORT_PX;
    const topInContainer = -containerRect.top;
    setViewport((current) =>
      Math.abs(current.topInContainer - topInContainer) < 1 && Math.abs(current.height - viewportHeight) < 1
        ? current
        : { topInContainer, height: viewportHeight },
    );
  }, []);

  useEffect(() => {
    if (!shouldVirtualize) return;
    const container = containerRef.current;
    if (!container) return;
    measureViewport();

    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measureViewport();
      });
    };

    const scroller = findScrollContainer(container);
    const scrollTarget: HTMLElement | Window = scroller ?? window;
    scrollTarget.addEventListener("scroll", scheduleMeasure, { passive: true });
    window.addEventListener("resize", scheduleMeasure, { passive: true });

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleMeasure);
      observer.observe(container);
      if (scroller) observer.observe(scroller);
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener("scroll", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      observer?.disconnect();
    };
  }, [measureViewport, shouldVirtualize]);

  const scrollToRow = useCallback((rowIndex: number) => {
    const container = containerRef.current;
    if (!container) return;
    const logicalIndex = layout.rowIndexToLogicalIndex.get(rowIndex);
    if (logicalIndex === undefined) return;
    const targetOffset = logicalOffsetForIndex(logicalIndex, estimatedRowHeight, measuredHeightsRef.current);
    const scroller = findScrollContainer(container);
    if (scroller) {
      const containerRect = container.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const containerTopInScroller = scroller.scrollTop + (containerRect.top - scrollerRect.top);
      const centerOffset = Math.max(0, (scroller.clientHeight || DEFAULT_FALLBACK_VIEWPORT_PX) / 2 - estimatedRowHeight);
      scroller.scrollTop = Math.max(0, containerTopInScroller + targetOffset - centerOffset);
      measureViewport();
      return;
    }
    const containerTopInDoc = window.scrollY + container.getBoundingClientRect().top;
    const centerOffset = Math.max(0, (window.innerHeight || DEFAULT_FALLBACK_VIEWPORT_PX) / 2 - estimatedRowHeight);
    window.scrollTo?.({ top: Math.max(0, containerTopInDoc + targetOffset - centerOffset) });
    measureViewport();
  }, [estimatedRowHeight, layout, measureViewport]);

  useImperativeHandle(ref, () => ({ scrollToRow }), [scrollToRow]);

  const virtualWindow = useMemo<VirtualWindow | null>(() => {
    if (!shouldVirtualize) return null;
    // Reference measureVersion so dynamic row height updates recalculate window bounds.
    void measureVersion;
    return computeVirtualWindow(
      layout.rows.length,
      viewport.topInContainer,
      viewport.height,
      overscanPx,
      estimatedRowHeight,
      measuredHeightsRef.current,
    );
  }, [estimatedRowHeight, layout.rows.length, measureVersion, overscanPx, shouldVirtualize, viewport.height, viewport.topInContainer]);

  const measureRowRef = useCallback((logicalIndex: number) => (node: HTMLDivElement | null) => {
    if (!shouldVirtualize || !node) return;
    const measured = Math.round(node.getBoundingClientRect().height);
    if (measured <= 0) return;
    const previous = measuredHeightsRef.current.get(logicalIndex);
    if (Math.abs(measured - estimatedRowHeight) <= 1) {
      if (previous !== undefined) {
        measuredHeightsRef.current.delete(logicalIndex);
        setMeasureVersion((v) => v + 1);
      }
      return;
    }
    if (previous !== measured) {
      measuredHeightsRef.current.set(logicalIndex, measured);
      setMeasureVersion((v) => v + 1);
    }
  }, [estimatedRowHeight, shouldVirtualize]);

  if (!shouldVirtualize || !virtualWindow) {
    return (
      <div ref={containerRef} className="virtualDiffRows">
        {layout.rows.map((item, index) => (
          <div key={item.stableKey} className="virtualDiffRowSlot">
            {renderRow(item, index)}
          </div>
        ))}
      </div>
    );
  }

  const visibleItems = layout.rows.slice(virtualWindow.startIndex, virtualWindow.endIndex);

  return (
    <div ref={containerRef} className="virtualDiffRows" data-virtualized="true" data-total-rows={layout.rows.length}>
      {virtualWindow.topSpacerPx > 0 && <div className="virtualDiffSpacer" style={{ height: `${virtualWindow.topSpacerPx}px` }} aria-hidden="true" />}
      {visibleItems.map((item, offset) => {
        const logicalIndex = virtualWindow.startIndex + offset;
        return (
          <div key={item.stableKey} ref={measureRowRef(logicalIndex)} className="virtualDiffRowSlot">
            {renderRow(item, logicalIndex)}
          </div>
        );
      })}
      {virtualWindow.bottomSpacerPx > 0 && <div className="virtualDiffSpacer" style={{ height: `${virtualWindow.bottomSpacerPx}px` }} aria-hidden="true" />}
    </div>
  );
});
