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

export interface DiffOpenResultDto {
  sessionId: string;
  path: string;
  scope: string;
  rows: number;
  addedCount: number;
  removedCount: number;
  buildMs: number;
}

export interface ImageDiffDto {
  path: string;
  mediaType: string;
  oldDataUri: string;
  newDataUri: string;
  oldBytes: number;
  newBytes: number;
}

export interface BlameLineDto {
  lineNumber: number;
  commitOid: string;
  shortOid: string;
  authorName: string;
  committedAtMs: number;
  summary: string;
}

export interface CommitFileStatDto {
  path: string;
  additions: number;
  deletions: number;
}

export interface CommitDetailDto {
  repoId: string;
  oid: string;
  shortOid: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  committedAtMs: number;
  message: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  files: CommitFileStatDto[];
}

export interface CommitPatchDto {
  oid: string;
  suggestedFilename: string;
  content: string;
}

export interface IgnoreRuleDto {
  repoId: string;
  line: string;
  file: string;
  alreadyPresent: boolean;
}

export interface CommitSuggestionDto {
  text: string;
  source: "ai" | "local" | string;
  model: string;
  fileCount: number;
}

export interface WorktreeDto {
  path: string;
  head: string;
  branch: string;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  isCurrent: boolean;
  isMain: boolean;
  isDirty: boolean;
}

export interface TagDto {
  name: string;
  targetOid: string;
  shortOid: string;
  annotated: boolean;
  taggerName: string;
  createdAtMs: number;
  message: string;
}

export interface ReflogEntryDto {
  index: number;
  oid: string;
  shortOid: string;
  selector: string;
  message: string;
  createdAtMs: number;
}

export interface BackupRefDto {
  reference: string;
  oid: string;
  shortOid: string;
  kind: string;
  subject: string;
  createdAtMs: number;
}

export interface ReflogPageDto {
  reference: string;
  nextOffset: number;
  entries: ReflogEntryDto[];
  backups: BackupRefDto[];
}

export interface SubmoduleDto {
  name: string;
  path: string;
  url: string;
  recordedOid: string;
  checkedOutOid: string;
  state: "uninitialized" | "upToDate" | "outOfDate" | "conflicted" | string;
}

export interface CompareCommitDto {
  oid: string;
  shortOid: string;
  subject: string;
  authorName: string;
  authoredAtMs: number;
}

export interface CompareFileDto {
  path: string;
  originalPath: string;
  kind: string;
}

