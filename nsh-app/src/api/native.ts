// Typed bridge to GitCrest's in-process Rust native module (`gitcrest/core`)
// and 120Hz GPUI native views (`gitcrest.diffView`, `gitcrest.commitGraph`, `gitcrest.conflictView`).

import { nativeComponent, nativeModule } from "nsh";

export interface DesktopState {
  revision: number;
  repoId: string;
  repoPath: string;
  branch: string;
  totalFiles: number;
  totalBranches: number;
  openMs: number;
  activeDiffSession: string;
  activeDiffPath: string;
  activeDiffRows: number;
  activeDiffBuildMs: number;
  activeGraphId: string;
  activeGraphCommits: number;
  activeGraphLayoutMs: number;
  activeConflictSession: string;
  activeConflictBlocks: number;
  activeConflictDirty: boolean;
  activeConflictEol: string;
  coldStartMs: number;
}

export interface RepositoryDto {
  repoId: string;
  path: string;
  name: string;
  head: string;
  branch: string;
  detached: boolean;
  isFavorite: boolean;
  state: string;
  availability: string;
  lastAccessedAt: number;
}

export interface VirtualStatusRow {
  rowId: string;
  kind: "group" | "dir" | "file" | string;
  group: "conflicted" | "staged" | "unstaged" | "untracked" | string;
  label: string;
  path: string;
  parentDir: string;
  depth: number;
  expanded: boolean;
  fileCount: number;
  statusCode: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  selectedForCommit: boolean;
}

export interface StatusSummaryDto {
  repoId: string;
  totalFiles: number;
  visibleRows: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  selectedCount: number;
  hasSensitiveSelected: boolean;
  treeMode: boolean;
  filterQuery: string;
}

export interface BranchDto {
  name: string;
  fullName: string;
  kind: "local" | "remote" | string;
  oid: string;
  isCurrent: boolean;
  isFavorite: boolean;
  ahead: number;
  behind: number;
  upstream: string;
  worktreePath: string;
}

export interface HistoryPageMetaDto {
  graphId: string;
  repoId: string;
  totalLoaded: number;
  nextOffset: number;
  searchPending: boolean;
  layoutMs: number;
}

export interface CommitRowDto {
  oid: string;
  shortOid: string;
  subject: string;
  author: string;
  timeAgo: string;
  isHead: boolean;
  isMerge: boolean;
  refsLabel: string;
}

export interface StructureOutlineItemDto {
  id: string;
  name: string;
  kind: string;
  status: "added" | "removed" | "modified" | string;
  depth: number;
  anchorLine: number;
  detail: string;
  atomCount: number;
}

export interface ConflictSessionMetaDto {
  sessionId: string;
  repoId: string;
  taskId: string;
  path: string;
  isText: boolean;
  remainingBlocks: number;
  dirty: boolean;
  eolSummary: string;
}

export interface TaskDto {
  taskId: string;
  repoId: string;
  operation: string;
  status: "queued" | "running" | "waitingForInput" | "succeeded" | "failed" | "cancelled" | string;
  phase: string;
  progress: number;
  message: string;
  updatedAtMs: number;
}

export interface RepoEventDto {
  seq: number;
  repoId: string;
  eventType: string;
  fullRefresh: boolean;
  changedPathsCount: number;
  occurredAtMs: number;
}

export interface GitCrestNativeApi {
  snapshot(): DesktopState;
  listRepositories(): Promise<RepositoryDto[]>;
  initializeRepo(path: string): Promise<RepositoryDto>;
  removeRepo(repoId: string): Promise<boolean>;
  setRepoFavorite(repoId: string, favorite: boolean): Promise<boolean>;
  openRepo(path: string): Promise<DesktopState>;
  refreshStatus(repoId: string, force: boolean): Promise<StatusSummaryDto>;
  statusSummary(repoId: string): StatusSummaryDto;
  readVisibleStatusRows(repoId: string, start: number, count: number): VirtualStatusRow[];
  toggleCommitSelection(repoId: string, path: string): StatusSummaryDto;
  toggleGroupSelection(
    repoId: string,
    group: string,
    dirPrefix: string,
    selected: boolean,
  ): StatusSummaryDto;
  selectAllForCommit(repoId: string, selected: boolean): StatusSummaryDto;
  toggleStatusRowExpanded(repoId: string, rowId: string): StatusSummaryDto;
  setStatusFilter(repoId: string, query: string, treeMode: boolean): StatusSummaryDto;
  submitCommit(
    repoId: string,
    message: string,
    amend: boolean,
    signOff: boolean,
    sign: boolean,
    expectedHead: string,
    requestId: string,
  ): Promise<TaskDto>;
  runStaging(
    repoId: string,
    action: "stageAll" | "unstageAll" | "stagePaths" | "unstagePaths" | "stageFile" | "unstageFile",
    paths: string[],
  ): Promise<TaskDto>;
  openFileDiff(path: string): Promise<DesktopState>;
  openRepoFileDiff(repoId: string, path: string, fullFile: boolean): Promise<DesktopState>;
  readDiffOutline(sessionId: string): StructureOutlineItemDto[];
  listBranches(repoId: string): Promise<BranchDto[]>;
  loadHistory(
    repoId: string,
    offset: number,
    limit: number,
    branchFilter: string,
    searchQuery: string,
  ): Promise<HistoryPageMetaDto>;
  readCommitSlice(graphId: string, start: number, count: number): CommitRowDto[];
  openConflictSession(
    repoId: string,
    taskId: string,
    path: string,
  ): Promise<ConflictSessionMetaDto>;
  listTasks(): Promise<TaskDto[]>;
  loadBenchmarkDiff(lines: number): DesktopState;
  loadBenchmarkGraph(commits: number): DesktopState;
  conflictAction(
    action: "ours" | "theirs" | "both" | "smartMerge" | "undo" | "redo",
    blockIndex: number,
  ): DesktopState;
  on(event: "change", listener: (state: DesktopState) => void): () => void;
  onRepoEvent(repoId: string, listener: (event: RepoEventDto) => void): () => void;
  onGlobalEvent(listener: (event: RepoEventDto) => void): () => void;
}

const nativeCore = nativeModule<{ GitCrest: GitCrestNativeApi }>("gitcrest/core");
export const GitCrest = nativeCore.GitCrest;

export const NativeDiffView = nativeComponent<
  { sessionId: string; layout: "split" | "unified"; interactiveStaging: boolean },
  { selectLine: { rowIndex: number; selected: boolean; selectedCount: number } }
>("gitcrest.diffView", {
  props: ["sessionId", "layout", "interactiveStaging"],
  events: ["selectLine"],
});

export const NativeCommitGraph = nativeComponent<
  { graphId: string; selectedOid: string },
  { selectCommit: { oid: string; row: number; subject: string } }
>("gitcrest.commitGraph", {
  props: ["graphId", "selectedOid"],
  events: ["selectCommit"],
});

export const NativeConflictView = nativeComponent<
  { sessionId: string; revision: number },
  { dirtyChange: { dirty: boolean; remainingBlocks: number } }
>("gitcrest.conflictView", {
  props: ["sessionId", "revision"],
  events: ["dirtyChange"],
});
