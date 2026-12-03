import { describe, expect, it } from "vitest";
import {
  computeFullCommitGraphLayout,
  queryVisibleEdges,
  updateCommitGraphLayout,
  type CommitGraphNodeInput,
  type IncrementalCommitGraphLayout,
} from "../../src/features/history/model/commit-graph-layout";

function oid(index: number): string {
  return index.toString(16).padStart(40, "0");
}

/**
 * Generates a realistic multi-branch DAG with merges, long-lived cross-page edges,
 * out-of-order parent timestamps, and an orphan root.
 */
function buildComplexDag(count: number): CommitGraphNodeInput[] {
  const commits: CommitGraphNodeInput[] = [];
  for (let i = 0; i < count; i += 1) {
    const parents: string[] = [];
    if (i === count - 1) {
      // Root commit
    } else if (i % 37 === 0 && i + 180 < count) {
      // Long-lived branch merge spanning 3+ pages (180 rows)
      parents.push(oid(i + 1), oid(i + 180));
    } else if (i % 13 === 0 && i + 7 < count) {
      // Short feature branch merge
      parents.push(oid(i + 1), oid(i + 7));
    } else if (i % 97 === 0 && i > 2) {
      // Out-of-order timestamp where parent appeared earlier
      parents.push(oid(i - 2));
    } else if (i === Math.floor(count / 2)) {
      // Orphan commit with no parents
    } else {
      parents.push(oid(i + 1));
    }
    // Include one unresolved parent beyond the loaded window on a late commit
    if (i === count - 2) {
      parents.push(oid(count + 500));
    }
    commits.push({ oid: oid(i), parents });
  }
  return commits;
}

describe("PERF-401 incremental CommitGraph layout", () => {
  it("matches the full-rebuild oracle identically across every 50-commit pagination append", () => {
    const allCommits = buildComplexDag(600);
    let incremental: IncrementalCommitGraphLayout | undefined;
    let totalCrossPageRepairs = 0;

    for (let loaded = 50; loaded <= allCommits.length; loaded += 50) {
      const slice = allCommits.slice(0, loaded);
      incremental = updateCommitGraphLayout(incremental, slice);
      const oracle = computeFullCommitGraphLayout(slice);

      if (loaded === 50) {
        expect(incremental._internal.lastAppendMode).toBe("full");
      } else {
        expect(incremental._internal.lastAppendMode).toBe("incremental");
        totalCrossPageRepairs += incremental._internal.resolvedCrossPageEdges;
      }

      expect(incremental.maxLane).toBe(oracle.maxLane);
      expect(incremental.textLaneByRow).toEqual(oracle.textLaneByRow);
      expect(incremental.edgesByFrom).toEqual(oracle.edgesByFrom);
      expect([...incremental.laneByOid.entries()]).toEqual([...oracle.laneByOid.entries()]);
    }

    // Confirm cross-page pending parent edges were actually exercised and repaired.
    expect(totalCrossPageRepairs).toBeGreaterThan(0);

    // Passing the same slice again is an O(1) noop.
    const repeated = updateCommitGraphLayout(incremental, allCommits);
    expect(repeated).toBe(incremental);
    expect(repeated._internal.lastAppendMode).toBe("noop");
  });

  it("performs a clean full rebuild when filters or branch scope replace the commit list", () => {
    const full = buildComplexDag(200);
    let layout = updateCommitGraphLayout(undefined, full.slice(0, 100));
    layout = updateCommitGraphLayout(layout, full);
    expect(layout._internal.lastAppendMode).toBe("incremental");

    const filtered = full.filter((_, idx) => idx % 3 === 0);
    const rebuilt = updateCommitGraphLayout(layout, filtered);
    const oracle = computeFullCommitGraphLayout(filtered);

    expect(rebuilt._internal.lastAppendMode).toBe("full");
    expect(rebuilt.maxLane).toBe(oracle.maxLane);
    expect(rebuilt.textLaneByRow).toEqual(oracle.textLaneByRow);
    expect(rebuilt.edgesByFrom).toEqual(oracle.edgesByFrom);
  });

  it("indexes visible edges by row bucket and preserves long edges passing through the viewport", () => {
    const commits = buildComplexDag(300);
    // Append in pages so bucket index handles both initial and repaired cross-page edges.
    let layout: IncrementalCommitGraphLayout | undefined;
    for (let loaded = 50; loaded <= commits.length; loaded += 50) {
      layout = updateCommitGraphLayout(layout, commits.slice(0, loaded));
    }
    expect(layout).toBeDefined();

    // Row 0 merges row 180, so viewport [80, 110] must include the (0 -> 180) pass-through edge.
    const visible = queryVisibleEdges(layout!, 80, 110);
    expect(visible.some((edge) => edge.from === 0 && edge.to === 180)).toBe(true);

    // Every returned edge must genuinely overlap [80, 110] with no duplicates.
    const keys = new Set<string>();
    for (const edge of visible) {
      const min = Math.min(edge.from, edge.to);
      const max = Math.max(edge.from, edge.to);
      expect(max).toBeGreaterThanOrEqual(80);
      expect(min).toBeLessThanOrEqual(110);
      const key = `${edge.from}-${edge.to}-${edge.fromLane}-${edge.toLane}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
  });
});
