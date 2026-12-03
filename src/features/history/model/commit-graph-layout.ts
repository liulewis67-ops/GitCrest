export interface CommitGraphNodeInput {
  oid: string;
  parents: readonly string[];
}

export interface CommitGraphEdge {
  from: number;
  to: number;
  fromLane: number;
  toLane: number;
  merge: boolean;
}

export interface CommitGraphLayout {
  laneByOid: Map<string, number>;
  indexByOid: Map<string, number>;
  edgesByFrom: CommitGraphEdge[][];
  textLaneByRow: number[];
  maxLane: number;
}

interface PendingParentRef {
  from: number;
  edgeIndex: number;
}

const EDGE_BUCKET_SIZE = 64;
const ACTIVE_CHECKPOINT_STRIDE = 256;

export interface IncrementalCommitGraphLayout extends CommitGraphLayout {
  readonly commitCount: number;
  readonly firstOid?: string;
  readonly lastOid?: string;
  /** Internal state for O(pageSize) incremental pagination appends. */
  readonly _internal: {
    nextLane: number;
    ownLaneByRow: number[];
    pendingParents: Map<string, PendingParentRef[]>;
    rowStarts: number[][];
    rowEnds: number[][];
    activeCheckpoints: Map<number, number[]>;
    edgeBuckets: Map<number, CommitGraphEdge[]>;
    lastAppendMode: "full" | "incremental" | "noop";
    resolvedCrossPageEdges: number;
  };
}

/**
 * For each row, the rightmost lane that a node or edge occupies there. An edge from row `from` to row `to` is drawn as
 * a curve between its two lanes across every row in between, so it can sit anywhere up to the larger of the two lanes.
 * The subject text starts after this lane, so no line runs through it.
 */
export function occupiedLaneByRow(
  rowCount: number,
  ownLane: (row: number) => number,
  edges: readonly { from: number; to: number; fromLane: number; toLane: number }[],
): number[] {
  const starts: number[][] = Array.from({ length: rowCount }, () => []);
  const ends: number[][] = Array.from({ length: rowCount + 1 }, () => []);
  for (const edge of edges) {
    const first = Math.max(0, Math.min(edge.from, edge.to));
    const last = Math.min(rowCount - 1, Math.max(edge.from, edge.to));
    if (first > last) continue;
    const lane = Math.max(edge.fromLane, edge.toLane);
    starts[first].push(lane);
    ends[last + 1].push(lane);
  }
  const active: number[] = [];
  let top = -1;
  const result: number[] = [];
  for (let row = 0; row < rowCount; row++) {
    for (const lane of ends[row]) { active[lane]--; }
    for (const lane of starts[row]) { active[lane] = (active[lane] ?? 0) + 1; if (lane > top) top = lane; }
    while (top >= 0 && !active[top]) top--;
    result.push(Math.max(ownLane(row), top));
  }
  return result;
}

/** Full reference/oracle algorithm for commit graph lane & edge layout. */
export function computeFullCommitGraphLayout(commits: readonly CommitGraphNodeInput[]): CommitGraphLayout {
  const laneByOid = new Map<string, number>();
  const indexByOid = new Map<string, number>();
  for (let i = 0; i < commits.length; i += 1) indexByOid.set(commits[i].oid, i);
  const edgesByFrom: CommitGraphEdge[][] = Array.from({ length: commits.length }, () => []);
  const allEdges: CommitGraphEdge[] = [];
  let nextLane = 0;

  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index];
    let lane = laneByOid.get(commit.oid);
    if (lane === undefined) lane = nextLane++;
    laneByOid.set(commit.oid, lane);
    for (let parentIndex = 0; parentIndex < commit.parents.length; parentIndex += 1) {
      const parent = commit.parents[parentIndex];
      let parentLane = laneByOid.get(parent);
      if (parentLane === undefined) {
        parentLane = parentIndex === 0 ? lane : nextLane++;
        laneByOid.set(parent, parentLane);
      }
      const targetIndex = indexByOid.get(parent);
      const edge: CommitGraphEdge = {
        from: index,
        to: targetIndex ?? index + 1,
        fromLane: lane,
        toLane: parentLane,
        merge: parentIndex > 0,
      };
      edgesByFrom[index].push(edge);
      allEdges.push(edge);
    }
  }

  const textLaneByRow = occupiedLaneByRow(
    commits.length,
    (row) => laneByOid.get(commits[row].oid) ?? 0,
    allEdges,
  );
  return { laneByOid, indexByOid, edgesByFrom, textLaneByRow, maxLane: Math.max(0, nextLane - 1) };
}

