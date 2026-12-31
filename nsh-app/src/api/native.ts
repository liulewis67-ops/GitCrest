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

export interface StatusRowDto {
  path: string;
  statusCode: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface StatusSummaryDto {
  repoId: string;
  rowsRevision: number;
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
  operation: string;
  headOid: string;
  resultRevision: string;
  isText: boolean;
  oursPresent: boolean;
  theirsPresent: boolean;
  remainingBlocks: number;
  dirty: boolean;
  eolSummary: string;
}

export interface WorkflowParentDto {
  mainline: number;
  oid: string;
  subject: string;
}

export interface WorkflowPreflightDto {
  repoId: string;
  action: string;
  headOid: string;
  headIdentityKind: string;
  headIdentityRef: string;
  currentBranch: string;
  targetOid: string;
  targetSubject: string;
  targetParents: WorkflowParentDto[];
  requiresMainline: boolean;
  operationInProgress: string;
  isClean: boolean;
  dirtyPaths: string[];
  omittedDirtyPathCount: number;
  conflictedPaths: string[];
  canStart: boolean;
  mergeKind: string;
  incomingCommitCount: number;
}

export interface WorkflowAdoptionDto {
  adopted: boolean;
  taskId: string;
  operation: string;
}

export interface WorkflowRecoveryDto {
  repoId: string;
  taskId: string;
  operation: string;
  headOid: string;
  dirtyPaths: string[];
  conflictedPaths: string[];
  omittedConflictedPathCount: number;
  canContinue: boolean;
  canSkip: boolean;
  canAbort: boolean;
}

export interface ConflictSuggestionDto {
  provider: string;
  model: string;
  response: string;
  usedFallback: boolean;
}

export interface ConflictActionStateDto {
  sessionId: string;
  remainingBlocks: number;
  dirty: boolean;
  eolSummary: string;
  revision: number;
}

export interface RebaseCommitDto {
  oid: string;
  subject: string;
}

export interface RebasePreviewDto {
  repoId: string;
  headOid: string;
  ontoOid: string;
  currentBranch: string;
  commits: RebaseCommitDto[];
  omittedCommitCount: number;
  publishedCommitOids: string[];
  dirtyPaths: string[];
  operationInProgress: string;
  previewRevision: string;
  canStart: boolean;
}

export interface ResetPreviewDto {
  repoId: string;
  expectedHeadOid: string;
  targetOid: string;
  currentBranch: string;
  mode: string;
  commitsRemoved: number;
  commitsAdded: number;
  affectedPaths: string[];
  omittedPathCount: number;
  dirtyPaths: string[];
  operationInProgress: string;
  previewRevision: string;
  canStart: boolean;
}

export interface DurableOperationDto {
  operationId: string;
  repoId: string;
  commandLabel: string;
  phase: string;
  status: string;
  waitReason: string;
  failureCode: string;
  retainedBackupCount: number;
  version: number;
  allowedActions: string[];
  updatedAtMs: number;
}

export interface OperationActionResultDto {
  submitted: boolean;
  taskId: string;
  status: string;
}

export interface PullPreflightDto {
  repoId: string;
  localBranch: string;
  remoteName: string;
  remoteBranch: string;
  localOid: string;
  trackingOid: string;
  ahead: number;
  behind: number;
  isClean: boolean;
  mergeRequiresPreservation: boolean;
  dirtyPaths: string[];
  omittedDirtyPathCount: number;
  hasConflicts: boolean;
  operationInProgress: boolean;
  canPullMerge: boolean;
  canPullRebase: boolean;
}

export interface PushCommitDto {
  oid: string;
  subject: string;
}

export interface PushPreflightDto {
  repoId: string;
  localBranch: string;
  remoteName: string;
  remoteBranch: string;
  localOid: string;
  expectedRemoteOid: string;
  setUpstream: boolean;
  ahead: number;
  behind: number;
  commitsToPush: PushCommitDto[];
  overwrittenCommitCount: number;
  changedPaths: string[];
  changedPathCount: number;
}

export interface RemoteItemDto {
  name: string;
  fetchUrl: string;
  pushUrl: string;
  isDefault: boolean;
}

export interface RemoteListDto {
  repoId: string;
  defaultRemote: string;
  remotes: RemoteItemDto[];
}

export interface RemoteTagPreviewDto {
  repoId: string;
  remoteName: string;
  name: string;
  remoteOid: string;
  localOid: string;
  sameAsLocal: boolean;
}

export interface ShelfItemDto {
  shelfId: string;
  repoId: string;
  name: string;
  description: string;
  paths: string[];
  scope: string;
  headOid: string;
  createdAtMs: number;
}

export interface ShelfApplyPreviewDto {
  shelfId: string;
  expectedHeadOid: string;
  previewRevision: string;
  canApplyCleanly: boolean;
  canApplyWithConflicts: boolean;
}

export interface ShelfDetailDto {
  shelfId: string;
  name: string;
  description: string;
  paths: string[];
  patch: string;
}

export interface StashItemDto {
  index: number;
  oid: string;
  baseOid: string;
  branch: string;
  message: string;
  createdAtMs: number;
}

export interface StashPreviewDto {
  oid: string;
  index: number;
  headOid: string;
  baseOid: string;
  paths: string[];
  omittedPathCount: number;
  canApply: boolean;
  overlappingDirtyPaths: string[];
  operationInProgress: boolean;
  patch: string;
}

export interface StashImportDto {
  repoId: string;
  shelfId: string;
  name: string;
  pathCount: number;
  dropped: boolean;
}

export interface PipelineImportDto {
  imported: PipelineRuleDto[];
  rules: PipelineRuleDto[];
}

export interface PipelineTargetDto {
  branch: string;
  remote: string;
}

export interface PipelineCommandDto {
  program: string;
  args: string[];
  timeoutSeconds: number;
}

export interface PipelineRuleDto {
  ruleId: string;
  name: string;
  enabled: boolean;
  triggerKind: "afterPush" | "afterCommit" | string;
  branchPattern: string;
  targets: PipelineTargetDto[];
  commands: PipelineCommandDto[];
  mergeMode: string;
  commitMessageTemplate: string;
  pushAfterMerge: boolean;
  onConflict: string;
  afterConflictResolved: string;
  confirmation: string;
}

export interface PipelineStepDto {
  position: number;
  targetBranch: string;
  remote: string;
  state: string;
  mergeOid: string;
  repoContext: string;
  message: string;
  workspaceFailed: boolean;
}

export interface PipelineRunDto {
  runId: string;
  repoId: string;
  ruleId: string;
  ruleName: string;
  sourceBranch: string;
  sourceOid: string;
  executionMode: string;
  status: string;
  createdAtMs: number;
  updatedAtMs: number;
  steps: PipelineStepDto[];
  recovery: string;
  shelfPending: boolean;
}

export interface IdentityDto {
  name: string;
  email: string;
}

export interface SigningDto {
  enabled: boolean;
  format: string;
  signingKey: string;
  program: string;
  configured: boolean;
}

export interface SigningTestDto {
  ok: boolean;
  format: string;
  message: string;
  detail: string;
}

export interface AccountItemDto {
  accountId: string;
  provider: string;
  host: string;
  login: string;
  displayName: string;
  authKind: string;
  state: string;
  selected: boolean;
}

export interface CredentialStatusDto {
  host: string;
  username: string;
  isConfigured: boolean;
}

export interface AiProviderDto {
  id: string;
  name: string;
  apiFormat: string;
  baseUrl: string;
  model: string;
  maxOutputTokens: number;
  hasApiKey: boolean;
  isLocal: boolean;
}

export interface DeviceFlowDto {
  flowId: string;
  provider: string;
  host: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresAtMs: number;
  status: "pending" | "completed" | "denied" | "expired" | "failed" | string;
  accountId: string;
  accountLogin: string;
  errorMessage: string;
}

export interface AiProviderTestDto {
  model: string;
  response: string;
}

export interface BranchSwitchPreflightDto {
  repoId: string;
  current: string;
  target: string;
  localBranch: string;
  createsLocalBranch: boolean;
  detached: boolean;
  isClean: boolean;
  dirtyFiles: string[];
  potentiallyOverwrittenPaths: string[];
}

export interface RemoteBranchDeletePreviewDto {
  repoId: string;
  remoteName: string;
  remoteBranch: string;
  targetRef: string;
  expectedRemoteOid: string;
  commitsOnlyOnRemote: number;
  affectedPaths: string[];
  omittedPathCount: number;
  previewRevision: string;
  canDelete: boolean;
}

export interface AiSettingsDto {
  activeProviderId: string;
  providers: AiProviderDto[];
  configPath: string;
}

export interface TaskDto {
  taskId: string;
  repoId: string;
  targetPath: string;
  resultRepoId: string;
  operation: string;
  status: "queued" | "running" | "waitingForInput" | "succeeded" | "failed" | "cancelled" | string;
  phase: string;
  hasProgress: boolean;
  progress: number;
  message: string;
  errorCategory: string;
  failureCode: string;
  hasExitCode: boolean;
  commandExitCode: number;
  diagnosticsTruncated: boolean;
  logs: string[];
  createdAtMs: number;
  updatedAtMs: number;
  cancelRequested: boolean;
}

export interface RepoEventDto {
  seq: number;
  repoId: string;
  eventType: string;
  fullRefresh: boolean;
  changedPathsCount: number;
  changedPaths: string[];
  occurredAtMs: number;
  payloadJson: string;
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
  statusDiffScope(repoId: string, path: string, preferred: string): "index" | "workingTree" | "";
  readVisibleStatusRows(repoId: string, start: number, count: number): VirtualStatusRow[];
  selectedCommitPaths(repoId: string): string[];
  listStashableFiles(repoId: string): StatusRowDto[];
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
  readDiffOutlineAsync(sessionId: string): Promise<StructureOutlineItemDto[]>;
  stageSelectedDiffLines(
    repoId: string,
    sessionId: string,
    scope: "workingTree" | "index",
    unstage: boolean,
  ): Promise<TaskDto>;
  stageDiffHunk(
    repoId: string,
    sessionId: string,
    scope: "workingTree" | "index",
    hunkIndex: number,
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
  switchBranch(
    repoId: string,
    name: string,
    remote: boolean,
    commit: boolean,
    carryChanges: boolean,
  ): Promise<TaskDto>;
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
  startReset(
    repoId: string,
    targetOid: string,
    mode: "soft" | "mixed" | "hard",
    expectedHeadOid: string,
    previewRevision: string,
    confirmReset: boolean,
  ): Promise<TaskDto>;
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
  readAppearanceJson(): string;
  writeAppearanceJson(json: string): boolean;
  syncNativeAppearance(payloadJson: string): boolean;
  syncLocale(locale: "en" | "zh"): boolean;
  setOverlayActive(active: boolean): boolean;
  setOverlayActiveFor(role: "main" | "diff" | "conflict", active: boolean): boolean;
  readPreferencesJson(): string;
  writePreferencesJson(json: string): boolean;
  getTaskRetentionDays(): Promise<number>;
  setTaskRetentionDays(days: number): Promise<number>;
  chooseFolder(title: string): Promise<string>;
  saveTextFile(suggestedName: string, content: string): Promise<string>;
  copyToClipboard(text: string): boolean;
  revealInFolder(path: string): boolean;
  openExternalUrl(url: string): boolean;
  openInExternalTool(command: string, targetPath: string): boolean;
  openConflictWindow(repoId: string, taskId: string, path: string): boolean;
  returnToTaskCenter(repoId: string, taskId: string): boolean;
  closeConflictWindow(repoId: string, taskId: string): boolean;
  setLogConsole(consoleId: string, title: string, lines: string[]): number;
  adoptWorkflow(repoId: string): Promise<WorkflowAdoptionDto>;
  readWorkflowRecoveryPreflight(
    repoId: string,
    taskId: string,
    scoped: boolean,
  ): Promise<WorkflowRecoveryDto>;
  openConflictSessionScoped(
    repoId: string,
    taskId: string,
    path: string,
    scoped: boolean,
  ): Promise<ConflictSessionMetaDto>;
  conflictSessionAction(
    sessionId: string,
    action: "ours" | "theirs" | "both" | "smartMerge" | "undo" | "redo",
    blockIndex: number,
  ): ConflictActionStateDto;
  applyConflictSessionText(sessionId: string, text: string): ConflictActionStateDto;
  readConflictSessionText(sessionId: string): string;
  saveConflictSession(
    repoId: string,
    taskId: string,
    path: string,
    sessionId: string,
    expectedOperation: string,
    expectedHeadOid: string,
    expectedResultRevision: string,
    scoped: boolean,
  ): Promise<TaskDto>;
  chooseConflictSide(
    repoId: string,
    taskId: string,
    path: string,
    expectedOperation: string,
    expectedHeadOid: string,
    expectedResultRevision: string,
    side: "ours" | "theirs",
    scoped: boolean,
  ): Promise<TaskDto>;
  markConflictResolved(
    repoId: string,
    taskId: string,
    path: string,
    expectedOperation: string,
    expectedHeadOid: string,
    expectedResultRevision: string,
    scoped: boolean,
  ): Promise<TaskDto>;
  requestConflictSuggestion(
    repoId: string,
    taskId: string,
    path: string,
    sessionId: string,
    expectedOperation: string,
    expectedHeadOid: string,
    expectedResultRevision: string,
    scoped: boolean,
  ): Promise<ConflictSuggestionDto>;
  recoverWorkflow(
    repoId: string,
    taskId: string,
    action: "continue" | "skip" | "abort",
    expectedOperation: string,
    expectedHeadOid: string,
    expectedConflictedPaths: string[],
    scoped: boolean,
  ): Promise<TaskDto>;
  waitConflictTask(
    repoId: string,
    sessionTaskId: string,
    actionTaskId: string,
    timeoutMs?: number,
  ): Promise<TaskDto>;
  preflightWorkflow(
    repoId: string,
    action: "merge" | "cherryPick" | "revert",
    targetOid: string,
  ): Promise<WorkflowPreflightDto>;
  startCommitWorkflowWithOptions(
    repoId: string,
    action: "merge" | "cherryPick" | "revert",
    targetOid: string,
    expectedHeadOid: string,
    expectedHeadIdentityKind: string,
    expectedHeadIdentityRef: string,
    noFastForward: boolean,
    mainline: number,
  ): Promise<TaskDto>;
  preflightRebase(repoId: string, ontoOid: string): Promise<RebasePreviewDto>;
  startInteractiveRebase(
    repoId: string,
    expectedHeadOid: string,
    expectedOntoOid: string,
    previewRevision: string,
    todoJson: string,
    confirmDrop: boolean,
    confirmPublishedRewrite: boolean,
  ): Promise<TaskDto>;
  preflightReset(
    repoId: string,
    targetOid: string,
    mode: "soft" | "mixed" | "hard",
  ): Promise<ResetPreviewDto>;
  listActiveOperations(repoId: string): Promise<DurableOperationDto[]>;
  submitOperationAction(
    repoId: string,
    operationId: string,
    expectedVersion: number,
    actionKind: string,
  ): Promise<OperationActionResultDto>;
  preflightPull(repoId: string): Promise<PullPreflightDto>;
  pullWithStrategy(
    repoId: string,
    strategy: "merge" | "rebase",
    expectedLocalOid: string,
    expectedTrackingOid: string,
    preserveChanges: boolean,
  ): Promise<TaskDto>;
  preflightPush(
    repoId: string,
    remoteName: string,
    remoteBranch: string,
  ): Promise<PushPreflightDto>;
  pushWithOptions(
    repoId: string,
    remoteName: string,
    remoteBranch: string,
    expectedLocalOid: string,
    expectedRemoteOid: string,
    forceWithLease: boolean,
    tagsMode: "none" | "followTags" | "all",
  ): Promise<TaskDto>;
  listRemotes(repoId: string): Promise<RemoteListDto>;
  addRemote(repoId: string, name: string, url: string): Promise<TaskDto>;
  setRemoteUrl(repoId: string, name: string, url: string): Promise<TaskDto>;
  deleteRemote(repoId: string, name: string): Promise<TaskDto>;
  setDefaultRemote(repoId: string, name: string): Promise<TaskDto>;
  cloneRepository(
    remoteUrl: string,
    parentPath: string,
    directoryName: string,
  ): Promise<TaskDto>;
  listShelves(repoId: string): Promise<ShelfItemDto[]>;
  getShelfDetail(repoId: string, shelfId: string): Promise<ShelfDetailDto>;
  preflightApplyShelf(repoId: string, shelfId: string): Promise<ShelfApplyPreviewDto>;
  applyShelf(repoId: string, shelfId: string): Promise<TaskDto>;
  applyShelfReviewed(
    repoId: string,
    shelfId: string,
    expectedHeadOid: string,
    previewRevision: string,
  ): Promise<TaskDto>;
  deleteShelf(repoId: string, shelfId: string): Promise<boolean>;
  listStashes(repoId: string): Promise<StashItemDto[]>;
  previewStash(repoId: string, oid: string): Promise<StashPreviewDto>;
  createStash(
    repoId: string,
    message: string,
    includeUntracked: boolean,
    paths: string[],
  ): Promise<TaskDto>;
  applyStash(repoId: string, oid: string, pop: boolean, paths: string[]): Promise<TaskDto>;
  dropStash(repoId: string, oid: string): Promise<boolean>;
  importStashToShelf(
    repoId: string,
    oid: string,
    name: string,
    dropAfter: boolean,
  ): Promise<StashImportDto>;
  listPipelineRules(repoId: string): Promise<PipelineRuleDto[]>;
  savePipelineRulesJson(repoId: string, rulesJson: string): Promise<PipelineRuleDto[]>;
  listPipelineRuns(repoId: string, limit: number): Promise<PipelineRunDto[]>;
  startPipelineRun(
    repoId: string,
    ruleId: string,
    sourceBranch: string,
    sourceOid: string,
    executionMode: string,
  ): Promise<PipelineRunDto>;
  confirmPipelineRun(
    repoId: string,
    runId: string,
    targets: string[],
  ): Promise<PipelineRunDto>;
  getPipelineExecutionMode(repoId: string): Promise<"temporaryWorktree" | "switchInPlace" | string>;
  exportPipelineRulesJson(repoId: string): Promise<string>;
  writePipelineRulesFile(repoId: string): Promise<string>;
  importPipelineRules(
    repoId: string,
    documentJson: string,
    apply: boolean,
  ): Promise<PipelineImportDto>;
  actPipelineRun(repoId: string, runId: string, action: string): Promise<PipelineRunDto>;
  cancelTask(taskId: string): Promise<boolean>;
  getIdentity(repoId: string): Promise<IdentityDto>;
  setIdentity(repoId: string, name: string, email: string): Promise<IdentityDto>;
  clearRepoIdentity(repoId: string): Promise<boolean>;
  getSigningConfig(repoId: string): Promise<SigningDto>;
  testSigning(repoId: string): Promise<SigningTestDto>;
  listAccounts(): Promise<AccountItemDto[]>;
  signInAccountToken(provider: string, host: string, token: string): Promise<AccountItemDto>;
  startAccountDeviceFlow(provider: string, host: string): Promise<DeviceFlowDto>;
  getAccountDeviceFlow(flowId: string): Promise<DeviceFlowDto>;
  cancelAccountDeviceFlow(flowId: string): Promise<boolean>;
  validateAccount(accountId: string): Promise<AccountItemDto>;
  testAiProviderJson(providerJson: string): Promise<AiProviderTestDto>;
  renameBranch(repoId: string, name: string, newName: string): Promise<TaskDto>;
  preflightBranchSwitch(
    repoId: string,
    name: string,
    remote: boolean,
    commit: boolean,
  ): Promise<BranchSwitchPreflightDto>;
  pruneWorktrees(repoId: string): Promise<TaskDto>;
  setBranchUpstream(
    repoId: string,
    localBranch: string,
    remoteName: string,
    remoteBranch: string,
  ): Promise<TaskDto>;
  previewRemoteBranchDelete(
    repoId: string,
    remoteName: string,
    remoteBranch: string,
  ): Promise<RemoteBranchDeletePreviewDto>;
  deleteRemoteBranch(
    repoId: string,
    remoteName: string,
    remoteBranch: string,
    expectedRemoteOid: string,
    previewRevision: string,
    confirmDelete: boolean,
  ): Promise<TaskDto>;
  previewRemoteTag(
    repoId: string,
    remoteName: string,
    name: string,
  ): Promise<RemoteTagPreviewDto>;
  pushTag(repoId: string, remoteName: string, name: string): Promise<TaskDto>;
  deleteRemoteTag(
    repoId: string,
    remoteName: string,
    name: string,
    expectedRemoteOid: string,
  ): Promise<TaskDto>;
  rollbackRebaseBackup(
    repoId: string,
    expectedHeadOid: string,
    backupReference: string,
    backupOid: string,
  ): Promise<TaskDto>;
  restoreResetBackup(
    repoId: string,
    expectedHeadOid: string,
    backupReference: string,
    backupOid: string,
  ): Promise<TaskDto>;
  selectAccount(accountId: string): Promise<AccountItemDto>;
  signOutAccount(accountId: string): Promise<boolean>;
  getCredentialStatus(host: string): Promise<CredentialStatusDto>;
  setCredential(host: string, username: string, token: string): Promise<CredentialStatusDto>;
  deleteCredential(host: string): Promise<boolean>;
  getAiSettings(): Promise<AiSettingsDto>;
  setAiSettingsJson(activeProviderId: string, providersJson: string): Promise<AiSettingsDto>;
  isAiConfigured(): Promise<boolean>;
  getAppVersion(): string;
  getUpdateStatus(): UpdateStatusDto;
  checkForUpdates(repository: string): Promise<UpdateStatusDto>;
  subscribeToUpdateStatus(listener: (state: UpdateStatusDto) => void): () => void;
  installUpdate(): Promise<UpdateStatusDto>;
  cancelUpdate(): boolean;
  restartAfterUpdate(session: string): Promise<boolean>;
  on(event: "change", listener: (state: DesktopState) => void): () => void;
  onRepoEvent(repoId: string, listener: (event: RepoEventDto) => void): () => void;
  onGlobalEvent(listener: (event: RepoEventDto) => void): () => void;
}

const nativeCore = nativeModule<{ GitCrest: GitCrestNativeApi }>("gitcrest/core");
export const GitCrest = nativeCore.GitCrest;

export const NativeDiffView = nativeComponent<
  {
    reduceMotion: boolean;
    sessionId: string;
    revision?: number;
    layout: "split" | "unified";
    interactiveStaging: boolean;
    scrollToLine?: number;
    windowRole?: "main" | "diff";
    hunkActionLabel?: string;
  },
  {
    selectLine: { rowIndex: number; selected: boolean; selectedCount: number };
    stageHunk: { hunkIndex: number };
  }
>("gitcrest.diffView", {
  props: [
    "reduceMotion",
    "sessionId",
    "revision",
    "layout",
    "interactiveStaging",
    "scrollToLine",
    "windowRole",
    "hunkActionLabel",
  ],
  events: ["selectLine", "stageHunk"],
});

export const NativeCommitGraph = nativeComponent<
  { reduceMotion: boolean; graphId: string; revision: number; selectedOid: string },
  {
    selectCommit: {
      oid: string;
      row: number;
      subject: string;
      parentOids?: string[];
      childOids?: string[];
    };
    contextCommit: {
      oid: string;
      row: number;
      subject: string;
      x?: number;
      y?: number;
      viewportWidth?: number;
      viewportHeight?: number;
      windowX?: number;
      windowY?: number;
      windowWidth?: number;
      windowHeight?: number;
      parentOids?: string[];
      childOids?: string[];
      firstParentParentOids?: string[];
    };
  }
>("gitcrest.commitGraph", {
  props: ["reduceMotion", "graphId", "revision", "selectedOid"],
  events: ["selectCommit", "contextCommit"],
});

export interface UpdateStatusDto {
  state: "idle" | "checking" | "upToDate" | "manual" | "available" | "downloading" | "cancelling" | "installing" | "ready" | "error";
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  platform: string;
  signatureVerified: boolean;
  canInstall: boolean;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

export const NativeConflictView = nativeComponent<
  { reduceMotion: boolean; sessionId: string; revision: number },
  {
    dirtyChange: { dirty: boolean; remainingBlocks: number };
    activeBlockChange: { blockIndex: number };
  }
>("gitcrest.conflictView", {
  props: ["reduceMotion", "sessionId", "revision"],
  events: ["dirtyChange", "activeBlockChange"],
});

export const NativeLogConsole = nativeComponent<
  { reduceMotion: boolean; consoleId: string; revision: number; followTail?: boolean },
  Record<string, never>
>("gitcrest.logConsole", {
  props: ["reduceMotion", "consoleId", "revision", "followTail"],
  events: [],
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
