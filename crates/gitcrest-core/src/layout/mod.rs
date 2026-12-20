pub mod commit_graph_layout;
pub mod conflict_buffer;

pub use commit_graph_layout::{
    compute_full_commit_graph_layout, occupied_lane_by_row, CommitGraphEdge, CommitGraphLayout,
    CommitGraphNodeInput, IncrementalCommitGraphLayout, LayoutAppendMode,
};
pub use conflict_buffer::{
    apply_smart_merge, base_for_block, choice_text, count_conflicts, diff_lines,
    find_conflict_blocks, line_ending_signature, merge3, render_merge3, replace_conflict_block,
    restore_line_endings, smart_merge, smart_merge_block, split_lines, BlockChoice, ConflictBlock,
    ConflictBuffer, LineHunk, Merge3Region, NonConflictingMode, SmartMergeOutcome,
};
