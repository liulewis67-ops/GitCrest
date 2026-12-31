// 3. Per-Repository Isolated Workspace Store (`RepoScopeMap`)
// Every open repository gets its own independent set of fine-grained NSH Signals and receives
// routed domain events from a single VM-scoped EventBus dispatcher (immune to reactive owner cleanup).

import { host, signal, type Signal } from "nsh";
import {
  GitCrest,
  isComparableImagePath,
  type BlameLineDto,
  type BranchDto,
  type CommitDetailDto,
  type ImageDiffDto,
  type RepoEventDto,
  type StatusSummaryDto,
  type StructureOutlineItemDto,
  type SubmoduleDto,
  type TagDto,
  type TaskDto,
  type VirtualStatusRow,
  type WorktreeDto,
} from "../api/native";
import { composeCommitMessage, splitCommitMessage } from "../domain/commit-message";
import { formatCoreError, uiText } from "../domain/i18n";
import { refreshCatalog } from "./catalogStore";
import { dismissNotice, openDialog, pushNotice, updateNotice } from "./dialogStore";
import { branchChangePolicy, fullFileDiffMode } from "./settingsStore";
import {
  hasBlockingWriteTask,
  onTaskTransition,
  upsertTask,
  waitForTaskCompletion,
} from "./taskCenterStore";

export type WorkspaceMode = "changes" | "history" | "conflicts";
export type ActiveDiffScope = "workingTree" | "index";

// A partially staged path is grouped under Staged by the native status table.
export function rowDiffScope(row: VirtualStatusRow): ActiveDiffScope {
  return row.group === "staged" ? "index" : "workingTree";
}

const VIEWPORT_SLICE_SIZE = 100;

function emptyStatusSummary(repoId: string): StatusSummaryDto {
  return {
    repoId,
    rowsRevision: 0,
    totalFiles: 0,
    visibleRows: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    selectedCount: 0,
    hasSensitiveSelected: false,
    treeMode: true,
    filterQuery: "",
  };
}

export interface DiffStats {
  rows: number;
  added: number;
  removed: number;
  buildMs: number;
}

export interface RepoWorkspaceScope {
  readonly repoId: string;
  readonly mode: Signal<WorkspaceMode>;
  readonly statusSummary: Signal<StatusSummaryDto>;
  readonly visibleStatusRows: Signal<VirtualStatusRow[]>;
  readonly viewportOffset: Signal<number>;
  readonly selectedFilePath: Signal<string>;
  readonly diffScope: Signal<ActiveDiffScope>;
  readonly diffSessionId: Signal<string>;
  readonly diffError: Signal<string>;
  readonly diffStaging: Signal<"stage" | "unstage" | "">;
  readonly diffRevision: Signal<number>;
  readonly diffStats: Signal<DiffStats>;
  readonly diffOutline: Signal<StructureOutlineItemDto[]>;
  readonly diffScrollLine: Signal<number>;
  readonly imageDiff: Signal<ImageDiffDto | null>;
  readonly blameEnabled: Signal<boolean>;
  readonly blameLines: Signal<BlameLineDto[]>;
  readonly selectedDiffLineCount: Signal<number>;
  readonly branches: Signal<BranchDto[]>;
  readonly worktrees: Signal<WorktreeDto[]>;
  readonly tags: Signal<TagDto[]>;
  readonly submodules: Signal<SubmoduleDto[]>;
  readonly graphId: Signal<string>;
  readonly graphRevision: Signal<number>;
  readonly graphTotalCommits: Signal<number>;
  readonly historyNextOffset: Signal<number>;
  readonly historySearchPending: Signal<boolean>;
  readonly selectedCommitOid: Signal<string>;
  readonly selectedCommitSubject: Signal<string>;
  readonly selectedCommitDetail: Signal<CommitDetailDto | null>;
  readonly commitDetailLoading: Signal<boolean>;
  readonly commitDetailError: Signal<string>;
  readonly selectedCommitFilePath: Signal<string>;
  readonly commitDiffSessionId: Signal<string>;
  readonly commitDiffError: Signal<string>;
  readonly commitImageDiff: Signal<ImageDiffDto | null>;
  readonly historyBranchFilter: Signal<string>;
  readonly historySearchQuery: Signal<string>;
  readonly historyAuthorFilter: Signal<string>;
  readonly historyPathFilter: Signal<string>;
  readonly branchSidebarFilter: Signal<string>;
  readonly branchPickerFilter: Signal<string>;
  readonly worktreePickerFilter: Signal<string>;
  readonly commitSummary: Signal<string>;
  readonly commitDescription: Signal<string>;
  readonly amend: Signal<boolean>;
  readonly signOff: Signal<boolean>;
  readonly sign: Signal<boolean>;
  readonly committing: Signal<boolean>;
  readonly identityMissing: Signal<boolean>;
  readonly commitAiTriggerTick: Signal<number>;
  readonly canCommit: () => boolean;
  readonly lastEventSeq: Signal<number>;