function addEdgeToBuckets(edgeBuckets: Map<number, CommitGraphEdge[]>, edge: CommitGraphEdge): void {
  const first = Math.max(0, Math.min(edge.from, edge.to));
  const last = Math.max(edge.from, edge.to);
  const firstBucket = Math.floor(first / EDGE_BUCKET_SIZE);
  const lastBucket = Math.floor(last / EDGE_BUCKET_SIZE);
  for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
    let list = edgeBuckets.get(bucket);
    if (!list) {
      list = [];
      edgeBuckets.set(bucket, list);
    }
    list.push(edge);
  }
}

function removeEdgeSpanMarker(arr: number[][], row: number, lane: number): void {
  const list = arr[row];
  if (!list) return;
  const idx = list.indexOf(lane);
  if (idx >= 0) {
    list[idx] = list[list.length - 1];
    list.pop();
  }
}

function ensureRowArrays(rowStarts: number[][], rowEnds: number[][], rowCount: number): void {
  while (rowStarts.length < rowCount) rowStarts.push([]);
  while (rowEnds.length < rowCount + 1) rowEnds.push([]);
}

function registerEdgeSpan(
  rowStarts: number[][],
  rowEnds: number[][],
  rowCount: number,
  edge: CommitGraphEdge,
): { first: number; last: number } | undefined {
  const first = Math.max(0, Math.min(edge.from, edge.to));
  const last = Math.min(rowCount - 1, Math.max(edge.from, edge.to));
  if (first > last) return undefined;
  const lane = Math.max(edge.fromLane, edge.toLane);
  rowStarts[first].push(lane);
  rowEnds[last + 1].push(lane);
  return { first, last };
}

function sweepTextLanesFrom(
  rowCount: number,
  dirtyFrom: number,
  ownLaneByRow: readonly number[],
  rowStarts: readonly number[][],
  rowEnds: readonly number[][],
  activeCheckpoints: Map<number, number[]>,
  textLaneByRow: number[],
): void {
  textLaneByRow.length = rowCount;
  if (rowCount === 0) return;

  const startCheckpoint = Math.floor(Math.max(0, dirtyFrom) / ACTIVE_CHECKPOINT_STRIDE) * ACTIVE_CHECKPOINT_STRIDE;
  const saved = startCheckpoint > 0 ? activeCheckpoints.get(startCheckpoint) : undefined;
  const startRow = saved ? startCheckpoint : 0;
  const active: number[] = saved ? saved.slice() : [];
  let top = active.length - 1;
  while (top >= 0 && !active[top]) top--;

  // Invalidate any stale checkpoints at or after startRow + stride.
  for (const key of activeCheckpoints.keys()) {
    if (key > startRow) activeCheckpoints.delete(key);
  }

  for (let row = startRow; row < rowCount; row++) {
    if (row > 0 && row % ACTIVE_CHECKPOINT_STRIDE === 0) {
      activeCheckpoints.set(row, active.slice());
    }
    const ends = rowEnds[row];
    for (let i = 0; i < ends.length; i += 1) active[ends[i]]--;
    const starts = rowStarts[row];
    for (let i = 0; i < starts.length; i += 1) {
      const lane = starts[i];
      active[lane] = (active[lane] ?? 0) + 1;
      if (lane > top) top = lane;
    }
    while (top >= 0 && !active[top]) top--;
    textLaneByRow[row] = Math.max(ownLaneByRow[row], top);
  }
}

function canIncrementallyAppend(
  prev: IncrementalCommitGraphLayout | undefined,
  commits: readonly CommitGraphNodeInput[],
): prev is IncrementalCommitGraphLayout {
  if (!prev || prev.commitCount === 0 || commits.length < prev.commitCount) return false;
  if (commits[0]?.oid !== prev.firstOid) return false;
  if (commits[prev.commitCount - 1]?.oid !== prev.lastOid) return false;
  return true;
}

/**
 * Computes commit graph layout incrementally when commits are appended via pagination,
 * repairing cross-page pending parent edges and sweeping only the affected suffix.
 * Falls back to a full rebuild whenever filters, branch scope, or commit order changes.
 */
