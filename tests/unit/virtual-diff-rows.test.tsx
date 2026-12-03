// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiffDocumentResponse } from "../../src/api/client";
import {
  buildHunkLogicalLayout,
  computeVirtualWindow,
  logicalOffsetForIndex,
} from "../../src/features/diff/model/diff-layout";
import { SplitDiff } from "../../src/features/diff/ui/SplitDiff";

afterEach(cleanup);

function makeLargeDocument(rowCount: number): DiffDocumentResponse {
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    kind: "change" as const,
    oldLine: i + 1,
    newLine: i + 1,
    oldText: `const oldLine_${i} = ${i};`,
    newText: `const newLine_${i} = ${i + 1};`,
  }));
  return {
    repoId: "repo_large",
    path: "src/large.ts",
    revision: "sha256:large-10k",
    originalPath: null,
    scope: "workingTree",
    changeKind: "modified",
    status: "text",
    hunks: [{ oldStart: 1, oldLines: rowCount, newStart: 1, newLines: rowCount, rows }],
  };
}

describe("diff-layout virtualization math", () => {
  it("computes bounded O(1) windows for 10,000 rows and returns 0 rows when completely off-screen", () => {
    const topWindow = computeVirtualWindow(10_000, 0, 720, 360, 22);
    expect(topWindow.startIndex).toBe(0);
    expect(topWindow.endIndex - topWindow.startIndex).toBeLessThanOrEqual(60);
    expect(topWindow.topSpacerPx).toBe(0);
    expect(topWindow.bottomSpacerPx).toBeGreaterThan(200_000);
    expect(topWindow.totalHeightPx).toBe(220_000);

    const midWindow = computeVirtualWindow(10_000, 110_000, 720, 360, 22);
    expect(midWindow.startIndex).toBeGreaterThan(4900);
    expect(midWindow.endIndex - midWindow.startIndex).toBeLessThanOrEqual(80);
    expect(midWindow.topSpacerPx + midWindow.bottomSpacerPx + (midWindow.endIndex - midWindow.startIndex) * 22).toBe(220_000);

    const offscreen = computeVirtualWindow(10_000, 500_000, 720, 360, 22);
    expect(offscreen.startIndex).toBe(0);
    expect(offscreen.endIndex).toBe(0);
    expect(offscreen.topSpacerPx).toBe(220_000);
  });

  it("accounts for dynamically wrapped row heights in window bounds and logical offsets", () => {
    const measured = new Map<number, number>([
      [0, 66],
      [1, 44],
    ]);
    // row 0: [0, 66), row 1: [66, 110), row 2: [110, 132)
    expect(logicalOffsetForIndex(2, 22, measured)).toBe(110);
    const win = computeVirtualWindow(500, 100, 200, 0, 22, measured);
    expect(win.startIndex).toBe(1);
    expect(win.topSpacerPx).toBe(66);
    expect(win.endIndex).toBeGreaterThan(win.startIndex);
  });

  it("maps unified layout rows stably back to hunk rowIndex", () => {
    const doc = makeLargeDocument(3);
    const unified = buildHunkLogicalLayout(doc.revision, 0, doc.hunks[0], "unified");
    expect(unified.rows).toHaveLength(6);
    expect(unified.rowIndexToLogicalIndex.get(0)).toBe(0);
    expect(unified.rowIndexToLogicalIndex.get(1)).toBe(2);
    expect(unified.rowIndexToLogicalIndex.get(2)).toBe(4);
  });
});

describe("SplitDiff virtualization (PERF-101)", () => {
  it("caps mounted DOM rows on a 10,000-line split diff while preserving full hunk selection semantics", () => {
    const doc = makeLargeDocument(10_000);
    const onStageSelection = vi.fn();
    const { container } = render(
      <SplitDiff document={doc} onStageSelection={onStageSelection} disabled={false} layout="split" />,
    );

    const mountedRows = container.querySelectorAll(".splitDiffRow");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(120);
    expect(container.querySelector('[data-virtualized="true"]')?.getAttribute("data-total-rows")).toBe("10000");

    // Hunk selection operates on the logical selection model, not mounted DOM nodes.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select hunk 1" }));
    fireEvent.click(screen.getByRole("button", { name: /^Stage selected/ }));
    expect(onStageSelection).toHaveBeenCalledWith([{ hunkIndex: 0 }]);
  });

  it("caps mounted DOM rows on a 10,000-line unified diff", () => {
    const doc = makeLargeDocument(10_000);
    const { container } = render(
      <SplitDiff document={doc} onStageSelection={vi.fn()} disabled={false} layout="unified" />,
    );

    const mountedRows = container.querySelectorAll(".unifiedDiffRow");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(120);
    expect(container.querySelector('[data-virtualized="true"]')?.getAttribute("data-total-rows")).toBe("20000");
  });
});