  syncViewport(): void;
  setViewportOffset(offset: number): void;
  refreshStatus(force?: boolean): Promise<void>;
  refreshCommitContext(): Promise<void>;
  setAmend(enabled: boolean, headOid?: string): Promise<void>;
  triggerCommitAiAssistant(): void;
  toggleCommitSelection(path: string): void;
  toggleGroupSelection(group: string, dirPrefix: string, selected: boolean): void;
  selectAllForCommit(selected: boolean): void;
  toggleRowExpanded(rowId: string): void;
  setFilter(query: string, treeMode?: boolean): void;
  openFileDiff(path: string, scope?: ActiveDiffScope, force?: boolean): Promise<void>;
  loadDiffOutline(): Promise<void>;
  jumpToDiffLine(line: number): void;
  toggleBlame(): Promise<void>;
  stageSelectedLines(unstage?: boolean): Promise<void>;
  stageHunk(hunkIndex: number, unstage?: boolean): Promise<void>;
  stagePaths(paths: string[]): Promise<void>;
  unstagePaths(paths: string[]): Promise<void>;
  discardFile(path: string): Promise<void>;
  undoRecent(): Promise<void>;
  refreshBranches(): Promise<void>;
  refreshWorktrees(): Promise<void>;
  refreshTags(filter?: string): Promise<void>;
  refreshSubmodules(): Promise<void>;
  switchBranch(name: string, remote?: boolean, commit?: boolean): Promise<void>;
  toggleBranchFavorite(fullName: string, favorite: boolean): Promise<void>;
  deleteBranch(name: string, allowUnmerged?: boolean): Promise<void>;
  loadHistory(offset?: number, limit?: number): Promise<void>;
  isHistoryStale(): boolean;
  markHistoryStale(): void;
  inspectCommit(oid: string): Promise<void>;
  openCommitFileDiff(oid: string, path: string, force?: boolean): Promise<void>;
  exportCommitPatch(oid: string): Promise<void>;
  runCommitWorkflow(action: "merge" | "cherryPick" | "revert", oid: string): Promise<void>;
  runReset(oid: string, mode: "soft" | "mixed" | "hard"): Promise<void>;
  fetchRepo(prune?: boolean): Promise<void>;
  pullRepo(): Promise<void>;
  pushRepo(): Promise<void>;
  submitCommit(expectedHead?: string): Promise<boolean>;
  submitCommitAndPush(expectedHead?: string): Promise<boolean>;
  submitCommitAndPushTo(expectedHead?: string): Promise<boolean>;
  submitCommitAndForcePush(expectedHead?: string): Promise<boolean>;
  stageAll(): Promise<void>;
  unstageAll(): Promise<void>;
  dispose(): void;
}

const repoScopes = new Map<string, RepoWorkspaceScope>();
const repoEventHandlers = new Map<string, (ev: RepoEventDto) => void>();
const refreshedTerminalTasks = new Set<string>();
const refreshedWaitingTasks = new Set<string>();

const WORKFLOW_TASK_OPERATIONS = new Set([
  "resolveConflicts",
  "merge",
  "cherryPick",
  "revert",
  "rebase",
  "rebaseRollback",
  "reset",
  "resetRestore",
  "remoteBranchDelete",
]);

function refreshBranchesThenCatalog(scope: RepoWorkspaceScope) {
  void scope
    .refreshBranches()
    .catch(() => undefined)
    .finally(() => {
      void refreshCatalog();
    });
}

function refreshHistoryNowOrMarkStale(scope: RepoWorkspaceScope) {
  if (scope.mode() === "history") {
    void scope.loadHistory(0, 100);
  } else if (scope.graphId()) {
    scope.markHistoryStale();
  }
}

// The initiating view refreshes these tasks once, after checking which file is still open.
const managedDiffTasks = new Set<string>();

function handleTaskTransitionForRepos(task: TaskDto) {
  const repoId = task.repoId || task.resultRepoId;
  if (!repoId) return;
  const scope = repoScopes.get(repoId);
  if (!scope) {
    if (task.status === "succeeded" && task.operation === "clone") {
      void refreshCatalog();
    }
    return;
  }

  if (task.status === "waitingForInput") {
    if (refreshedWaitingTasks.has(task.taskId)) return;
    refreshedWaitingTasks.add(task.taskId);
    void scope.refreshStatus(true);
    refreshBranchesThenCatalog(scope);
    return;
  }

  if (task.status !== "succeeded" && task.status !== "failed" && task.status !== "cancelled") {
    return;
  }
  if (refreshedTerminalTasks.has(task.taskId)) return;
  refreshedTerminalTasks.add(task.taskId);
  if (refreshedTerminalTasks.size > 512) {
    const oldest = refreshedTerminalTasks.values().next().value;
    if (oldest) refreshedTerminalTasks.delete(oldest);
  }

  if (managedDiffTasks.has(task.taskId)) return;
  const op = task.operation;
  const succeeded = task.status === "succeeded";

  if (
    op.startsWith("stage") ||
    op.startsWith("unstage") ||
    op === "discardChanges" ||
    op.startsWith("discard") ||
    op.startsWith("undo")
  ) {
    void scope.refreshStatus(true);
    return;
  }

  if (op.startsWith("commit")) {
    void scope.refreshStatus(true);
    refreshBranchesThenCatalog(scope);
    refreshHistoryNowOrMarkStale(scope);
    return;
  }

  if (op.startsWith("branch") || op.startsWith("worktree") || op.startsWith("switch")) {
    refreshBranchesThenCatalog(scope);
    void scope.refreshWorktrees();
    void scope.refreshStatus(true);
    refreshHistoryNowOrMarkStale(scope);
    return;
  }

  if (op.startsWith("push") || op.startsWith("fetch")) {
    if (succeeded) {
      refreshBranchesThenCatalog(scope);
      refreshHistoryNowOrMarkStale(scope);
      if (op.toLowerCase().includes("tag")) {
        void scope.refreshTags();
      }
    }
    return;
  }

  if (op.startsWith("pull")) {
    refreshBranchesThenCatalog(scope);
    void scope.refreshStatus(true);
    void scope.refreshWorktrees();
    refreshHistoryNowOrMarkStale(scope);
    return;
  }

  if (
    op === "operationAction" ||
    op.startsWith("workflow") ||
    op.startsWith("shelfApply") ||
    op.startsWith("stash") ||
    op.startsWith("rebase") ||
    op.startsWith("reset") ||
    WORKFLOW_TASK_OPERATIONS.has(op)
  ) {
    refreshBranchesThenCatalog(scope);
    void scope.refreshStatus(true);
    void scope.refreshWorktrees();
    refreshHistoryNowOrMarkStale(scope);
    return;
  }

  if (op.startsWith("tag")) {
    void scope.refreshTags();
    refreshHistoryNowOrMarkStale(scope);
    return;
  }

  if (op.startsWith("remote")) {
    refreshBranchesThenCatalog(scope);
    return;
  }

  // Fallback for any other repository-scoped task so UI metadata never goes stale.
  refreshBranchesThenCatalog(scope);
  void scope.refreshStatus(true);
}