export function updateCommitGraphLayout(
  prev: IncrementalCommitGraphLayout | undefined,
  commits: readonly CommitGraphNodeInput[],
): IncrementalCommitGraphLayout {
  if (canIncrementallyAppend(prev, commits)) {
    if (commits.length === prev.commitCount) {
      prev._internal.lastAppendMode = "noop";
      prev._internal.resolvedCrossPageEdges = 0;
      return prev;
    }

    const prevCount = prev.commitCount;
    const { laneByOid, indexByOid, edgesByFrom, textLaneByRow, _internal } = prev;
    const { ownLaneByRow, pendingParents, rowStarts, rowEnds, activeCheckpoints, edgeBuckets } = _internal;
    ensureRowArrays(rowStarts, rowEnds, commits.length);

    // 1. Index newly appended commits.
    for (let i = prevCount; i < commits.length; i += 1) {
      indexByOid.set(commits[i].oid, i);
    }

    let dirtyFrom = prevCount;
    let resolvedCrossPageEdges = 0;

    // Previously clamped trailing edges (where edge.to === prevCount because parent was pending)
    // had their span clamped to prevCount - 1; now that rowCount grew, their span extends to prevCount
    // (or to their newly resolved target index).
    const clampedAtBoundary = prevCount > 0 ? edgesByFrom[prevCount - 1] : undefined;
    if (clampedAtBoundary) {
      for (const edge of clampedAtBoundary) {
        if (edge.to === prevCount) {
          // Was clamped to prevCount - 1 when rowCount was prevCount; unclamp to prevCount.
          const lane = Math.max(edge.fromLane, edge.toLane);
          removeEdgeSpanMarker(rowEnds, prevCount, lane);
          rowEnds[Math.min(commits.length, edge.to + 1)].push(lane);
          dirtyFrom = Math.min(dirtyFrom, edge.from);
        }
      }
    }

    // 2. Repair cross-page edges whose parent OID just arrived in this page.
    for (let i = prevCount; i < commits.length; i += 1) {
      const oid = commits[i].oid;
      const waiting = pendingParents.get(oid);
      if (!waiting) continue;
      pendingParents.delete(oid);
      for (const ref of waiting) {
        const edge = edgesByFrom[ref.from]?.[ref.edgeIndex];
        if (!edge) continue;
        const oldLast = Math.min(commits.length - 1, Math.max(edge.from, edge.to));
        const lane = Math.max(edge.fromLane, edge.toLane);
        removeEdgeSpanMarker(rowEnds, oldLast + 1, lane);

        const oldMaxBucket = Math.floor(Math.max(edge.from, edge.to) / EDGE_BUCKET_SIZE);
        edge.to = i;
        const newLast = Math.min(commits.length - 1, Math.max(edge.from, edge.to));
        rowEnds[newLast + 1].push(lane);

        const newMaxBucket = Math.floor(Math.max(edge.from, edge.to) / EDGE_BUCKET_SIZE);
        for (let b = oldMaxBucket + 1; b <= newMaxBucket; b += 1) {
          let list = edgeBuckets.get(b);
          if (!list) {
            list = [];
            edgeBuckets.set(b, list);
          }
          list.push(edge);
        }

        dirtyFrom = Math.min(dirtyFrom, Math.min(edge.from, edge.to));
        resolvedCrossPageEdges += 1;
      }
    }

    // 3. Assign lanes and edges only for the newly appended slice.
    let nextLane = _internal.nextLane;
    for (let index = prevCount; index < commits.length; index += 1) {
      const commit = commits[index];
      let lane = laneByOid.get(commit.oid);
      if (lane === undefined) lane = nextLane++;
      laneByOid.set(commit.oid, lane);
      ownLaneByRow[index] = lane;

      const rowEdges: CommitGraphEdge[] = [];
      edgesByFrom[index] = rowEdges;

      for (let parentIndex = 0; parentIndex < commit.parents.length; parentIndex += 1) {
        const parent = commit.parents[parentIndex];
        let parentLane = laneByOid.get(parent);
        if (parentLane === undefined) {
          parentLane = parentIndex === 0 ? lane : nextLane++;
          laneByOid.set(parent, parentLane);
        }
        const targetIndex = indexByOid.get(parent);
        const edge: CommitGraphEdge = {
          from: index,
          to: targetIndex ?? index + 1,
          fromLane: lane,
          toLane: parentLane,
          merge: parentIndex > 0,
        };
        const edgeIndex = rowEdges.push(edge) - 1;
        if (targetIndex === undefined) {
          let list = pendingParents.get(parent);
          if (!list) {
            list = [];
            pendingParents.set(parent, list);
          }
          list.push({ from: index, edgeIndex });
        }
        addEdgeToBuckets(edgeBuckets, edge);
        const span = registerEdgeSpan(rowStarts, rowEnds, commits.length, edge);
        if (span) dirtyFrom = Math.min(dirtyFrom, span.first);
      }
    }

    _internal.nextLane = nextLane;
    _internal.lastAppendMode = "incremental";
    _internal.resolvedCrossPageEdges = resolvedCrossPageEdges;

    // 4. Recompute textLaneByRow only from the earliest affected checkpoint.
    sweepTextLanesFrom(commits.length, dirtyFrom, ownLaneByRow, rowStarts, rowEnds, activeCheckpoints, textLaneByRow);

    return {
      laneByOid,
      indexByOid,
      edgesByFrom,
      textLaneByRow,
      maxLane: Math.max(0, nextLane - 1),
      commitCount: commits.length,
      firstOid: commits[0]?.oid,
      lastOid: commits[commits.length - 1]?.oid,
      _internal,
    };
  }

  // Full rebuild path (initial load, filter change, branch switch, refresh).
  const laneByOid = new Map<string, number>();
  const indexByOid = new Map<string, number>();
  for (let i = 0; i < commits.length; i += 1) indexByOid.set(commits[i].oid, i);

  const edgesByFrom: CommitGraphEdge[][] = Array.from({ length: commits.length }, () => []);
  const ownLaneByRow: number[] = new Array(commits.length);
  const pendingParents = new Map<string, PendingParentRef[]>();
  const rowStarts: number[][] = [];
  const rowEnds: number[][] = [];
  ensureRowArrays(rowStarts, rowEnds, commits.length);
  const activeCheckpoints = new Map<number, number[]>();
  const edgeBuckets = new Map<number, CommitGraphEdge[]>();
  const textLaneByRow: number[] = [];

  let nextLane = 0;
  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index];
    let lane = laneByOid.get(commit.oid);
    if (lane === undefined) lane = nextLane++;
    laneByOid.set(commit.oid, lane);
    ownLaneByRow[index] = lane;

    const rowEdges = edgesByFrom[index];
    for (let parentIndex = 0; parentIndex < commit.parents.length; parentIndex += 1) {
      const parent = commit.parents[parentIndex];
      let parentLane = laneByOid.get(parent);
      if (parentLane === undefined) {
        parentLane = parentIndex === 0 ? lane : nextLane++;
        laneByOid.set(parent, parentLane);
      }
      const targetIndex = indexByOid.get(parent);
      const edge: CommitGraphEdge = {
        from: index,
        to: targetIndex ?? index + 1,
        fromLane: lane,
        toLane: parentLane,
        merge: parentIndex > 0,
      };
      const edgeIndex = rowEdges.push(edge) - 1;
      if (targetIndex === undefined) {
        let list = pendingParents.get(parent);
        if (!list) {
          list = [];
          pendingParents.set(parent, list);
        }
        list.push({ from: index, edgeIndex });
      }
      addEdgeToBuckets(edgeBuckets, edge);
      registerEdgeSpan(rowStarts, rowEnds, commits.length, edge);
    }
  }

  sweepTextLanesFrom(commits.length, 0, ownLaneByRow, rowStarts, rowEnds, activeCheckpoints, textLaneByRow);

  return {
    laneByOid,
    indexByOid,
    edgesByFrom,
    textLaneByRow,
    maxLane: Math.max(0, nextLane - 1),
    commitCount: commits.length,
    firstOid: commits[0]?.oid,
    lastOid: commits[commits.length - 1]?.oid,
    _internal: {
      nextLane,
      ownLaneByRow,
      pendingParents,
      rowStarts,
      rowEnds,
      activeCheckpoints,
      edgeBuckets,
      lastAppendMode: "full",
      resolvedCrossPageEdges: 0,
    },
  };
}

