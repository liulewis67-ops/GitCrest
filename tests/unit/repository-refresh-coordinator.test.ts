import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryRefreshCoordinator } from "../../src/features/repositories/model/repository-refresh-coordinator";

describe("RepositoryRefreshCoordinator (PERF-201)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces burst watcher events within the short window and lets full override paths", async () => {
    const refreshStatusScope = vi.fn().mockResolvedValue(undefined);
    const coordinator = new RepositoryRefreshCoordinator({
      isRepositoryOpen: () => true,
      getGeneration: () => 1,
      refreshStatusScope,
      refreshBranches: vi.fn().mockResolvedValue(undefined),
      refreshRemotes: vi.fn().mockResolvedValue(undefined),
      refreshHistory: vi.fn(),
    }, { watcherDebounceMs: 65, watcherMaxWaitMs: 240 });

    coordinator.invalidate("repo-1", { status: { full: false, paths: ["a.ts"] } }, "watcher");
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["b.ts"] } }, "watcher");
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["a.ts", "c.ts"] } }, "watcher");
    expect(refreshStatusScope).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(65);
    expect(refreshStatusScope).toHaveBeenCalledTimes(1);
    expect(refreshStatusScope).toHaveBeenCalledWith("repo-1", false, ["a.ts", "b.ts", "c.ts"], false);

    // Full overrides incremental paths within the same coalescing batch.
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["x.ts"] } }, "watcher");
    coordinator.invalidate("repo-1", { status: { full: true } }, "watcher");
    await vi.advanceTimersByTimeAsync(65);
    expect(refreshStatusScope).toHaveBeenCalledTimes(2);
    expect(refreshStatusScope).toHaveBeenLastCalledWith("repo-1", true, [], false);
    expect(coordinator.getStats().coalesced).toBeGreaterThanOrEqual(3);
    coordinator.dispose();
  });

  it("flushes high-priority task/resync invalidations immediately and absorbs pending watcher batches", () => {
    const refreshStatusScope = vi.fn().mockResolvedValue(undefined);
    const coordinator = new RepositoryRefreshCoordinator({
      isRepositoryOpen: () => true,
      getGeneration: () => 1,
      refreshStatusScope,
      refreshBranches: vi.fn().mockResolvedValue(undefined),
      refreshRemotes: vi.fn().mockResolvedValue(undefined),
      refreshHistory: vi.fn(),
    });

    coordinator.invalidate("repo-1", { status: { full: false, paths: ["a.ts"] } }, "watcher");
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["b.ts"] } }, "task");
    expect(refreshStatusScope).toHaveBeenCalledTimes(1);
    expect(refreshStatusScope).toHaveBeenCalledWith("repo-1", false, ["a.ts", "b.ts"], false);

    vi.advanceTimersByTime(500);
    expect(refreshStatusScope).toHaveBeenCalledTimes(1);
    coordinator.dispose();
  });

  it("enforces single-flight per scope and drains trailing dirty invalidations without swallowing events", async () => {
    let resolveFirst!: () => void;
    const refreshStatusScope = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(undefined);

    const coordinator = new RepositoryRefreshCoordinator({
      isRepositoryOpen: () => true,
      getGeneration: () => 1,
      refreshStatusScope,
      refreshBranches: vi.fn().mockResolvedValue(undefined),
      refreshRemotes: vi.fn().mockResolvedValue(undefined),
      refreshHistory: vi.fn(),
    });

    coordinator.invalidate("repo-1", { status: { full: false, paths: ["first.ts"] } }, "task");
    expect(refreshStatusScope).toHaveBeenCalledTimes(1);

    // Mid-flight invalidations are recorded as trailing dirty and do not spawn duplicate concurrent calls.
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["second.ts"] } }, "task");
    coordinator.invalidate("repo-1", { status: { full: false, paths: ["third.ts"] } }, "task");
    expect(refreshStatusScope).toHaveBeenCalledTimes(1);

    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshStatusScope).toHaveBeenCalledTimes(2);
    expect(refreshStatusScope).toHaveBeenLastCalledWith("repo-1", false, ["second.ts", "third.ts"], false);
    coordinator.dispose();
  });

  it("preserves branches -> metadata ordering and cancels pending reads when a repository closes", async () => {
    const order: string[] = [];
    let resolveBranches!: () => void;
    const refreshBranches = vi.fn(() => new Promise<void>((resolve) => {
      order.push("branches:start");
      resolveBranches = () => {
        order.push("branches:end");
        resolve();
      };
    }));
    const refreshMetadata = vi.fn(async () => {
      order.push("metadata");
    });
    const refreshStatusScope = vi.fn().mockResolvedValue(undefined);

    const coordinator = new RepositoryRefreshCoordinator({
      isRepositoryOpen: () => true,
      getGeneration: () => 1,
      refreshStatusScope,
      refreshBranches,
      refreshRemotes: vi.fn().mockResolvedValue(undefined),
      refreshHistory: vi.fn(),
      refreshMetadata,
    });

    coordinator.invalidate("repo-1", { branches: true, metadata: true }, "task");
    expect(order).toEqual(["branches:start"]);
    resolveBranches();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["branches:start", "branches:end", "metadata"]);

    // Closing repo cancels pending watcher timers cleanly.
    coordinator.invalidate("repo-2", { status: { full: true } }, "watcher");
    coordinator.cancelRepository("repo-2");
    vi.advanceTimersByTime(500);
    expect(refreshStatusScope).not.toHaveBeenCalled();
    coordinator.dispose();
  });
});
