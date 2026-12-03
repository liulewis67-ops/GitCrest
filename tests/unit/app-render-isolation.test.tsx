// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useMemo, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { DiffDocumentResponse, RepositoryResponse } from "../../src/api/client";
import { useStableCallback } from "../../src/app/controllers/app-domains";
import { AppTitlebar } from "../../src/app/layouts/AppTitlebar";
import { readShortcutPreferences } from "../../src/features/settings";
import { HistorySplit } from "../../src/pages/workspace/HistorySplit";
import { ViewLayout } from "../../src/pages/workspace/ViewLayout";
import { WorkspaceDiffPanel } from "../../src/pages/workspace/WorkspaceDiffPanel";

const SAMPLE_DOC: DiffDocumentResponse = {
  repoId: "repo-1",
  path: "src/app.ts",
  originalPath: null,
  scope: "workingTree",
  status: "text",
  changeKind: "modified",
  revision: "rev-1",
  hunks: [
    {
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 2,
      rows: [
        { kind: "context", oldLine: 1, newLine: 1, oldText: "const a = 1;", newText: "const a = 1;" },
        { kind: "change", oldLine: 2, newLine: 2, oldText: "const b = 2;", newText: "const b = 3;" },
      ],
    },
  ],
};

const SAMPLE_REPO: RepositoryResponse = {
  repoId: "repo-1",
  path: "E:/repos/demo",
  availability: "available",
  branch: "main",
  head: "0123456789abcdef0123456789abcdef01234567",
  detached: false,
  state: "normal",
  isFavorite: false,
  lastAccessedAt: 1,
};