export interface CompareResultDto {
  base: string;
  head: string;
  baseOid: string;
  headOid: string;
  fromOid: string;
  mergeBaseOid: string;
  onlyInBase: CompareCommitDto[];
  onlyInHead: CompareCommitDto[];
  files: CompareFileDto[];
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
  openScopedFileDiff(
    repoId: string,
    path: string,
    scope: "workingTree" | "index" | "commit",
    fullFile: boolean,
    readOnly: boolean,
  ): Promise<DiffOpenResultDto>;
  openCommitFileDiff(
    repoId: string,
    oid: string,
    path: string,
    fullFile: boolean,
    readOnly: boolean,
  ): Promise<DiffOpenResultDto>;
  openRangeFileDiff(
    repoId: string,
    fromOid: string,
    toOid: string,
    path: string,
    fullFile: boolean,
    readOnly: boolean,
  ): Promise<DiffOpenResultDto>;
  readImageDiff(
    repoId: string,
    path: string,
    scope: "workingTree" | "index" | "commit",
    commitOid: string,
    readOnly: boolean,
  ): Promise<ImageDiffDto>;
  readFileBlame(
    repoId: string,
    path: string,
    revision: string,
    readOnly: boolean,
  ): Promise<BlameLineDto[]>;
  listDiffWindowStatusPaths(repoId: string): Promise<string[]>;
  readDiffOutline(sessionId: string): StructureOutlineItemDto[];
  stageSelectedDiffLines(
    repoId: string,
    sessionId: string,
    scope: "workingTree" | "index",
    unstage: boolean,
  ): Promise<TaskDto>;
  discardFileChanges(repoId: string, path: string): Promise<TaskDto>;
  undoRecentOperation(repoId: string): Promise<TaskDto>;
  previewIgnoreRule(
    repoId: string,
    path: string,
    mode: "file" | "extension" | "folder",
    target: "gitignore" | "exclude",
  ): Promise<IgnoreRuleDto>;
  addIgnoreRule(
    repoId: string,
    path: string,
    mode: "file" | "extension" | "folder",
    target: "gitignore" | "exclude",
  ): Promise<IgnoreRuleDto>;
  quickShelve(repoId: string, name: string, paths: string[]): Promise<TaskDto>;
  generateCommitMessage(repoId: string, summaryMode: boolean): Promise<CommitSuggestionDto>;
  fetchRepo(repoId: string, prune: boolean, all: boolean): Promise<TaskDto>;
  pushRepo(repoId: string): Promise<TaskDto>;
  pullRepo(repoId: string): Promise<TaskDto>;
  listBranches(repoId: string): Promise<BranchDto[]>;
  switchBranch(repoId: string, name: string, remote: boolean, commit: boolean): Promise<TaskDto>;
  createBranch(
    repoId: string,
    name: string,
    checkout: boolean,
    startPoint: string,
  ): Promise<TaskDto>;
  deleteBranch(repoId: string, name: string, allowUnmerged: boolean): Promise<TaskDto>;
  setBranchFavorite(repoId: string, fullName: string, favorite: boolean): Promise<boolean>;
  listWorktrees(repoId: string): Promise<WorktreeDto[]>;
  addWorktree(
    repoId: string,
    branch: string,
    path: string,
    fromRemote: boolean,
  ): Promise<TaskDto>;
  removeWorktree(repoId: string, path: string, force: boolean): Promise<TaskDto>;
  listTags(repoId: string, filter: string): Promise<TagDto[]>;
  createTag(repoId: string, oid: string, name: string, message: string): Promise<TagDto>;
  deleteTag(repoId: string, name: string, expectedTargetOid: string): Promise<boolean>;
  readReflog(
    repoId: string,
    reference: string,
    offset: number,
    limit: number,
  ): Promise<ReflogPageDto>;
  listSubmodules(repoId: string): Promise<SubmoduleDto[]>;
  updateSubmodules(repoId: string, paths: string[], init: boolean): Promise<TaskDto>;
  compareRevisions(
    repoId: string,
    base: string,
    head: string,
    twoDot: boolean,
    readOnly: boolean,
  ): Promise<CompareResultDto>;
  startCommitWorkflow(
    repoId: string,
    action: "merge" | "cherryPick" | "revert",
    targetOid: string,
    mainline: number,
  ): Promise<TaskDto>;
  startReset(repoId: string, targetOid: string, mode: "soft" | "mixed" | "hard"): Promise<TaskDto>;
  loadHistory(
    repoId: string,
    offset: number,
    limit: number,
    branchFilter: string,
    searchQuery: string,
  ): Promise<HistoryPageMetaDto>;
  loadHistoryFiltered(
    repoId: string,
    offset: number,
    limit: number,
    branchFilter: string,
    messageQuery: string,
    authorQuery: string,
    pathQuery: string,
  ): Promise<HistoryPageMetaDto>;
  readCommitDetail(repoId: string, oid: string, readOnly: boolean): Promise<CommitDetailDto>;
  readCommitPatch(repoId: string, oid: string): Promise<CommitPatchDto>;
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
  openDiffWindow(
    repoId: string,
    path: string,
    scope: "workingTree" | "index" | "commit" | "range",
    commitOid: string,
    fromOid: string,
    toOid: string,
  ): boolean;
  setNativeTheme(dark: boolean): boolean;
  chooseFolder(title: string): Promise<string>;
  saveTextFile(suggestedName: string, content: string): Promise<string>;
  copyToClipboard(text: string): boolean;
  revealInFolder(path: string): boolean;
  openExternalUrl(url: string): boolean;
  on(event: "change", listener: (state: DesktopState) => void): () => void;
  onRepoEvent(repoId: string, listener: (event: RepoEventDto) => void): () => void;
  onGlobalEvent(listener: (event: RepoEventDto) => void): () => void;
}

const nativeCore = nativeModule<{ GitCrest: GitCrestNativeApi }>("gitcrest/core");
export const GitCrest = nativeCore.GitCrest;

export const NativeDiffView = nativeComponent<
  {
    sessionId: string;
    layout: "split" | "unified";
    interactiveStaging: boolean;
    scrollToLine?: number;
  },
  { selectLine: { rowIndex: number; selected: boolean; selectedCount: number } }
>("gitcrest.diffView", {
  props: ["sessionId", "layout", "interactiveStaging", "scrollToLine"],
  events: ["selectLine"],
});

export const NativeCommitGraph = nativeComponent<
  { graphId: string; selectedOid: string },
  {
    selectCommit: { oid: string; row: number; subject: string };
    contextCommit: { oid: string; row: number; subject: string };
  }
>("gitcrest.commitGraph", {
  props: ["graphId", "selectedOid"],
  events: ["selectCommit", "contextCommit"],
});

export const NativeConflictView = nativeComponent<
  { sessionId: string; revision: number },
  { dirtyChange: { dirty: boolean; remainingBlocks: number } }
>("gitcrest.conflictView", {
  props: ["sessionId", "revision"],
  events: ["dirtyChange"],
});

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

export function isComparableImagePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTS.has(path.slice(dot + 1).toLowerCase());
}

/** Decode a `file:///` URI dropped onto the window into a local OS path. */
export function fileUriToLocalPath(uri: string): string {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) return trimmed;
  let rest = trimmed.slice("file://".length);
  if (rest.startsWith("localhost/")) {
    rest = rest.slice("localhost".length);
  }
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // keep raw if malformed percent-encoding
  }
  // Windows drive path: `/C:/Users/...` -> `C:\Users\...`
  if (/^\/[a-zA-Z]:\//.test(rest)) {
    return rest.slice(1).replace(/\//g, "\\");
  }
  return rest;
}