/**
 * Returns all edges whose vertical span overlaps `[firstRow, lastRow]` using the row-bucket index,
 * preserving long cross-viewport branch lines without scanning the entire commit graph.
 */
export function queryVisibleEdges(
  layout: IncrementalCommitGraphLayout,
  firstRow: number,
  lastRow: number,
): CommitGraphEdge[] {
  if (layout.commitCount === 0 || lastRow < firstRow) return [];
  const startBucket = Math.max(0, Math.floor(firstRow / EDGE_BUCKET_SIZE));
  const endBucket = Math.floor(Math.max(firstRow, lastRow) / EDGE_BUCKET_SIZE);
  const { edgeBuckets } = layout._internal;
  const seen = new Set<CommitGraphEdge>();
  const result: CommitGraphEdge[] = [];

  for (let bucket = startBucket; bucket <= endBucket; bucket += 1) {
    const list = edgeBuckets.get(bucket);
    if (!list) continue;
    for (let i = 0; i < list.length; i += 1) {
      const edge = list[i];
      if (seen.has(edge)) continue;
      const edgeMin = Math.min(edge.from, edge.to);
      const edgeMax = Math.max(edge.from, edge.to);
      if (edgeMax >= firstRow && edgeMin <= lastRow) {
        seen.add(edge);
        result.push(edge);
      }
    }
  }
  return result;
}