describe("PERF-301 render isolation and local drag resize", () => {
  it("does not re-commit WorkspaceDiffPanel on unrelated background task or draft updates", () => {
    let diffRenderReads = 0;
    const diffState = { key: "repo-1:src/app.ts:workingTree:hunks", loading: false, document: SAMPLE_DOC };
    const diffPrefs = { sideBySide: true, layout: "hunks" as const, structureOutline: false, ignoreWhitespace: false, collapseUnchanged: false };
    const shortcuts = readShortcutPreferences(null);

    function Harness() {
      const [backgroundTaskTick, setBackgroundTaskTick] = useState(0);
      const [commitDraft, setCommitDraft] = useState("");
      const [selectionDisabled, setSelectionDisabled] = useState(false);

      const status = useMemo(() => ({
        get code() {
          diffRenderReads += 1;
          return "M";
        },
        kind: "modified",
      }), []);
      const onChangePrefs = useStableCallback(() => undefined);
      const onToggleFocus = useStableCallback(() => undefined);
      const onRetryDiff = useStableCallback(() => undefined);
      const onStage = useStableCallback(() => undefined);
      const onDiscard = useStableCallback(() => undefined);
      const onCommit = useStableCallback(() => undefined);

      return (
        <div>
          <button type="button" onClick={() => setBackgroundTaskTick((n) => n + 1)}>
            task-tick:{backgroundTaskTick}
          </button>
          <button type="button" onClick={() => setCommitDraft((s) => `${s}x`)}>
            draft:{commitDraft}
          </button>
          <button type="button" onClick={() => setSelectionDisabled((d) => !d)}>
            toggle-disable
          </button>
          <WorkspaceDiffPanel
            path="src/app.ts"
            scope="workingTree"
            status={status}
            activeDiffKey={diffState.key}
            diffState={diffState}
            selectionDisabled={selectionDisabled}
            focusMode={false}
            shortcuts={shortcuts}
            isMacPlatform={false}
            diffViewPreferences={diffPrefs}
            onChangeDiffViewPreferences={onChangePrefs}
            onToggleFocusMode={onToggleFocus}
            onRetryDiff={onRetryDiff}
            onStageSelection={onStage}
            onDiscardSelection={onDiscard}
            onCommitSelection={onCommit}
          />
        </div>
      );
    }

    render(<Harness />);
    const initialReads = diffRenderReads;
    expect(initialReads).toBeGreaterThan(0);

    // Background task updates and commit message edits must not re-render WorkspaceDiffPanel.
    fireEvent.click(screen.getByText("task-tick:0"));
    fireEvent.click(screen.getByText("task-tick:1"));
    fireEvent.click(screen.getByText("draft:"));
    fireEvent.click(screen.getByText("draft:x"));
    expect(diffRenderReads).toBe(initialReads);

    // Changing a real diff prop (selectionDisabled) must still re-render immediately.
    fireEvent.click(screen.getByText("toggle-disable"));
    expect(diffRenderReads).toBeGreaterThan(initialReads);
  });

  it("does not re-commit AppTitlebar when unrelated parent state changes", () => {
    let titlebarRenderReads = 0;
    const trackedRepo: RepositoryResponse = {
      ...SAMPLE_REPO,
      get path() {
        titlebarRenderReads += 1;
        return "E:/repos/demo";
      },
    };
    const openRepoIds = [trackedRepo.repoId];
    const repositories = [trackedRepo];
    const shortcuts = readShortcutPreferences(null);

    function Harness() {
      const [unrelatedTick, setUnrelatedTick] = useState(0);
      const [activeTaskCount, setActiveTaskCount] = useState(0);
      const noop = useStableCallback(() => undefined);

      return (
        <div>
          <button type="button" onClick={() => setUnrelatedTick((n) => n + 1)}>
            unrelated:{unrelatedTick}
          </button>
          <button type="button" onClick={() => setActiveTaskCount((n) => n + 1)}>
            tasks:{activeTaskCount}
          </button>
          <AppTitlebar
            page="workspace"
            openRepoIds={openRepoIds}
            repositories={repositories}
            selectedRepository={trackedRepo}
            shortcuts={shortcuts}
            status="Connected"
            connected
            activeTaskCount={activeTaskCount}
            isMacPlatform={false}
            openingRepository={false}
            onPageChange={noop}
            onSelectRepository={noop}
            onCloseRepository={noop}
            onOpenLocalRepository={noop}
            onCloneRepository={noop}
            onInitializeRepository={noop}
            onOpenCommandPalette={noop}
            onOpenTasks={noop}
            onOpenSettings={noop}
          />
        </div>
      );
    }

    render(<Harness />);
    const initialReads = titlebarRenderReads;
    expect(initialReads).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("unrelated:0"));
    fireEvent.click(screen.getByText("unrelated:1"));
    expect(titlebarRenderReads).toBe(initialReads);

    fireEvent.click(screen.getByText("tasks:0"));
    expect(titlebarRenderReads).toBeGreaterThan(initialReads);
  });

  it("keeps ViewLayout and HistorySplit drag previews local until pointerup", () => {
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const onResizeSidebar = vi.fn();
    const onResizeGraph = vi.fn();

    try {
      const { container } = render(
        <ViewLayout
          className="changesLayout"
          sidebar={<div>sidebar</div>}
          sidebarSize={{ width: 280, min: 220, max: 640, label: "Resize sidebar", onResize: onResizeSidebar }}
          inspectorSize={{ width: 300, min: 260, max: 440, label: "Resize inspector", onResize: vi.fn() }}
          inspectorOverlay={false}
        >
          <HistorySplit
            graph={<div>graph</div>}
            changes={<div>changes</div>}
            graphHeight={320}
            minGraphHeight={120}
            maxGraphHeight={900}
            label="Resize graph"
            onResizeGraph={onResizeGraph}
          />
        </ViewLayout>,
      );

      const sidebarSeparator = screen.getByRole("separator", { name: "Resize sidebar" });
      sidebarSeparator.setPointerCapture = vi.fn();
      sidebarSeparator.releasePointerCapture = vi.fn();
      sidebarSeparator.hasPointerCapture = vi.fn(() => true);

      fireEvent.pointerDown(sidebarSeparator, { button: 0, pointerId: 1, clientX: 280 });
      fireEvent.pointerMove(sidebarSeparator, { pointerId: 1, clientX: 340 });
      act(() => {
        while (frames.length) frames.shift()?.(16);
      });

      // Live CSS preview updated without committing parent state during drag.
      const layoutEl = container.querySelector(".viewLayout") as HTMLElement;
      expect(layoutEl.style.getPropertyValue("--view-sidebar-width")).toBe("340px");
      expect(onResizeSidebar).not.toHaveBeenCalled();

      // Pointerup commits final width once.
      fireEvent.pointerUp(sidebarSeparator, { pointerId: 1, clientX: 340 });
      expect(onResizeSidebar).toHaveBeenCalledTimes(1);
      expect(onResizeSidebar).toHaveBeenCalledWith(340);

      // HistorySplit vertical drag preview also stays local until pointerup.
      const graphSeparator = screen.getByRole("separator", { name: "Resize graph" });
      graphSeparator.setPointerCapture = vi.fn();
      graphSeparator.releasePointerCapture = vi.fn();
      graphSeparator.hasPointerCapture = vi.fn(() => true);

      fireEvent.pointerDown(graphSeparator, { button: 0, pointerId: 2, clientY: 320 });
      fireEvent.pointerMove(graphSeparator, { pointerId: 2, clientY: 400 });
      act(() => {
        while (frames.length) frames.shift()?.(32);
      });

      const splitEl = container.querySelector(".historySplit") as HTMLElement;
      expect(splitEl.style.getPropertyValue("--history-graph-height")).toBe("400px");
      expect(onResizeGraph).not.toHaveBeenCalled();

      fireEvent.pointerUp(graphSeparator, { pointerId: 2, clientY: 400 });
      expect(onResizeGraph).toHaveBeenCalledTimes(1);
      expect(onResizeGraph).toHaveBeenCalledWith(400);
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });
});