// Single VM-lifetime event dispatcher registered at module evaluation (outside any JSX/effect reactive owner)
// so repo-scoped EventBus subscriptions are never silently torn down on view re-renders.
const repoStoreWindowRole = ((host.params ?? {}) as Record<string, unknown>).role;
if (!repoStoreWindowRole || repoStoreWindowRole === "main") {
  onTaskTransition((task) => handleTaskTransitionForRepos(task));
  try {
    GitCrest.onGlobalEvent((ev) => {
      if (ev.eventType === "events.resync" && !ev.repoId) {
        for (const handler of repoEventHandlers.values()) {
          handler(ev);
        }
        return;
      }
      if (!ev.repoId) return;
      const handler = repoEventHandlers.get(ev.repoId);
      if (handler) {
        handler(ev);
      }
    });
  } catch {
    // Ignore when bridge capability does not allow global event subscription.
  }
}

export function getOrCreateRepoScope(repoId: string): RepoWorkspaceScope {
  const existing = repoScopes.get(repoId);
  if (existing) return existing;

  const mode = signal<WorkspaceMode>("changes");
  const statusSummary = signal<StatusSummaryDto>(
    repoId ? GitCrest.statusSummary(repoId) : emptyStatusSummary(repoId),
  );
  const visibleStatusRows = signal<VirtualStatusRow[]>(
    repoId ? GitCrest.readVisibleStatusRows(repoId, 0, VIEWPORT_SLICE_SIZE) : [],
  );
  const viewportOffset = signal(0);
  const selectedFilePath = signal("");
  const diffScope = signal<ActiveDiffScope>("workingTree");
  const diffSessionId = signal("");
  const diffError = signal("");
  const diffStaging = signal<"stage" | "unstage" | "">("");
  const diffRevision = signal(0);
  const diffStats = signal<DiffStats>({ rows: 0, added: 0, removed: 0, buildMs: 0 });
  const diffOutline = signal<StructureOutlineItemDto[]>([]);
  const diffScrollLine = signal(0);
  const imageDiff = signal<ImageDiffDto | null>(null);
  const blameEnabled = signal(false);
  const blameLines = signal<BlameLineDto[]>([]);
  const selectedDiffLineCount = signal(0);
  const branches = signal<BranchDto[]>([]);
  const worktrees = signal<WorktreeDto[]>([]);
  const tags = signal<TagDto[]>([]);
  const submodules = signal<SubmoduleDto[]>([]);
  const graphId = signal("");
  const graphRevision = signal(0);
  const graphTotalCommits = signal(0);
  const historyNextOffset = signal(-1);
  const historySearchPending = signal(false);
  const selectedCommitOid = signal("");
  const selectedCommitSubject = signal("");
  const selectedCommitDetail = signal<CommitDetailDto | null>(null);
  const commitDetailLoading = signal(false);
  const commitDetailError = signal("");
  const selectedCommitFilePath = signal("");
  const commitDiffSessionId = signal("");
  const commitDiffError = signal("");
  const commitImageDiff = signal<ImageDiffDto | null>(null);
  const historyBranchFilter = signal("");
  const historySearchQuery = signal("");
  const historyAuthorFilter = signal("");
  const historyPathFilter = signal("");
  const branchSidebarFilter = signal("");
  const branchPickerFilter = signal("");
  const worktreePickerFilter = signal("");
  const commitSummary = signal("");
  const commitDescription = signal("");
  const amend = signal(false);
  const signOff = signal(false);
  const sign = signal(false);
  const committing = signal(false);
  const identityMissing = signal(false);
  const commitAiTriggerTick = signal(0);
  const lastEventSeq = signal(0);
  let signInitializedFromConfig = false;

  // Pure reactive getter (< 0.05ms latency, zero Rust/Git/SQLite side effects, no owner lifecycle coupling).
  const canCommit = (): boolean => {
    if (!repoId || committing()) return false;
    if (identityMissing()) return false;
    const summary = statusSummary();
    if (summary.conflictedCount > 0) return false;
    if (hasBlockingWriteTask(repoId)) return false;
    const hasMessage = commitSummary().trim().length > 0;
    const hasSelection = summary.selectedCount > 0 || amend();
    return hasMessage && hasSelection;
  };

  async function refreshCommitContext() {
    if (!repoId) return;
    try {
      const id = await GitCrest.getIdentity(repoId);
      identityMissing.set(!id.name.trim() || !id.email.trim());
    } catch {
      // Non-fatal: keep previous identity state
    }
    if (!signInitializedFromConfig) {
      try {
        const sig = await GitCrest.getSigningConfig(repoId);
        signInitializedFromConfig = true;
        if (sig.enabled) {
          sign.set(true);
        }
      } catch {
        // Ignore signing config read failures
      }
    }
  }

  async function setAmend(enabled: boolean, headOid = "") {
    amend.set(enabled);
    if (!enabled || !repoId || !headOid) return;
    // Prefill HEAD commit message only when the user's current draft is empty.
    if (commitSummary().trim() || commitDescription().trim()) return;
    try {
      const detail = await GitCrest.readCommitDetail(repoId, headOid, false);
      if (!amend() || commitSummary().trim() || commitDescription().trim()) return;
      const parts = splitCommitMessage(detail.message);
      if (parts.summary) commitSummary.set(parts.summary);
      if (parts.description) commitDescription.set(parts.description);
    } catch {
      // Non-fatal if HEAD detail cannot be read (e.g., unborn repository)
    }
  }

  function triggerCommitAiAssistant() {
    commitAiTriggerTick.set(commitAiTriggerTick() + 1);
  }

  function syncViewport() {
    if (!repoId) return;
    visibleStatusRows.set(
      GitCrest.readVisibleStatusRows(repoId, viewportOffset(), VIEWPORT_SLICE_SIZE),
    );
  }

  function setViewportOffset(offset: number) {
    const maxOffset = Math.max(0, statusSummary().visibleRows - 1);
    const clamped = Math.min(maxOffset, Math.max(0, Math.floor(offset)));
    if (clamped === viewportOffset()) return;
    viewportOffset.set(clamped);
    syncViewport();
  }

  let inFlightStatusRefresh: Promise<void> | null = null;
  let trailingStatusDirty = false;
  let trailingStatusForce = false;
  let trailingDiffDirty = false;

  async function refreshStatus(force = false, reloadDiff = true) {
    if (!repoId) return;
    if (inFlightStatusRefresh) {
      trailingStatusDirty = true;
      trailingStatusForce = trailingStatusForce || force;
      trailingDiffDirty ||= reloadDiff;
      return inFlightStatusRefresh;
    }
    const run = (async () => {
      try {
        const requestAtStart = fileDiffRequestSeq;
        const next = await GitCrest.refreshStatus(repoId, force);
        if (next.rowsRevision !== statusSummary().rowsRevision) {
          statusSummary.set(next);
          syncViewport();
        }
        const activePath = selectedFilePath();
        if (activePath && !trailingStatusDirty) {
          const target = next.totalFiles ? GitCrest.statusDiffScope(repoId, activePath, diffScope()) : "";
          if (!target) {
            ++fileDiffRequestSeq;
            fileDiffLoading = false;
            clearPatch();
            selectedFilePath.set("");
          } else if ((reloadDiff && requestAtStart === fileDiffRequestSeq) || target !== diffScope()) {
            // Text may have changed even if the status codes stayed the same.
            void openFileDiff(activePath, target, true);
          }
        }
      } catch (err) {
        pushNotice("error", formatCoreError(err));
      } finally {
        inFlightStatusRefresh = null;
        if (trailingStatusDirty) {
          const nextForce = trailingStatusForce;
          const nextDiff = reloadDiff || trailingDiffDirty;
          trailingStatusDirty = false;
          trailingStatusForce = false;
          trailingDiffDirty = false;
          void refreshStatus(nextForce, nextDiff);
        }
      }
    })();
    inFlightStatusRefresh = run;
    return run;
  }

  function toggleCommitSelection(path: string) {
    if (!repoId) return;
    statusSummary.set(GitCrest.toggleCommitSelection(repoId, path));
    syncViewport();
  }

  function toggleGroupSelection(group: string, dirPrefix: string, selected: boolean) {
    if (!repoId) return;
    statusSummary.set(GitCrest.toggleGroupSelection(repoId, group, dirPrefix, selected));
    syncViewport();
  }

  function selectAllForCommit(selected: boolean) {
    if (!repoId) return;
    statusSummary.set(GitCrest.selectAllForCommit(repoId, selected));
    syncViewport();
  }

  function toggleRowExpanded(rowId: string) {
    if (!repoId) return;
    statusSummary.set(GitCrest.toggleStatusRowExpanded(repoId, rowId));
    syncViewport();
  }

  function setFilter(query: string, treeMode?: boolean) {
    if (!repoId) return;
    const modeFlag = treeMode ?? statusSummary().treeMode;
    viewportOffset.set(0);
    statusSummary.set(GitCrest.setStatusFilter(repoId, query, modeFlag));
    syncViewport();
  }

  let blameRequestSeq = 0;
  async function loadBlameForCurrentFile() {
    const path = selectedFilePath();
    const seq = ++blameRequestSeq;
    if (!repoId || !path || !blameEnabled()) {
      blameLines.set([]);
      return;
    }
    try {
      const lines = await GitCrest.readFileBlame(repoId, path, "", false);
      if (seq === blameRequestSeq && blameEnabled()) blameLines.set(lines);
    } catch {
      if (seq === blameRequestSeq) blameLines.set([]);
    }
  }

  let fileDiffRequestSeq = 0;
  let commitDiffRequestSeq = 0;
  let outlineRequestSeq = 0;

  async function loadDiffOutline() {
    const sid = diffSessionId();
    if (!sid) {
      diffOutline.set([]);
      return;
    }
    const seq = ++outlineRequestSeq;
    try {
      const items = await GitCrest.readDiffOutlineAsync(sid);
      if (seq !== outlineRequestSeq || diffSessionId() !== sid) return;
      diffOutline.set(items);
    } catch {
      if (seq === outlineRequestSeq) {
        diffOutline.set([]);
      }
    }
  }

  let fileDiffLoading = false;
  function clearPatch() {
    ++outlineRequestSeq;
    ++blameRequestSeq;
    diffError.set("");
    diffSessionId.set("");
    imageDiff.set(null);
    selectedDiffLineCount.set(0);
    diffScrollLine.set(0);
    blameLines.set([]);
    diffOutline.set([]);
    diffStats.set({ rows: 0, added: 0, removed: 0, buildMs: 0 });
  }

  async function openFileDiff(path: string, scopeOverride?: ActiveDiffScope, force = false) {
    if (!repoId || !path) return;
    const targetScope = scopeOverride ?? diffScope();
    const same = selectedFilePath() === path && diffScope() === targetScope;
    if (!force && same && (fileDiffLoading || diffSessionId() || imageDiff())) return;

    const reqSeq = ++fileDiffRequestSeq;
    fileDiffLoading = true;
    // Keep an existing pane mounted during a background refresh, but never
    // show its patch or its hunk actions under a different file or scope.
    if (!same) clearPatch();
    diffError.set("");
    diffScope.set(targetScope);
    selectedFilePath.set(path);

    try {
      if (isComparableImagePath(path)) {
        const img = await GitCrest.readImageDiff(repoId, path, targetScope, "", false);
        if (reqSeq === fileDiffRequestSeq) imageDiff.set(img);
        return;
      }
      const res = await GitCrest.openScopedFileDiff(
        repoId, path, targetScope, fullFileDiffMode(), false,
      );
      if (reqSeq !== fileDiffRequestSeq) return;
      selectedDiffLineCount.set(0);
      diffSessionId.set(res.sessionId);
      diffRevision.set(diffRevision() + 1);
      diffStats.set({
        rows: res.rows,
        added: res.addedCount,
        removed: res.removedCount,
        buildMs: res.buildMs,
      });
      if (blameEnabled()) void loadBlameForCurrentFile();
    } catch (err) {
      if (reqSeq !== fileDiffRequestSeq) return;
      clearPatch();
      diffError.set(formatCoreError(err));
    } finally {
      if (reqSeq === fileDiffRequestSeq) fileDiffLoading = false;
    }
  }

  function jumpToDiffLine(line: number) {
    // Reset to 0 first if jumping to the same line twice so NativeDiffView re-centers.
    if (diffScrollLine() === line) {
      diffScrollLine.set(0);
    }
    diffScrollLine.set(line);
  }

  async function toggleBlame() {
    const next = !blameEnabled();
    blameEnabled.set(next);
    if (next) {
      await loadBlameForCurrentFile();
    } else {
      blameLines.set([]);
    }
  }

  async function applyPatchSelection(unstage: boolean, hunkIndex?: number) {
    const sid = diffSessionId();
    if (!repoId || !sid || fileDiffLoading || diffStaging() || unstage !== (diffScope() === "index")) return;
    if (hunkIndex === undefined && !selectedDiffLineCount()) return;
    diffStaging.set(unstage ? "unstage" : "stage");
    let taskId = "";
    try {
      const task = hunkIndex === undefined
        ? await GitCrest.stageSelectedDiffLines(repoId, sid, diffScope(), unstage)
        : await GitCrest.stageDiffHunk(repoId, sid, diffScope(), hunkIndex, unstage);
      taskId = task.taskId;
      managedDiffTasks.add(taskId);
      upsertTask(task);
      const done = await waitForTaskCompletion(taskId);
      if (done?.status === "succeeded") {
        const target = hunkIndex === undefined
          ? uiText("选中行", "selected lines")
          : uiText(`第 ${hunkIndex + 1} 块改动`, `hunk #${hunkIndex + 1}`);
        pushNotice("success", unstage
          ? uiText(`已取消暂存${target}`, `Unstaged ${target}`)
          : uiText(`已暂存${target}`, `Staged ${target}`));
      } else {
        pushNotice("error", unstage
          ? uiText("取消暂存失败", "Could not unstage changes")
          : uiText("暂存失败", "Could not stage changes"), done?.message || undefined);
      }
      // A user may already be selecting lines in a different file.
      await refreshStatus(true, sid === diffSessionId());
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    } finally {
      managedDiffTasks.delete(taskId);
      diffStaging.set("");
    }
  }

  function stageSelectedLines(unstage = false) {
    return applyPatchSelection(unstage);
  }

  function stageHunk(hunkIndex: number, unstage = false) {
    return applyPatchSelection(unstage, hunkIndex);
  }

  async function stagePaths(paths: string[]) {
    if (!repoId || paths.length === 0) return;
    try {
      const task = await GitCrest.runStaging(
        repoId,
        paths.length === 1 ? "stageFile" : "stagePaths",
        paths,
      );
      upsertTask(task);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function unstagePaths(paths: string[]) {
    if (!repoId || paths.length === 0) return;
    try {
      const task = await GitCrest.runStaging(
        repoId,
        paths.length === 1 ? "unstageFile" : "unstagePaths",
        paths,
      );
      upsertTask(task);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function discardFile(path: string) {
    if (!repoId || !path) return;
    try {
      const task = await GitCrest.discardFileChanges(repoId, path);
      upsertTask(task);
      pushNotice("info", `Discarded changes in ${path}`);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function undoRecent() {
    if (!repoId) return;
    try {
      const task = await GitCrest.undoRecentOperation(repoId);
      upsertTask(task);
      pushNotice("info", "Undid recent staging/discard operation");
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  let inFlightBranchRefresh: Promise<void> | null = null;
  let trailingBranchesDirty = false;
  let historyStale = false;

  async function refreshBranches() {
    if (!repoId) return;
    if (inFlightBranchRefresh) {
      trailingBranchesDirty = true;
      return inFlightBranchRefresh;
    }
    const run = (async () => {
      try {
        do {
          trailingBranchesDirty = false;
          const next = await GitCrest.listBranches(repoId);
          // A checkout may have finished while this older read was in flight.
          if (!trailingBranchesDirty) {
            const current = branches();
            if (next.length !== current.length || next.some((b, i) => {
              const old = current[i];
              return b.fullName !== old.fullName || b.oid !== old.oid || b.isCurrent !== old.isCurrent ||
                b.ahead !== old.ahead || b.behind !== old.behind || b.upstream !== old.upstream ||
                b.worktreePath !== old.worktreePath || b.isFavorite !== old.isFavorite || b.name !== old.name;
            })) branches.set(next);
          }
        } while (trailingBranchesDirty);
      } catch (err) {
        pushNotice("error", formatCoreError(err));
      } finally {
        inFlightBranchRefresh = null;
        if (trailingBranchesDirty) void refreshBranches();
      }
    })();
    inFlightBranchRefresh = run;
    return run;
  }

  async function refreshWorktrees() {
    if (!repoId) return;
    try {
      worktrees.set(await GitCrest.listWorktrees(repoId));
    } catch {
      // Non-fatal if git worktree listing unavailable
    }
  }

  async function refreshTags(filter = "") {
    if (!repoId) return;
    try {
      tags.set(await GitCrest.listTags(repoId, filter));
    } catch {
      // Non-fatal
    }
  }

  async function refreshSubmodules() {
    if (!repoId) return;
    try {
      submodules.set(await GitCrest.listSubmodules(repoId));
    } catch {
      // Non-fatal
    }
  }

  async function executeSwitchBranch(
    name: string,
    remote = false,
    commit = false,
    carryChanges = true,
    progressId?: string,
  ) {
    if (!repoId || !name) return;
    const id = progressId ?? pushNotice("info", uiText(`正在切换到 ${name}…`, `Switching to ${name}...`), undefined, 0);
    try {
      const task = await GitCrest.switchBranch(repoId, name, remote, commit, carryChanges);
      upsertTask(task, { id, success: uiText(`已切换到 ${name}`, `Switched to ${name}`) });
      const settled = await waitForTaskCompletion(task.taskId);
      // The terminal task transition refreshes the branch, status and history together.
      // A timed-out waiter can still return a non-terminal task.
      if (!settled || settled.status === "queued" || settled.status === "running") {
        refreshBranchesThenCatalog(scope);
        void refreshStatus(true);
      }
    } catch (err) {
      updateNotice(id, "error", formatCoreError(err));
    }
  }

  async function switchBranch(name: string, remote = false, commit = false) {
    if (!repoId || !name) return;
    const policy = branchChangePolicy();
    if (policy === "carry") {
      await executeSwitchBranch(name, remote, commit, true);
      return;
    }
    const id = pushNotice("info", uiText(`正在切换到 ${name}…`, `Switching to ${name}...`), undefined, 0);
    try {
      const preflight = await GitCrest.preflightBranchSwitch(repoId, name, remote, commit);
      if (!preflight.isClean && preflight.potentiallyOverwrittenPaths.length > 0) {
        if (policy === "keep") {
          const shelfTask = await GitCrest.quickShelve(
            repoId,
            `Auto-shelve before switching to ${name}`,
            preflight.potentiallyOverwrittenPaths,
          );
          upsertTask(shelfTask);
          const done = await waitForTaskCompletion(shelfTask.taskId);
          if (!done || done.status !== "succeeded") {
            updateNotice(id,
              "error",
              uiText("自动搁置失败，已取消切换分支", "Auto-shelve failed; branch switch cancelled"),
            );
            return;
          }
          pushNotice(
            "info",
            uiText(
              `已自动搁置 ${preflight.potentiallyOverwrittenPaths.length} 个冲突改动`,
              `Auto-shelved ${preflight.potentiallyOverwrittenPaths.length} overlapping file(s)`,
            ),
            name,
          );
          await executeSwitchBranch(name, remote, commit, false, id);
          return;
        }
        dismissNotice(id);
        openDialog({
          kind: "confirmAction",
          title: uiText(`切换到 ${name} 前发现本地冲突改动`, `Local edits overlap with ${name}`),
          subtitle: uiText(
            "下列未提交文件与目标分支存在重叠。点击确认将自动保护本地改动、切换分支并三方合并带到目标分支（如有冲突将保留备份并进入冲突解决）。",
            "These uncommitted files overlap with the target branch. Continuing will safely preserve your edits, switch, and 3-way restore them onto the target branch.",
          ),
          targets: preflight.potentiallyOverwrittenPaths.slice(0, 20),
          confirmLabel: uiText("携带改动切换", "Carry & Switch"),
          danger: false,
          onConfirm: () => executeSwitchBranch(name, remote, commit, true),
        });
        return;
      }
    } catch {
      // If preflight fails (e.g. unborn/edge case), let Git switch report exact error.
    }
    await executeSwitchBranch(name, remote, commit, true, id);
  }

  async function toggleBranchFavorite(fullName: string, favorite: boolean) {
    if (!repoId) return;
    try {
      await GitCrest.setBranchFavorite(repoId, fullName, favorite);
      await refreshBranches();
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function deleteBranch(name: string, allowUnmerged = false) {
    if (!repoId || !name) return;
    try {
      const task = await GitCrest.deleteBranch(repoId, name, allowUnmerged);
      upsertTask(task);
      pushNotice("info", `Deleting branch ${name}...`);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  // Rust replaces the same graph for a repository. Serialize writes so a slow page
  // cannot overwrite a newer checkout, ref update or search result.
  let historyRead: Promise<void> | null = null;
  let queuedHistory: { offset: number; limit: number } | null = null;

  async function loadHistory(offset = 0, limit = 100) {
    if (!repoId) return;
    if (historyRead) {
      if (offset === 0 || !queuedHistory) queuedHistory = { offset, limit };
      return historyRead;
    }
    const run = (async () => {
      try {
        do {
          queuedHistory = null;
          historyStale = false;
          const meta = await GitCrest.loadHistoryFiltered(
            repoId,
            offset,
            limit,
            historyBranchFilter(),
            historySearchQuery(),
            historyAuthorFilter(),
            historyPathFilter(),
          );
          graphId.set(meta.graphId);
          graphRevision.set(graphRevision() + 1);
          graphTotalCommits.set(meta.totalLoaded);
          historyNextOffset.set(meta.nextOffset);
          historySearchPending.set(meta.searchPending);
          if (queuedHistory) ({ offset, limit } = queuedHistory);
        } while (queuedHistory);
      } catch (err) {
        pushNotice("error", formatCoreError(err));
      } finally {
        historyRead = null;
        if (queuedHistory) {
          const retry = queuedHistory;
          queuedHistory = null;
          void loadHistory(retry.offset, retry.limit);
        }
      }
    })();
    historyRead = run;
    return run;
  }

  let inspectSeq = 0;

  async function inspectCommit(oid: string) {
    if (!repoId || !oid) return;
    if (selectedCommitOid() === oid && commitDetailLoading()) return;
    const seq = ++inspectSeq;
    const prevFilePath = selectedCommitFilePath();
    selectedCommitOid.set(oid);
    commitDetailLoading.set(true);
    commitDetailError.set("");
    if (selectedCommitDetail()?.oid !== oid) {
      // Invalidate the previous patch before awaiting the new detail.
      ++commitDiffRequestSeq;
      selectedCommitDetail.set(null);
      selectedCommitFilePath.set("");
      commitDiffSessionId.set("");
      commitDiffError.set("");
      commitImageDiff.set(null);
    }
    try {
      const detail = await GitCrest.readCommitDetail(repoId, oid, false);
      if (seq !== inspectSeq) return;
      selectedCommitDetail.set(detail);
      selectedCommitSubject.set(detail.message.split("\n")[0] ?? "");
      // Match v0.1.13 `CommitChanges`: preserve open file if touched by this commit, else open first file.
      const nextFile =
        detail.files.find((f) => f.path === prevFilePath)?.path ?? detail.files[0]?.path ?? "";
      if (nextFile) {
        const opening = openCommitFileDiff(oid, nextFile);
        commitDetailLoading.set(false);
        await opening;
      } else {
        commitDetailLoading.set(false);
        selectedCommitFilePath.set("");
        commitDiffSessionId.set("");
        commitImageDiff.set(null);
      }
    } catch (err) {
      if (seq !== inspectSeq) return;
      const msg = formatCoreError(err);
      commitDetailLoading.set(false);
      commitDetailError.set(msg);
      pushNotice("error", msg);
    }
  }

  async function openCommitFileDiff(oid: string, path: string, force = false) {
    if (!repoId || !oid || !path || selectedCommitOid() !== oid) return;
    const same = selectedCommitFilePath() === path;
    if (!force && same && (commitDiffSessionId() || commitImageDiff())) return;

    const reqSeq = ++commitDiffRequestSeq;
    if (!same) {
      commitDiffSessionId.set("");
      commitImageDiff.set(null);
    }
    commitDiffError.set("");
    selectedCommitFilePath.set(path);
    const isCurrent = () =>
      reqSeq === commitDiffRequestSeq && selectedCommitFilePath() === path && selectedCommitOid() === oid;
    try {
      if (isComparableImagePath(path)) {
        const img = await GitCrest.readImageDiff(repoId, path, "commit", oid, false);
        if (isCurrent()) commitImageDiff.set(img);
      } else {
        const res = await GitCrest.openCommitFileDiff(repoId, oid, path, fullFileDiffMode(), false);
        if (isCurrent()) commitDiffSessionId.set(res.sessionId);
      }
    } catch (err) {
      if (!isCurrent()) return;
      commitDiffSessionId.set("");
      commitImageDiff.set(null);
      commitDiffError.set(formatCoreError(err));
    }
  }

  async function exportCommitPatch(oid: string) {
    if (!repoId || !oid) return;
    try {
      const patch = await GitCrest.readCommitPatch(repoId, oid);
      const savedPath = await GitCrest.saveTextFile(patch.suggestedFilename, patch.content);
      if (savedPath) {
        pushNotice("success", `Patch saved`, savedPath);
      }
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function runCommitWorkflow(action: "merge" | "cherryPick" | "revert", oid: string) {
    if (!repoId || !oid) return;
    openDialog({ kind: "workflow", repoId, action, targetOid: oid });
  }

  async function runReset(oid: string, resetMode: "soft" | "mixed" | "hard") {
    if (!repoId || !oid) return;
    openDialog({ kind: "reset", repoId, targetOid: oid, initialMode: resetMode });
  }

  async function fetchRepo(prune = false) {
    if (!repoId) return;
    const id = pushNotice("info", uiText("正在获取远程更新…", "Fetching updates…"), undefined, 0);
    try {
      const task = await GitCrest.fetchRepo(repoId, prune, true);
      upsertTask(task, { id, success: uiText("已获取远程更新", "Fetch completed") });
    } catch (err) {
      updateNotice(id, "error", formatCoreError(err));
    }
  }

  async function pullRepo() {
    if (!repoId) return;
    const id = pushNotice("info", uiText("正在拉取…", "Pulling…"), undefined, 0);
    try {
      const task = await GitCrest.pullRepo(repoId);
      upsertTask(task, { id, success: uiText("拉取完成", "Pull completed") });
    } catch (err) {
      updateNotice(id, "error", formatCoreError(err));
    }
  }

  async function pushRepo() {
    if (!repoId) return;
    const id = pushNotice("info", uiText("正在推送…", "Pushing…"), undefined, 0);
    try {
      const task = await GitCrest.pushRepo(repoId);
      upsertTask(task, { id, success: uiText("推送完成", "Push completed") });
    } catch (err) {
      updateNotice(id, "error", formatCoreError(err));
    }
  }

  function isSensitiveFilePath(path: string): boolean {
    const lower = path.toLowerCase();
    const parts = lower.split(/[\\/]/);
    const name = parts[parts.length - 1] ?? lower;
    return (
      name === ".env" ||
      name.startsWith(".env.") ||
      name === "id_rsa" ||
      name === "id_dsa" ||
      name === "id_ed25519" ||
      name.startsWith("id_rsa.") ||
      name.startsWith("id_ed25519.") ||
      name.endsWith(".pem") ||
      name.endsWith(".key") ||
      name.endsWith(".p12") ||
      name.endsWith(".pfx") ||
      name === "credentials" ||
      name.startsWith("credentials.") ||
      name.startsWith("secret.") ||
      name.startsWith("secrets.")
    );
  }

  function selectedSensitivePaths(): string[] {
    if (!repoId) return [];
    try {
      return GitCrest.selectedCommitPaths(repoId).filter(isSensitiveFilePath);
    } catch {
      return visibleStatusRows()
        .filter(
          (row) => row.kind === "file" && row.selectedForCommit && isSensitiveFilePath(row.path),
        )
        .map((row) => row.path);
    }
  }

  async function executeCommitCore(expectedHead = ""): Promise<boolean> {
    if (!canCommit()) return false;
    committing.set(true);
    try {
      const message = composeCommitMessage(commitSummary(), commitDescription());
      const requestId = `nsh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const task = await GitCrest.submitCommit(
        repoId,
        message,
        amend(),
        signOff(),
        sign(),
        expectedHead,
        requestId,
      );
      upsertTask(task);
      const finished = await waitForTaskCompletion(task.taskId);
      if (finished && finished.status === "succeeded") {
        // Preserve any newer draft text the user typed while the commit was running.
        if (composeCommitMessage(commitSummary(), commitDescription()) === message) {
          commitSummary.set("");
          commitDescription.set("");
        }
        amend.set(false);
        pushNotice("success", uiText("已创建提交", "Commit created"), message.split("\n")[0]);
        return true;
      }
      if (!finished) {
        pushNotice("info", uiText(`提交已入队 (${task.operation})`, `Commit queued (${task.operation})`), message.split("\n")[0]);
        return false;
      }
      // Preserve draft intact on failure or cancellation so the user's message is never lost.
      if (finished.status === "cancelled") {
        pushNotice("warning", uiText("已取消提交，草稿已保留", "Commit cancelled — draft preserved"));
      }
      return false;
    } catch (err) {
      pushNotice("error", formatCoreError(err));
      return false;
    } finally {
      committing.set(false);
    }
  }

  function runWithSensitiveCommitGuard(
    confirmLabel: string,
    action: () => Promise<boolean>,
  ): Promise<boolean> {
    if (!canCommit()) return Promise.resolve(false);
    if (!statusSummary().hasSensitiveSelected) {
      return action();
    }
    const sensitive = selectedSensitivePaths();
    openDialog({
      kind: "confirmAction",
      title: uiText("确认提交敏感文件", "Confirm committing sensitive files"),
      subtitle: uiText(
        "已选变更包含可能的环境变量或密钥文件（如 .env、.pem、.key）。请确认不包含真实凭据后再继续提交。",
        "Selected changes include potential environment or key files (e.g. .env, .pem, .key). Verify no real secrets are included before committing.",
      ),
      targets: sensitive.length > 0 ? sensitive : undefined,
      confirmLabel,
      danger: true,
      onConfirm: async () => {
        await action();
      },
    });
    return Promise.resolve(false);
  }

  async function submitCommit(expectedHead = ""): Promise<boolean> {
    return runWithSensitiveCommitGuard(
      uiText("仍然提交", "Commit Anyway"),
      () => executeCommitCore(expectedHead),
    );
  }

  async function submitCommitAndPush(expectedHead = ""): Promise<boolean> {
    return runWithSensitiveCommitGuard(
      uiText("仍然提交并推送", "Commit & Push Anyway"),
      async () => {
        const wasAmend = amend();
        const ok = await executeCommitCore(expectedHead);
        if (!ok) return false;
        if (wasAmend) {
          openDialog({ kind: "push", repoId, initialForceWithLease: true });
          return true;
        }
        await pushRepo();
        return true;
      },
    );
  }

  async function submitCommitAndPushTo(expectedHead = ""): Promise<boolean> {
    return runWithSensitiveCommitGuard(
      uiText("仍然提交并推送", "Commit & Push Anyway"),
      async () => {
        const wasAmend = amend();
        const ok = await executeCommitCore(expectedHead);
        if (!ok) return false;
        openDialog({ kind: "push", repoId, initialForceWithLease: wasAmend });
        return true;
      },
    );
  }

  async function submitCommitAndForcePush(expectedHead = ""): Promise<boolean> {
    return runWithSensitiveCommitGuard(
      uiText("仍然提交并强推", "Commit & Force Push Anyway"),
      async () => {
        const ok = await executeCommitCore(expectedHead);
        if (!ok) return false;
        openDialog({ kind: "push", repoId, initialForceWithLease: true });
        return true;
      },
    );
  }

  async function stageAll() {
    if (!repoId) return;
    try {
      const task = await GitCrest.runStaging(repoId, "stageAll", []);
      upsertTask(task);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function unstageAll() {
    if (!repoId) return;
    try {
      const task = await GitCrest.runStaging(repoId, "unstageAll", []);
      upsertTask(task);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  // One checkout can emit status.changed, repository.updated and log.refsChanged.
  // Collect just one frame's notifications without postponing a busy repository.
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  let statusDirty = false;
  let refsDirty = false;
  let forceStatus = false;
  if (repoId) {
    repoEventHandlers.set(repoId, (ev) => {
      lastEventSeq.set(ev.seq);
      if (ev.eventType === "status.changed" && !ev.fullRefresh && ev.changedPaths?.length) {
        // A path-scoped save is already batched by the file watcher. Never reset
        // line selection or rebuild syntax for an unrelated file.
        const selected = selectedFilePath().toLowerCase();
        const affected = ev.changedPaths.some((path) => {
          const changed = path.toLowerCase();
          return changed === selected || selected.startsWith(changed + "/");
        });
        void refreshStatus(false, affected);
        return;
      }
      const all = ev.eventType === "events.resync" ||
        ev.eventType === "repository.updated" || ev.eventType === "repository.commit.completed";
      statusDirty ||= all || ev.eventType === "status.changed";
      refsDirty ||= all || ev.eventType === "log.refsChanged";
      forceStatus ||= ev.eventType === "events.resync";
      if (eventTimer !== undefined || (!statusDirty && !refsDirty)) return;
      eventTimer = setTimeout(() => {
        eventTimer = undefined;
        if (statusDirty) void refreshStatus(forceStatus);
        if (refsDirty) {
          refreshBranchesThenCatalog(scope);
          refreshHistoryNowOrMarkStale(scope);
          if (mode() === "history") {
            void refreshTags();
            void refreshWorktrees();
          }
        }
        statusDirty = refsDirty = forceStatus = false;
      }, 8);
    });
  }

  const scope: RepoWorkspaceScope = {
    repoId,
    mode,
    statusSummary,
    visibleStatusRows,
    viewportOffset,
    selectedFilePath,
    diffScope,
    diffSessionId,
    diffRevision,
    diffError,
    diffStaging,
    diffStats,
    diffOutline,
    diffScrollLine,
    imageDiff,
    blameEnabled,
    blameLines,
    selectedDiffLineCount,
    branches,
    worktrees,
    tags,
    submodules,
    graphId,
    graphRevision,
    graphTotalCommits,
    historyNextOffset,
    historySearchPending,
    selectedCommitOid,
    selectedCommitSubject,
    selectedCommitDetail,
    commitDetailLoading,
    commitDetailError,
    selectedCommitFilePath,
    commitDiffSessionId,
    commitDiffError,
    commitImageDiff,
    historyBranchFilter,
    historySearchQuery,
    historyAuthorFilter,
    historyPathFilter,
    branchSidebarFilter,
    branchPickerFilter,
    worktreePickerFilter,
    commitSummary,
    commitDescription,
    amend,
    signOff,
    sign,
    committing,
    identityMissing,
    commitAiTriggerTick,
    canCommit,
    lastEventSeq,
    syncViewport,
    setViewportOffset,
    refreshStatus,
    refreshCommitContext,
    setAmend,
    triggerCommitAiAssistant,
    toggleCommitSelection,
    toggleGroupSelection,
    selectAllForCommit,
    toggleRowExpanded,
    setFilter,
    openFileDiff,
    loadDiffOutline,
    jumpToDiffLine,
    toggleBlame,
    stageSelectedLines,
    stageHunk,
    stagePaths,
    unstagePaths,
    discardFile,
    undoRecent,
    refreshBranches,
    refreshWorktrees,
    refreshTags,
    refreshSubmodules,
    switchBranch,
    toggleBranchFavorite,
    deleteBranch,
    loadHistory,
    isHistoryStale: () => historyStale,
    markHistoryStale: () => {
      historyStale = true;
    },
    inspectCommit,
    openCommitFileDiff,
    exportCommitPatch,
    runCommitWorkflow,
    runReset,
    fetchRepo,
    pullRepo,
    pushRepo,
    submitCommit,
    submitCommitAndPush,
    submitCommitAndPushTo,
    submitCommitAndForcePush,
    stageAll,
    unstageAll,
    dispose() {
      if (eventTimer !== undefined) clearTimeout(eventTimer);
      repoEventHandlers.delete(repoId);
      repoScopes.delete(repoId);
    },
  };

  if (repoId) {
    repoScopes.set(repoId, scope);
  }
  return scope;
}

export function getRepoScope(repoId: string): RepoWorkspaceScope | null {
  return repoScopes.get(repoId) ?? null;
}

export function disposeRepoScope(repoId: string) {
  const existing = repoScopes.get(repoId);
  if (existing) {
    existing.dispose();
  }
}
