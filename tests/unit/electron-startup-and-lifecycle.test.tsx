// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { startWindowVisibilityTracking, useWindowVisible } from "../../src/shared/hooks/use-window-visibility";

function setVisibilityState(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  cleanup();
  setVisibilityState("visible");
  delete document.documentElement.dataset.windowHidden;
});

describe("P6 startup bundle and security invariants", () => {
  const root = process.cwd();

  it("keeps esbuild minification and disables renderer sourcemaps in electron.vite.config.ts", () => {
    const config = readFileSync(resolve(root, "electron.vite.config.ts"), "utf8");
    expect(config).toContain('minify: "esbuild"');
    expect(config).toContain("sourcemap: false");
  });

  it("keeps sandbox, contextIsolation, and nodeIntegration=false in electron/main/index.ts", () => {
    const main = readFileSync(resolve(root, "electron/main/index.ts"), "utf8");
    expect(main).toContain("contextIsolation: true");
    expect(main).toContain("nodeIntegration: false");
    expect(main).toContain("sandbox: true");
    expect(main).toContain("stopEventStream(contentsId)");
  });

  it("does not statically re-export Monaco or secondary windows from feature entry barrels", () => {
    const diffBarrel = readFileSync(resolve(root, "src/features/diff/index.ts"), "utf8");
    const workflowsBarrel = readFileSync(resolve(root, "src/features/workflows/index.ts"), "utf8");
    const rendererRoot = readFileSync(resolve(root, "src/app/routing/RendererRoot.tsx"), "utf8");

    expect(diffBarrel).not.toMatch(/export\s*\{[^}]*\}\s*from\s*["']\.\/ui\/monaco-setup["']/);
    expect(diffBarrel).not.toMatch(/export\s*\{[^}]*\bDiffWindow\b[^}]*\}\s*from\s*["']\.\/ui\/DiffWindow["']/);
    expect(workflowsBarrel).not.toMatch(/export\s*\{[^}]*\bConflictWindow\b[^}]*\}\s*from\s*["']\.\/ui\/ConflictWindow["']/);
    expect(rendererRoot).toContain("loadDiffWindow");
    expect(rendererRoot).toContain("loadConflictWindow");
    expect(rendererRoot).not.toMatch(/import\s+App\s+from\s+["']\.\.\/App["']/);
  });
});

describe("window visibility tracking", () => {
  it("mirrors document visibility onto data-window-hidden and cleans up on dispose", () => {
    setVisibilityState("visible");
    const stop = startWindowVisibilityTracking();
    expect(document.documentElement.dataset.windowHidden).toBe("false");

    setVisibilityState("hidden");
    expect(document.documentElement.dataset.windowHidden).toBe("true");

    setVisibilityState("visible");
    expect(document.documentElement.dataset.windowHidden).toBe("false");

    stop();
    setVisibilityState("hidden");
    expect(document.documentElement.dataset.windowHidden).toBe("false");
  });

  it("updates useWindowVisible reactively when visibility changes", () => {
    setVisibilityState("visible");
    const { result } = renderHook(() => useWindowVisible());
    expect(result.current).toBe(true);

    act(() => {
      setVisibilityState("hidden");
    });
    expect(result.current).toBe(false);

    act(() => {
      setVisibilityState("visible");
    });
    expect(result.current).toBe(true);
  });
});
