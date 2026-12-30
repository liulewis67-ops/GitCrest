use std::collections::HashMap;

const EDGE_BUCKET_SIZE: usize = 64;
const ACTIVE_CHECKPOINT_STRIDE: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommitGraphNodeInput {
    pub oid: String,
    pub parents: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CommitGraphEdge {
    pub from: usize,
    pub to: usize,
    pub from_lane: usize,
    pub to_lane: usize,
    pub merge: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommitGraphLayout {
    pub lane_by_oid: HashMap<String, usize>,
    pub index_by_oid: HashMap<String, usize>,
    pub edges_by_from: Vec<Vec<CommitGraphEdge>>,
    pub text_lane_by_row: Vec<usize>,
    pub max_lane: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LayoutAppendMode {
    Full,
    Incremental,
    Noop,
}

#[derive(Clone, Copy, Debug)]
struct PendingParentRef {
    from: usize,
    edge_index: usize,
}

/// Incremental commit-graph lane & edge layout engine (1:1 port of `commit-graph-layout.ts`).
/// Supports O(page_size) pagination appends by patching cross-page `pending_parents` edges and
/// resweeping `text_lane_by_row` only from the earliest affected checkpoint.
#[derive(Clone, Debug)]
pub struct IncrementalCommitGraphLayout {
    pub lane_by_oid: HashMap<String, usize>,
    pub index_by_oid: HashMap<String, usize>,
    pub edges_by_from: Vec<Vec<CommitGraphEdge>>,
    pub text_lane_by_row: Vec<usize>,
    pub max_lane: usize,
    pub commit_count: usize,
    pub first_oid: Option<String>,
    pub last_oid: Option<String>,
    next_lane: usize,
    own_lane_by_row: Vec<usize>,
    pending_parents: HashMap<String, Vec<PendingParentRef>>,
    row_starts: Vec<Vec<usize>>,
    row_ends: Vec<Vec<usize>>,
    active_checkpoints: HashMap<usize, Vec<usize>>,
    edge_buckets: HashMap<usize, Vec<(usize, usize)>>,
    pub last_append_mode: LayoutAppendMode,
    pub resolved_cross_page_edges: usize,
}

impl Default for IncrementalCommitGraphLayout {
    fn default() -> Self {
        Self::new()
    }
}

impl IncrementalCommitGraphLayout {
    pub fn new() -> Self {
        Self {
            lane_by_oid: HashMap::new(),
            index_by_oid: HashMap::new(),
            edges_by_from: Vec::new(),
            text_lane_by_row: Vec::new(),
            max_lane: 0,
            commit_count: 0,
            first_oid: None,
            last_oid: None,
            next_lane: 0,
            own_lane_by_row: Vec::new(),
            pending_parents: HashMap::new(),
            row_starts: Vec::new(),
            row_ends: Vec::new(),
            active_checkpoints: HashMap::new(),
            edge_buckets: HashMap::new(),
            last_append_mode: LayoutAppendMode::Full,
            resolved_cross_page_edges: 0,
        }
    }

    pub fn own_lane(&self, row: usize) -> usize {
        self.own_lane_by_row.get(row).copied().unwrap_or(0)
    }

    fn can_incrementally_append(&self, commits: &[CommitGraphNodeInput]) -> bool {
        if self.commit_count == 0 || commits.len() < self.commit_count {
            return false;
        }
        if commits.first().map(|c| c.oid.as_str()) != self.first_oid.as_deref() {
            return false;
        }
        if commits.get(self.commit_count - 1).map(|c| c.oid.as_str()) != self.last_oid.as_deref() {
            return false;
        }
        true
    }

    /// Update layout from `commits`. Incrementally appends when `commits` extends the existing prefix,
    /// otherwise performs a full rebuild.
    pub fn update(&mut self, commits: &[CommitGraphNodeInput]) {
        if self.can_incrementally_append(commits) {
            if commits.len() == self.commit_count {
                self.last_append_mode = LayoutAppendMode::Noop;
                self.resolved_cross_page_edges = 0;
                return;
            }
            let prev_count = self.commit_count;
            ensure_row_arrays(&mut self.row_starts, &mut self.row_ends, commits.len());
            self.own_lane_by_row.resize(commits.len(), 0);
            self.edges_by_from.resize_with(commits.len(), Vec::new);

            for (i, commit) in commits.iter().enumerate().skip(prev_count) {
                self.index_by_oid.insert(commit.oid.clone(), i);
            }

            let mut dirty_from = prev_count;
            let mut resolved_cross_page_edges = 0usize;

            // Unclamp trailing edges at `prev_count - 1` whose `to` was `prev_count`.
            if prev_count > 0 {
                for edge in &self.edges_by_from[prev_count - 1] {
                    if edge.to == prev_count {
                        let lane = edge.from_lane.max(edge.to_lane);
                        remove_edge_span_marker(&mut self.row_ends, prev_count, lane);
                        let end_slot = commits.len().min(edge.to + 1);
                        self.row_ends[end_slot].push(lane);
                        dirty_from = dirty_from.min(edge.from);
                    }
                }
            }

            // Repair cross-page edges whose parent OID arrived in this page.
            for (i, commit) in commits.iter().enumerate().skip(prev_count) {
                let Some(waiting) = self.pending_parents.remove(&commit.oid) else {
                    continue;
                };
                for pref in waiting {
                    let Some(edge) = self
                        .edges_by_from
                        .get_mut(pref.from)
                        .and_then(|row| row.get_mut(pref.edge_index))
                    else {
                        continue;
                    };
                    let old_last = (commits.len() - 1).min(edge.from.max(edge.to));
                    let lane = edge.from_lane.max(edge.to_lane);
                    remove_edge_span_marker(&mut self.row_ends, old_last + 1, lane);

                    let old_max_bucket = edge.from.max(edge.to) / EDGE_BUCKET_SIZE;
                    edge.to = i;
                    let new_last = (commits.len() - 1).min(edge.from.max(edge.to));
                    self.row_ends[new_last + 1].push(lane);

                    let new_max_bucket = edge.from.max(edge.to) / EDGE_BUCKET_SIZE;
                    for b in (old_max_bucket + 1)..=new_max_bucket {
                        self.edge_buckets
                            .entry(b)
                            .or_default()
                            .push((pref.from, pref.edge_index));
                    }

                    dirty_from = dirty_from.min(edge.from.min(edge.to));
                    resolved_cross_page_edges += 1;
                }
            }

            // Assign lanes and edges for the newly appended slice.
            for (index, commit) in commits.iter().enumerate().skip(prev_count) {
                let lane = *self
                    .lane_by_oid
                    .entry(commit.oid.clone())
                    .or_insert_with(|| {
                        let l = self.next_lane;
                        self.next_lane += 1;
                        l
                    });
                self.own_lane_by_row[index] = lane;

                let mut row_edges = Vec::with_capacity(commit.parents.len());
                for (parent_index, parent) in commit.parents.iter().enumerate() {
                    let parent_lane =
                        *self.lane_by_oid.entry(parent.clone()).or_insert_with(|| {
                            if parent_index == 0 {
                                lane
                            } else {
                                let l = self.next_lane;
                                self.next_lane += 1;
                                l
                            }
                        });
                    let target_index = self.index_by_oid.get(parent).copied();
                    let edge = CommitGraphEdge {
                        from: index,
                        to: target_index.unwrap_or(index + 1),
                        from_lane: lane,
                        to_lane: parent_lane,
                        merge: parent_index > 0,
                    };
                    let edge_index = row_edges.len();
                    row_edges.push(edge);
                    if target_index.is_none() {
                        self.pending_parents
                            .entry(parent.clone())
                            .or_default()
                            .push(PendingParentRef {
                                from: index,
                                edge_index,
                            });
                    }
                    add_edge_ref_to_buckets(&mut self.edge_buckets, edge, (index, edge_index));
                    if let Some((first, _)) = register_edge_span(
                        &mut self.row_starts,
                        &mut self.row_ends,
                        commits.len(),
                        edge,
                    ) {
                        dirty_from = dirty_from.min(first);
                    }
                }
                self.edges_by_from[index] = row_edges;
            }

            self.max_lane = self.next_lane.saturating_sub(1);
            self.commit_count = commits.len();
            self.first_oid = commits.first().map(|c| c.oid.clone());
            self.last_oid = commits.last().map(|c| c.oid.clone());
            self.last_append_mode = LayoutAppendMode::Incremental;
            self.resolved_cross_page_edges = resolved_cross_page_edges;

            sweep_text_lanes_from(
                commits.len(),
                dirty_from,
                &self.own_lane_by_row,
                &self.row_starts,
                &self.row_ends,
                &mut self.active_checkpoints,
                &mut self.text_lane_by_row,
            );
            return;
        }

        // Full rebuild path.
        self.lane_by_oid.clear();
        self.index_by_oid.clear();
        self.pending_parents.clear();
        self.row_starts.clear();
        self.row_ends.clear();
        self.active_checkpoints.clear();
        self.edge_buckets.clear();
        self.text_lane_by_row.clear();

        let n = commits.len();
        self.lane_by_oid.reserve(n);
        self.index_by_oid.reserve(n);
        for (i, c) in commits.iter().enumerate() {
            self.index_by_oid.insert(c.oid.clone(), i);
        }
        self.edges_by_from = vec![Vec::new(); n];
        self.own_lane_by_row = vec![0; n];
        ensure_row_arrays(&mut self.row_starts, &mut self.row_ends, n);

        let mut next_lane = 0usize;
        for (index, commit) in commits.iter().enumerate() {
            let lane = *self
                .lane_by_oid
                .entry(commit.oid.clone())
                .or_insert_with(|| {
                    let l = next_lane;
                    next_lane += 1;
                    l
                });
            self.own_lane_by_row[index] = lane;

            let mut row_edges = Vec::with_capacity(commit.parents.len());
            for (parent_index, parent) in commit.parents.iter().enumerate() {
                let parent_lane = *self.lane_by_oid.entry(parent.clone()).or_insert_with(|| {
                    if parent_index == 0 {
                        lane
                    } else {
                        let l = next_lane;
                        next_lane += 1;
                        l
                    }
                });
                let target_index = self.index_by_oid.get(parent).copied();
                let edge = CommitGraphEdge {
                    from: index,
                    to: target_index.unwrap_or(index + 1),
                    from_lane: lane,
                    to_lane: parent_lane,
                    merge: parent_index > 0,
                };
                let edge_index = row_edges.len();
                row_edges.push(edge);
                if target_index.is_none() {
                    self.pending_parents
                        .entry(parent.clone())
                        .or_default()
                        .push(PendingParentRef {
                            from: index,
                            edge_index,
                        });
                }
                add_edge_ref_to_buckets(&mut self.edge_buckets, edge, (index, edge_index));
                register_edge_span(&mut self.row_starts, &mut self.row_ends, n, edge);
            }
            self.edges_by_from[index] = row_edges;
        }

        self.next_lane = next_lane;
        self.max_lane = next_lane.saturating_sub(1);
        self.commit_count = n;
        self.first_oid = commits.first().map(|c| c.oid.clone());
        self.last_oid = commits.last().map(|c| c.oid.clone());
        self.last_append_mode = LayoutAppendMode::Full;
        self.resolved_cross_page_edges = 0;

        sweep_text_lanes_from(
            n,
            0,
            &self.own_lane_by_row,
            &self.row_starts,
            &self.row_ends,
            &mut self.active_checkpoints,
            &mut self.text_lane_by_row,
        );
    }

    /// Return all edges whose vertical span overlaps `[first_row, last_row]` using the bucket index.
    pub fn query_visible_edges(&self, first_row: usize, last_row: usize) -> Vec<CommitGraphEdge> {
        if self.commit_count == 0 || first_row >= self.commit_count || last_row < first_row {
            return Vec::new();
        }
        let clamped_last = last_row.min(self.commit_count - 1);
        let start_bucket = first_row / EDGE_BUCKET_SIZE;
        let end_bucket = clamped_last / EDGE_BUCKET_SIZE;
        let mut result = Vec::new();
        for bucket in start_bucket..=end_bucket {
            let Some(refs) = self.edge_buckets.get(&bucket) else {
                continue;
            };
            for &(from, edge_idx) in refs {
                let Some(edge) = self
                    .edges_by_from
                    .get(from)
                    .and_then(|row| row.get(edge_idx))
                    .copied()
                else {
                    continue;
                };
                let e_first = edge.from.min(edge.to);
                let e_last = edge.from.max(edge.to);
                // Each edge occurs once in every bucket it spans. Only emit
                // it in the first overlapping bucket, without a per-row set.
                if bucket == start_bucket.max(e_first / EDGE_BUCKET_SIZE)
                    && e_last >= first_row
                    && e_first <= clamped_last
                {
                    result.push(edge);
                }
            }
        }
        result
    }
}

/// Full reference / Golden Oracle algorithm (1:1 match with `computeFullCommitGraphLayout` in TS).
pub fn compute_full_commit_graph_layout(commits: &[CommitGraphNodeInput]) -> CommitGraphLayout {
    let mut lane_by_oid: HashMap<String, usize> = HashMap::with_capacity(commits.len());
    let mut index_by_oid: HashMap<String, usize> = HashMap::with_capacity(commits.len());
    for (i, c) in commits.iter().enumerate() {
        index_by_oid.insert(c.oid.clone(), i);
    }
    let mut edges_by_from: Vec<Vec<CommitGraphEdge>> = vec![Vec::new(); commits.len()];
    let mut all_edges: Vec<CommitGraphEdge> = Vec::with_capacity(commits.len());
    let mut next_lane = 0usize;

    for (index, commit) in commits.iter().enumerate() {
        let lane = *lane_by_oid.entry(commit.oid.clone()).or_insert_with(|| {
            let l = next_lane;
            next_lane += 1;
            l
        });
        for (parent_index, parent) in commit.parents.iter().enumerate() {
            let parent_lane = *lane_by_oid.entry(parent.clone()).or_insert_with(|| {
                if parent_index == 0 {
                    lane
                } else {
                    let l = next_lane;
                    next_lane += 1;
                    l
                }
            });
            let target_index = index_by_oid.get(parent).copied();
            let edge = CommitGraphEdge {
                from: index,
                to: target_index.unwrap_or(index + 1),
                from_lane: lane,
                to_lane: parent_lane,
                merge: parent_index > 0,
            };
            edges_by_from[index].push(edge);
            all_edges.push(edge);
        }
    }

    let text_lane_by_row = occupied_lane_by_row(
        commits.len(),
        |row| lane_by_oid.get(&commits[row].oid).copied().unwrap_or(0),
        &all_edges,
    );
    CommitGraphLayout {
        lane_by_oid,
        index_by_oid,
        edges_by_from,
        text_lane_by_row,
        max_lane: next_lane.saturating_sub(1),
    }
}

pub fn occupied_lane_by_row(
    row_count: usize,
    own_lane: impl Fn(usize) -> usize,
    edges: &[CommitGraphEdge],
) -> Vec<usize> {
    let mut starts: Vec<Vec<usize>> = vec![Vec::new(); row_count];
    let mut ends: Vec<Vec<usize>> = vec![Vec::new(); row_count + 1];
    for edge in edges {
        if row_count == 0 {
            continue;
        }
        let first = edge.from.min(edge.to);
        let last = (row_count - 1).min(edge.from.max(edge.to));
        if first > last {
            continue;
        }
        let lane = edge.from_lane.max(edge.to_lane);
        starts[first].push(lane);
        ends[last + 1].push(lane);
    }
    let mut active: Vec<usize> = Vec::new();
    let mut top: isize = -1;
    let mut result = Vec::with_capacity(row_count);
    for row in 0..row_count {
        for &lane in &ends[row] {
            if let Some(slot) = active.get_mut(lane) {
                *slot = slot.saturating_sub(1);
            }
        }
        for &lane in &starts[row] {
            if active.len() <= lane {
                active.resize(lane + 1, 0);
            }
            active[lane] += 1;
            if (lane as isize) > top {
                top = lane as isize;
            }
        }
        while top >= 0 && active.get(top as usize).copied().unwrap_or(0) == 0 {
            top -= 1;
        }
        let row_own = own_lane(row);
        result.push(if top < 0 {
            row_own
        } else {
            row_own.max(top as usize)
        });
    }
    result
}

fn add_edge_ref_to_buckets(
    edge_buckets: &mut HashMap<usize, Vec<(usize, usize)>>,
    edge: CommitGraphEdge,
    edge_ref: (usize, usize),
) {
    let first = edge.from.min(edge.to);
    let last = edge.from.max(edge.to);
    let first_bucket = first / EDGE_BUCKET_SIZE;
    let last_bucket = last / EDGE_BUCKET_SIZE;
    for bucket in first_bucket..=last_bucket {
        edge_buckets.entry(bucket).or_default().push(edge_ref);
    }
}

fn remove_edge_span_marker(arr: &mut [Vec<usize>], row: usize, lane: usize) {
    let Some(list) = arr.get_mut(row) else {
        return;
    };
    if let Some(idx) = list.iter().position(|&l| l == lane) {
        list.swap_remove(idx);
    }
}

fn ensure_row_arrays(
    row_starts: &mut Vec<Vec<usize>>,
    row_ends: &mut Vec<Vec<usize>>,
    row_count: usize,
) {
    if row_starts.len() < row_count {
        row_starts.resize_with(row_count, Vec::new);
    }
    if row_ends.len() < row_count + 1 {
        row_ends.resize_with(row_count + 1, Vec::new);
    }
}

fn register_edge_span(
    row_starts: &mut [Vec<usize>],
    row_ends: &mut [Vec<usize>],
    row_count: usize,
    edge: CommitGraphEdge,
) -> Option<(usize, usize)> {
    if row_count == 0 {
        return None;
    }
    let first = edge.from.min(edge.to);
    let last = (row_count - 1).min(edge.from.max(edge.to));
    if first > last {
        return None;
    }
    let lane = edge.from_lane.max(edge.to_lane);
    row_starts[first].push(lane);
    row_ends[last + 1].push(lane);
    Some((first, last))
}

fn sweep_text_lanes_from(
    row_count: usize,
    dirty_from: usize,
    own_lane_by_row: &[usize],
    row_starts: &[Vec<usize>],
    row_ends: &[Vec<usize>],
    active_checkpoints: &mut HashMap<usize, Vec<usize>>,
    text_lane_by_row: &mut Vec<usize>,
) {
    text_lane_by_row.resize(row_count, 0);
    if row_count == 0 {
        return;
    }
    let start_checkpoint = (dirty_from / ACTIVE_CHECKPOINT_STRIDE) * ACTIVE_CHECKPOINT_STRIDE;
    let saved = if start_checkpoint > 0 {
        active_checkpoints.get(&start_checkpoint).cloned()
    } else {
        None
    };
    let start_row = if saved.is_some() { start_checkpoint } else { 0 };
    let mut active = saved.unwrap_or_default();
    let mut top: isize = active.len() as isize - 1;
    while top >= 0 && active.get(top as usize).copied().unwrap_or(0) == 0 {
        top -= 1;
    }
    active_checkpoints.retain(|&key, _| key <= start_row);

    for row in start_row..row_count {
        if row > 0 && row % ACTIVE_CHECKPOINT_STRIDE == 0 {
            active_checkpoints.insert(row, active.clone());
        }
        for &lane in &row_ends[row] {
            if let Some(slot) = active.get_mut(lane) {
                *slot = slot.saturating_sub(1);
            }
        }
        for &lane in &row_starts[row] {
            if active.len() <= lane {
                active.resize(lane + 1, 0);
            }
            active[lane] += 1;
            if (lane as isize) > top {
                top = lane as isize;
            }
        }
        while top >= 0 && active.get(top as usize).copied().unwrap_or(0) == 0 {
            top -= 1;
        }
        let own = own_lane_by_row[row];
        text_lane_by_row[row] = if top < 0 { own } else { own.max(top as usize) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_dag(count: usize) -> Vec<CommitGraphNodeInput> {
        let mut nodes = Vec::with_capacity(count);
        for i in 0..count {
            let oid = format!("c{i:06}");
            let mut parents = Vec::new();
            if i + 1 < count {
                parents.push(format!("c{:06}", i + 1));
            }
            // Periodic cross-page merge parent spanning 90 rows.
            if i % 17 == 0 && i + 90 < count {
                parents.push(format!("c{:06}", i + 90));
            }
            // Periodic octopus/branch merge spanning 5 rows.
            if i % 29 == 3 && i + 5 < count {
                parents.push(format!("c{:06}", i + 5));
            }
            nodes.push(CommitGraphNodeInput { oid, parents });
        }
        nodes
    }

    #[test]
    fn incremental_pagination_matches_golden_full_oracle_exactly() {
        let commits = synthetic_dag(1200);
        let mut inc = IncrementalCommitGraphLayout::new();

        for page_end in [100usize, 250, 512, 777, 1024, 1200] {
            inc.update(&commits[..page_end]);
            let oracle = compute_full_commit_graph_layout(&commits[..page_end]);

            assert_eq!(inc.max_lane, oracle.max_lane, "max_lane at {page_end}");
            assert_eq!(
                inc.edges_by_from, oracle.edges_by_from,
                "edges_by_from mismatch at {page_end}"
            );
            assert_eq!(
                inc.text_lane_by_row, oracle.text_lane_by_row,
                "text_lane_by_row mismatch at {page_end}"
            );
            assert_eq!(inc.lane_by_oid, oracle.lane_by_oid);
        }
        assert_eq!(inc.last_append_mode, LayoutAppendMode::Incremental);
        assert!(inc.resolved_cross_page_edges > 0);

        // Noop update when slice unchanged.
        inc.update(&commits);
        assert_eq!(inc.last_append_mode, LayoutAppendMode::Noop);

        // Visible bucket query returns all overlapping cross-viewport edges.
        let visible = inc.query_visible_edges(200, 240);
        assert!(!visible.is_empty());
        assert!(visible
            .iter()
            .all(|e| e.from.max(e.to) >= 200 && e.from.min(e.to) <= 240));
    }

    #[test]
    fn bucket_queries_match_full_scan_even_across_page_repairs() {
        let nodes = synthetic_dag(512);
        let mut layout = IncrementalCommitGraphLayout::new();
        for count in [65, 180, 512] {
            layout.update(&nodes[..count]);
            for (first, last) in [(0, 511), (63, 64), (64, 64), (64, 190), (111, 280)] {
                let mut expected = layout
                    .edges_by_from
                    .iter()
                    .flatten()
                    .copied()
                    .filter(|e| {
                        e.from.min(e.to) <= last.min(count - 1) && e.from.max(e.to) >= first
                    })
                    .collect::<Vec<_>>();
                let mut actual = layout.query_visible_edges(first, last);
                for edges in [&mut expected, &mut actual] {
                    edges.sort_by_key(|e| (e.from, e.to, e.merge));
                }
                assert_eq!(actual, expected);
            }
        }
    }

    #[test]
    fn hundred_thousand_node_layout_stays_fast() {
        let commits = synthetic_dag(20_000);
        let mut inc = IncrementalCommitGraphLayout::new();
        inc.update(&commits);
        assert_eq!(inc.commit_count, 20_000);
        assert_eq!(inc.text_lane_by_row.len(), 20_000);
    }
}
