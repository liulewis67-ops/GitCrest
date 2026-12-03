import type { DiffDocumentResponse } from "../../../api/client";

export type DiffHunk = DiffDocumentResponse["hunks"][number];
export type DiffRow = DiffHunk["rows"][number];

export type LogicalDiffRow =
  | {
    kind: "split";
    hunkIndex: number;
    rowIndex: number;
    row: DiffRow;
    stableKey: string;
  }
  | {
    kind: "unified-context";
    hunkIndex: number;
    rowIndex: number;
    row: DiffRow;
    stableKey: string;
  }
  | {
    kind: "unified-old";
    hunkIndex: number;
    rowIndex: number;
    row: DiffRow;
    stableKey: string;
  }
  | {
    kind: "unified-new";
    hunkIndex: number;
    rowIndex: number;
    row: DiffRow;
    stableKey: string;
    isPrimaryRow: boolean;
  };

export interface HunkLogicalLayout {
  rows: LogicalDiffRow[];
  /** Maps original `rowIndex` in `hunk.rows` to its first logical index in `rows`. */
  rowIndexToLogicalIndex: ReadonlyMap<number, number>;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

export const DEFAULT_DIFF_ROW_HEIGHT_PX = 22;
export const DEFAULT_DIFF_OVERSCAN_PX = 360;
export const DEFAULT_FALLBACK_VIEWPORT_PX = 720;
export const VIRTUALIZE_ROW_THRESHOLD = 120;

export function buildHunkLogicalLayout(
  revision: string,
  hunkIndex: number,
  hunk: DiffHunk,
  layout: "split" | "unified",
): HunkLogicalLayout {
  const rows: LogicalDiffRow[] = [];
  const rowIndexToLogicalIndex = new Map<number, number>();

  for (let rowIndex = 0; rowIndex < hunk.rows.length; rowIndex += 1) {
    const row = hunk.rows[rowIndex];
    rowIndexToLogicalIndex.set(rowIndex, rows.length);

    if (layout === "split") {
      rows.push({
        kind: "split",
        hunkIndex,
        rowIndex,
        row,
        stableKey: `${revision}:${hunkIndex}:${rowIndex}:split`,
      });
      continue;
    }

    if (row.kind === "context") {
      rows.push({
        kind: "unified-context",
        hunkIndex,
        rowIndex,
        row,
        stableKey: `${revision}:${hunkIndex}:${rowIndex}:ctx`,
      });
      continue;
    }

    const hasOld = row.oldText !== null && row.oldText !== undefined;
    const hasNew = row.newText !== null && row.newText !== undefined;
    if (hasOld) {
      rows.push({
        kind: "unified-old",
        hunkIndex,
        rowIndex,
        row,
        stableKey: `${revision}:${hunkIndex}:${rowIndex}:old`,
      });
    }
    if (hasNew) {
      rows.push({
        kind: "unified-new",
        hunkIndex,
        rowIndex,
        row,
        stableKey: `${revision}:${hunkIndex}:${rowIndex}:new`,
        isPrimaryRow: !hasOld,
      });
    }
  }

  return { rows, rowIndexToLogicalIndex };
}

export function logicalRowHeight(
  logicalIndex: number,
  estimatedHeight: number,
  measuredHeights?: ReadonlyMap<number, number>,
): number {
  return measuredHeights?.get(logicalIndex) ?? estimatedHeight;
}

export function logicalOffsetForIndex(
  logicalIndex: number,
  estimatedHeight: number,
  measuredHeights?: ReadonlyMap<number, number>,
): number {
  if (logicalIndex <= 0) return 0;
  if (!measuredHeights || measuredHeights.size === 0) {
    return logicalIndex * estimatedHeight;
  }
  let offset = logicalIndex * estimatedHeight;
  for (const [index, height] of measuredHeights) {
    if (index < logicalIndex) {
      offset += height - estimatedHeight;
    }
  }
  return Math.max(0, offset);
}

export function totalLogicalHeight(
  totalCount: number,
  estimatedHeight: number,
  measuredHeights?: ReadonlyMap<number, number>,
): number {
  if (totalCount <= 0) return 0;
  if (!measuredHeights || measuredHeights.size === 0) {
    return totalCount * estimatedHeight;
  }
  let total = totalCount * estimatedHeight;
  for (const [index, height] of measuredHeights) {
    if (index < totalCount) {
      total += height - estimatedHeight;
    }
  }
  return Math.max(0, total);
}

/**
 * Computes the visible logical row range `[startIndex, endIndex)` for a hunk given the
 * viewport coordinates relative to the hunk's row container top.
 */
export function computeVirtualWindow(
  totalCount: number,
  viewportTopInContainer: number,
  viewportHeight: number,
  overscanPx: number = DEFAULT_DIFF_OVERSCAN_PX,
  estimatedHeight: number = DEFAULT_DIFF_ROW_HEIGHT_PX,
  measuredHeights?: ReadonlyMap<number, number>,
): VirtualWindow {
  if (totalCount <= 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }

  const safeViewportHeight = viewportHeight > 0 ? viewportHeight : DEFAULT_FALLBACK_VIEWPORT_PX;
  const minPx = viewportTopInContainer - overscanPx;
  const maxPx = viewportTopInContainer + safeViewportHeight + overscanPx;
  const totalHeightPx = totalLogicalHeight(totalCount, estimatedHeight, measuredHeights);

  // Completely outside the overscanned viewport: mount 0 rows, keep exact spacer height.
  if (maxPx <= 0 || minPx >= totalHeightPx) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: totalHeightPx,
      bottomSpacerPx: 0,
      totalHeightPx,
    };
  }

  // O(1) fast path when all rows use uniform estimated height.
  if (!measuredHeights || measuredHeights.size === 0) {
    const startIndex = Math.max(0, Math.min(totalCount, Math.floor(Math.max(0, minPx) / estimatedHeight)));
    const endIndex = Math.max(startIndex, Math.min(totalCount, Math.ceil(Math.min(totalHeightPx, maxPx) / estimatedHeight)));
    const topSpacerPx = startIndex * estimatedHeight;
    const bottomSpacerPx = Math.max(0, (totalCount - endIndex) * estimatedHeight);
    return { startIndex, endIndex, topSpacerPx, bottomSpacerPx, totalHeightPx };
  }

  // Dynamic height scan when wrapped rows have been measured.
  let offset = 0;
  let startIndex = totalCount;
  let topSpacerPx = 0;
  let endIndex = totalCount;
  let renderedEndPx = totalHeightPx;

  for (let index = 0; index < totalCount; index += 1) {
    const height = logicalRowHeight(index, estimatedHeight, measuredHeights);
    const rowBottom = offset + height;
    if (startIndex === totalCount && rowBottom > minPx) {
      startIndex = index;
      topSpacerPx = offset;
    }
    if (startIndex !== totalCount && offset >= maxPx) {
      endIndex = index;
      renderedEndPx = offset;
      break;
    }
    offset = rowBottom;
  }

  if (startIndex === totalCount) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: totalHeightPx,
      bottomSpacerPx: 0,
      totalHeightPx,
    };
  }

  const bottomSpacerPx = Math.max(0, totalHeightPx - renderedEndPx);
  return { startIndex, endIndex, topSpacerPx, bottomSpacerPx, totalHeightPx };
}
