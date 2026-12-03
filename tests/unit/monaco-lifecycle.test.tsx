// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getMonacoLifecycleStats,
  getReadOnlyMonacoViewState,
  resetMonacoLifecycleStatsForTest,
  saveReadOnlyMonacoViewState,
} from "../../src/features/diff/model/monaco-lifecycle";

const listenerDispose = vi.fn();
const modelDispose = vi.fn();
const setModel = vi.fn();
const saveViewState = vi.fn(() => ({ cursorState: [{ position: { lineNumber: 42, column: 1 } }] }));
const restoreViewState = vi.fn();

vi.mock("../../src/features/diff/ui/monaco-setup", () => ({
  ensureMonacoTheme: () => "gitcrest-dark",
  loadMonacoLanguage: () => Promise.resolve(),
}));

vi.mock("@monaco-editor/react", () => ({
  useMonaco: () => null,
  DiffEditor: (props: { onMount?: (editor: unknown, monaco: unknown) => void }) => {
    const fakeModified = {
      getPosition: () => ({ lineNumber: 1 }),
      setPosition: vi.fn(),
      revealLineInCenter: vi.fn(),
      focus: vi.fn(),
      updateOptions: vi.fn(),
      saveViewState,
      restoreViewState,
      onDidChangeCursorPosition: () => ({ dispose: listenerDispose }),
      addCommand: vi.fn(),
      createDecorationsCollection: () => ({ set: vi.fn(), clear: vi.fn() }),
    };
    const fakeEditor = {
      getModifiedEditor: () => fakeModified,
      getOriginalEditor: () => fakeModified,
      getLineChanges: () => [],
      onDidUpdateDiff: () => ({ dispose: listenerDispose }),
      getModel: () => ({ original: { dispose: modelDispose }, modified: { dispose: modelDispose } }),
      setModel,
      goToDiff: vi.fn(),
    };
    const fakeMonaco = { KeyCode: { F7: 1 }, KeyMod: { Shift: 2 } };
    props.onMount?.(fakeEditor, fakeMonaco);
    return createElement("div", { "data-testid": "mock-diff-editor" });
  },
}));

import { MonacoFileDiff } from "../../src/features/diff/ui/MonacoFileDiff";

afterEach(() => {
  cleanup();
  resetMonacoLifecycleStatsForTest();
  listenerDispose.mockClear();
  modelDispose.mockClear();
  setModel.mockClear();
  saveViewState.mockClear();
  restoreViewState.mockClear();
});

describe("Monaco read-only lifecycle (PERF-103)", () => {
  it("returns active editors, models, and bytes to zero across 50 open/close cycles and restores view state", () => {
    for (let round = 0; round < 50; round += 1) {
      const { unmount } = render(
        <MonacoFileDiff
          label="Diff"
          viewStateKey="repo:workingTree:src/app.ts:rev-1"
          original="const a = 1;\n"
          modified="const a = 2;\n"
          language="plaintext"
          sideBySide
          ignoreWhitespace={false}
          collapseUnchanged={false}
          onPositionChange={vi.fn()}
        />,
      );
      expect(getMonacoLifecycleStats().activeEditors).toBe(1);
      expect(getMonacoLifecycleStats().activeModels).toBe(2);
      unmount();
    }

    const stats = getMonacoLifecycleStats();
    expect(stats.activeEditors).toBe(0);
    expect(stats.activeModels).toBe(0);
    expect(stats.estimatedBytes).toBe(0);
    expect(stats.totalCreated).toBe(50);
    expect(stats.totalDisposed).toBe(50);
    expect(stats.disposedByReason.unmount).toBe(50);
    expect(listenerDispose).toHaveBeenCalledTimes(100);
    expect(setModel).toHaveBeenCalledWith(null);
    expect(modelDispose).toHaveBeenCalledTimes(100);
    // Subsequent mounts restored the saved view state from the previous unmount.
    expect(restoreViewState).toHaveBeenCalledTimes(49);
  });

  it("caps saved read-only view states with LRU eviction", () => {
    for (let i = 0; i < 100; i += 1) {
      saveReadOnlyMonacoViewState(`key-${i}`, { line: i });
    }
    expect(getMonacoLifecycleStats().savedViewStates).toBe(64);
    expect(getReadOnlyMonacoViewState("key-0")).toBeUndefined();
    expect(getReadOnlyMonacoViewState("key-99")).toEqual({ line: 99 });
  });

  it("disposes offscreen MonacoDiffHunk editors and restores view state on re-entry", async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    const previousIO = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      const { MonacoDiffHunk } = await import("../../src/features/diff/ui/MonacoDiffHunk");
      const { unmount } = render(
        <MonacoDiffHunk
          label="Hunk 1"
          original="old"
          modified="new"
          language="plaintext"
          treeSitterGrammar={null}
          height={160}
        />,
      );
      // Initially offscreen before observer fires: 0 active editors.
      expect(getMonacoLifecycleStats().activeEditors).toBe(0);

      // Enters viewport -> mounts editor.
      act(() => {
        observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(getMonacoLifecycleStats().activeEditors).toBe(1);

      // Leaves viewport -> saves view state & disposes models.
      act(() => {
        observerCallback?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(getMonacoLifecycleStats().activeEditors).toBe(0);
      expect(getMonacoLifecycleStats().disposedByReason.offscreen).toBe(1);

      // Re-enters viewport -> restores saved view state.
      act(() => {
        observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(getMonacoLifecycleStats().activeEditors).toBe(1);
      expect(restoreViewState).toHaveBeenCalled();

      unmount();
      expect(getMonacoLifecycleStats().activeEditors).toBe(0);
    } finally {
      globalThis.IntersectionObserver = previousIO;
    }
  });
});
