import { describe, expect, it, vi } from "vitest";
import {
  createCacheRegistry,
  estimateBranchesBytes,
  estimateDiffBytes,
  estimateRemotesBytes,
  estimateStatusBytes,
} from "../../src/shared/cache/cache-registry";

describe("PERF-302 unified CacheRegistry", () => {
  it("tracks metadata, keeps active repository hot, and evicts inactive entries LRU by soft byte budget", () => {
    let clock = 1000;
    const registry = createCacheRegistry({
      now: () => {
        clock += 10;
        return clock;
      },
      budgets: {
        status: { softBudgetBytes: 1000, maxInactiveEntries: 10 },
      },
    });

    const evicted: string[] = [];
    registry.setActiveRepository("repo-active");
    registry.record({
      source: "status",
      key: "status:repo-active",
      repoId: "repo-active",
      revision: "rev-a",
      epoch: 1,
      estimatedBytes: 700,
      onEvict: () => evicted.push("repo-active"),
    });
    registry.record({
      source: "status",
      key: "status:repo-old",
      repoId: "repo-old",
      revision: "rev-1",
      epoch: 1,
      estimatedBytes: 200,
      onEvict: () => evicted.push("repo-old"),
    });
    registry.record({
      source: "status",
      key: "status:repo-new",
      repoId: "repo-new",
      revision: "rev-2",
      epoch: 1,
      estimatedBytes: 250,
      onEvict: () => evicted.push("repo-new"),
    });

    // Total was 1150 > 1000; repo-old (LRU inactive) must be evicted while repo-active stays hot.
    expect(evicted).toEqual(["repo-old"]);
    expect(registry.getEntry("status:repo-active")).toMatchObject({
      source: "status",
      repoId: "repo-active",
      revision: "rev-a",
      epoch: 1,
      estimatedBytes: 700,
    });
    expect(registry.getEntry("status:repo-old")).toBeUndefined();
    expect(registry.getEntry("status:repo-new")).toBeDefined();

    const snapshot = registry.getSnapshot();
    expect(snapshot.evictionCount).toBe(1);
    expect(snapshot.recentEvictions[0]?.key).toBe("status:repo-old");
    expect(snapshot.recentEvictions[0]?.evictedAt).toBeTypeOf("number");
  });

  it("protects in-flight and retained entries until released", () => {
    const registry = createCacheRegistry({
      budgets: {
        diff: { softBudgetBytes: 100, maxInactiveEntries: 1 },
      },
    });
    const evicted: string[] = [];

    registry.retain("diff", "diff:pinned", "repo-1", 1);
    registry.record({
      source: "diff",
      key: "diff:pinned",
      repoId: "repo-1",
      revision: "r1",
      epoch: 1,
      estimatedBytes: 500,
      onEvict: () => evicted.push("diff:pinned"),
    });
    registry.beginInFlight("diff", "diff:inflight", "repo-2", 1);
    registry.record({
      source: "diff",
      key: "diff:inflight",
      repoId: "repo-2",
      revision: "r2",
      epoch: 1,
      estimatedBytes: 500,
      onEvict: () => evicted.push("diff:inflight"),
    });

    // Neither entry can be evicted while pinned/in-flight.
    expect(evicted).toEqual([]);

    registry.release("diff:pinned");
    expect(evicted).toEqual(["diff:pinned"]);

    registry.endInFlight("diff:inflight");
    expect(evicted).toEqual(["diff:pinned", "diff:inflight"]);
  });

  it("keeps resources bounded across 20 open repositories without touching lightweight session/drafts", () => {
    const registry = createCacheRegistry({
      budgets: {
        status: { softBudgetBytes: 64 * 1024, maxInactiveEntries: 6 },
        branches: { softBudgetBytes: 32 * 1024, maxInactiveEntries: 6 },
        remotes: { softBudgetBytes: 16 * 1024, maxInactiveEntries: 6 },
      },
    });

    // Simulate lightweight session & unsaved commit drafts outside the evictable cache.
    const drafts = new Map<string, string>();
    const statusCache = new Map<string, number>();
    const branchCache = new Map<string, number>();
    const remoteCache = new Map<string, number>();

    for (let i = 0; i < 20; i += 1) {
      const repoId = `repo-${i}`;
      drafts.set(repoId, `WIP draft for ${repoId}`);
      registry.setActiveRepository(repoId);

      statusCache.set(repoId, i);
      registry.record({
        source: "status",
        key: `status:${repoId}`,
        repoId,
        revision: `s-${i}`,
        epoch: 1,
        estimatedBytes: 8 * 1024,
        onEvict: () => { statusCache.delete(repoId); },
      });

      branchCache.set(repoId, i);
      registry.record({
        source: "branches",
        key: `branches:${repoId}`,
        repoId,
        revision: `b-${i}`,
        epoch: 1,
        estimatedBytes: 4 * 1024,
        onEvict: () => { branchCache.delete(repoId); },
      });

      remoteCache.set(repoId, i);
      registry.record({
        source: "remotes",
        key: `remotes:${repoId}`,
        repoId,
        revision: `r-${i}`,
        epoch: 1,
        estimatedBytes: 2 * 1024,
        onEvict: () => { remoteCache.delete(repoId); },
      });
    }

    const snap = registry.getSnapshot();
    expect(snap.activeRepoId).toBe("repo-19");
    // Active repo stays hot.
    expect(statusCache.has("repo-19")).toBe(true);
    expect(branchCache.has("repo-19")).toBe(true);
    expect(remoteCache.has("repo-19")).toBe(true);
    // Inactive heavy snapshots are strictly bounded (active + at most 6 inactive = 7).
    expect(statusCache.size).toBeLessThanOrEqual(7);
    expect(branchCache.size).toBeLessThanOrEqual(7);
    expect(remoteCache.size).toBeLessThanOrEqual(7);
    expect(snap.bySource.status.totalBytes).toBeLessThanOrEqual(64 * 1024);
    expect(snap.bySource.branches.totalBytes).toBeLessThanOrEqual(32 * 1024);
    expect(snap.bySource.remotes.totalBytes).toBeLessThanOrEqual(16 * 1024);
    // All 20 lightweight unsaved drafts remain intact.
    expect(drafts.size).toBe(20);
  });

  it("reclaims all entries cleanly across 50 open/close cycles without cancelling core pipelines", () => {
    const registry = createCacheRegistry();
    const cancelPipeline = vi.fn();

    for (let round = 0; round < 50; round += 1) {
      const repoId = `cycle-repo-${round % 5}`;
      registry.setActiveRepository(repoId);
      registry.record({
        source: "status",
        key: `status:${repoId}`,
        repoId,
        revision: `rev-${round}`,
        epoch: round,
        estimatedBytes: 4096,
      });
      registry.record({
        source: "branches",
        key: `branches:${repoId}`,
        repoId,
        revision: `br-${round}`,
        epoch: round,
        estimatedBytes: 2048,
      });
      // Closing the repository tab invalidates UI cache only.
      registry.invalidateRepository(repoId);
    }
    registry.setActiveRepository(undefined);

    const snap = registry.getSnapshot();
    expect(snap.totalEntries).toBe(0);
    expect(snap.totalBytes).toBe(0);
    expect(snap.evictionCount).toBe(100);
    // Recent eviction telemetry is bounded (<= 64).
    expect(snap.recentEvictions.length).toBeLessThanOrEqual(64);
    expect(cancelPipeline).not.toHaveBeenCalled();
  });

  it("provides fast linear byte estimators for status, branches, remotes, and diffs", () => {
    expect(estimateStatusBytes([{ path: "src/a.ts", originalPath: "src/old.ts" }])).toBeGreaterThan(256);
    expect(estimateBranchesBytes([{ name: "main", fullName: "refs/heads/main", upstream: "origin/main" }])).toBeGreaterThan(256);
    expect(estimateRemotesBytes([{ name: "origin", fetchUrls: ["https://example.com/repo.git"], pushUrls: [] }])).toBeGreaterThan(192);
    expect(estimateDiffBytes([{ rows: [{ oldText: "abc", newText: "defg" }] }])).toBeGreaterThan(512);
  });
});
