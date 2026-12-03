export interface VirtualWindowInput {
  totalCount: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}

export interface VirtualWindow {
  first: number;
  last: number;
  topSpacer: number;
  bottomSpacer: number;
  totalHeight: number;
}

/**
 * Computes a bounded visible slice `[first, last)` for fixed-height virtualized lists.
 * Returns zero-cost bounds when `totalCount === 0` and guarantees rendered rows stay
 * O(viewportHeight / rowHeight + 2 * overscan) regardless of total list length.
 */
export function computeVirtualWindow({
  totalCount,
  rowHeight,
  scrollTop,
  viewportHeight,
  overscan = 10,
}: VirtualWindowInput): VirtualWindow {
  if (totalCount <= 0 || rowHeight <= 0) {
    return { first: 0, last: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0 };
  }
  const safeScrollTop = Math.max(0, scrollTop);
  const safeHeight = Math.max(rowHeight, viewportHeight || rowHeight * 16);
  const first = Math.max(0, Math.floor(safeScrollTop / rowHeight) - overscan);
  const visibleCount = Math.ceil(safeHeight / rowHeight) + overscan * 2;
  const last = Math.min(totalCount, first + visibleCount);
  const totalHeight = totalCount * rowHeight;
  const topSpacer = first * rowHeight;
  const bottomSpacer = Math.max(0, totalHeight - last * rowHeight);
  return { first, last, topSpacer, bottomSpacer, totalHeight };
}
