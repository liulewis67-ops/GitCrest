// 3. Per-Repository Isolated Workspace Store (`RepoScopeMap`)
// Every open repository gets its own independent set of fine-grained NSH Signals and a dedicated
// `GitCrest.onRepoEvent(repoId, ...)` listener so background tabs do zero work on active-tab edits.

import { computed, signal, type Computed, type Signal } from "nsh";
import {
  GitCrest,
  type BranchDto,
  type StatusSummaryDto,
  type StructureOutlineItemDto,
  type VirtualStatusRow,
} from "../api/native";
import { composeCommitMessage } from "../domain/commit-message";
import { formatCoreError } from "../domain/i18n";
import { pushNotice } from "./dialogStore";
import { fullFileDiffMode } from "./settingsStore";
import { hasBlockingWriteTask, upsertTask } from "./taskCenterStore";

export type WorkspaceMode = "changes" | "history" | "conflicts";

const VIEWPORT_SLICE_SIZE = 80;

function emptyStatusSummary(repoId: string): StatusSummaryDto {
  return {
    repoId,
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

export interface RepoWorkspaceScope {
  readonly repoId: string;
  readonly mode: Signal<WorkspaceMode>;
  readonly statusSummary: Signal<StatusSummaryDto>;
  readonly visibleStatusRows: Signal<VirtualStatusRow[]>;
  readonly viewportOffset: Signal<number>;
  readonly selectedFilePath: Signal<string>;
  readonly diffSessionId: Signal<string>;
  readonly diffOutline: Signal<StructureOutlineItemDto[]>;
  readonly selectedDiffLineCount: Signal<number>;
  readonly branches: Signal<BranchDto[]>;
  readonly graphId: Signal<string>;
  readonly graphTotalCommits: Signal<number>;
  readonly selectedCommitOid: Signal<string>;
  readonly selectedCommitSubject: Signal<string>;
  readonly historyBranchFilter: Signal<string>;
  readonly historySearchQuery: Signal<string>;
  readonly commitSummary: Signal<string>;
  readonly commitDescription: Signal<string>;
  readonly amend: Signal<boolean>;
  readonly signOff: Signal<boolean>;
  readonly sign: Signal<boolean>;
  readonly committing: Signal<boolean>;
  readonly canCommit: Computed<boolean>;
  readonly lastEventSeq: Signal<number>;

  syncViewport(): void;
  setViewportOffset(offset: number): void;
  refreshStatus(force?: boolean): Promise<void>;
  toggleCommitSelection(path: string): void;
  toggleGroupSelection(group: string, dirPrefix: string, selected: boolean): void;
  selectAllForCommit(selected: boolean): void;
  toggleRowExpanded(rowId: string): void;
  setFilter(query: string, treeMode?: boolean): void;
  openFileDiff(path: string): Promise<void>;
  refreshBranches(): Promise<void>;
  loadHistory(offset?: number, limit?: number): Promise<void>;
  submitCommit(expectedHead?: string): Promise<boolean>;
  stageAll(): Promise<void>;
  unstageAll(): Promise<void>;
  dispose(): void;
}

const repoScopes = new Map<string, RepoWorkspaceScope>();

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
  const diffSessionId = signal("");
  const diffOutline = signal<StructureOutlineItemDto[]>([]);
  const selectedDiffLineCount = signal(0);
  const branches = signal<BranchDto[]>([]);
  const graphId = signal("");
  const graphTotalCommits = signal(0);
  const selectedCommitOid = signal("");
  const selectedCommitSubject = signal("");
  const historyBranchFilter = signal("");
  const historySearchQuery = signal("");
  const commitSummary = signal("");
  const commitDescription = signal("");
  const amend = signal(false);
  const signOff = signal(false);
  const sign = signal(false);
  const committing = signal(false);
  const lastEventSeq = signal(0);

  // Pure local computed signal (< 0.05ms latency, zero Rust/Git/SQLite side effects).
  const canCommit = computed(() => {
    if (!repoId || committing()) return false;
    const summary = statusSummary();
    if (summary.conflictedCount > 0) return false;
    if (hasBlockingWriteTask(repoId)) return false;
    const hasMessage = commitSummary().trim().length > 0;
    const hasSelection = summary.selectedCount > 0 || amend();
    return hasMessage && hasSelection;
  });

  function syncViewport() {
    if (!repoId) return;
    visibleStatusRows.set(
      GitCrest.readVisibleStatusRows(repoId, viewportOffset(), VIEWPORT_SLICE_SIZE),
    );
  }

  function setViewportOffset(offset: number) {
    const clamped = Math.max(0, Math.floor(offset));
    if (clamped === viewportOffset()) return;
    viewportOffset.set(clamped);
    syncViewport();
  }

  async function refreshStatus(force = false) {
    if (!repoId) return;
    try {
      const next = await GitCrest.refreshStatus(repoId, force);
      statusSummary.set(next);
      syncViewport();
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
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

  async function openFileDiff(path: string) {
    if (!repoId || !path) return;
    selectedFilePath.set(path);
    try {
      const nextState = await GitCrest.openRepoFileDiff(repoId, path, fullFileDiffMode());
      diffSessionId.set(nextState.activeDiffSession);
      diffOutline.set(GitCrest.readDiffOutline(nextState.activeDiffSession));
      selectedDiffLineCount.set(0);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function refreshBranches() {
    if (!repoId) return;
    try {
      branches.set(await GitCrest.listBranches(repoId));
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function loadHistory(offset = 0, limit = 200) {
    if (!repoId) return;
    try {
      const meta = await GitCrest.loadHistory(
        repoId,
        offset,
        limit,
        historyBranchFilter(),
        historySearchQuery(),
      );
      graphId.set(meta.graphId);
      graphTotalCommits.set(meta.totalLoaded);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function submitCommit(expectedHead = ""): Promise<boolean> {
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
      commitSummary.set("");
      commitDescription.set("");
      amend.set(false);
      pushNotice("success", `Commit queued (${task.operation})`, message.split("\n")[0]);
      return true;
    } catch (err) {
      pushNotice("error", formatCoreError(err));
      return false;
    } finally {
      committing.set(false);
    }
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

  // Subscribe strictly to this `repoId`'s EventBus stream — zero cross-tab wakeups!
  const stopEvents = repoId
    ? GitCrest.onRepoEvent(repoId, (ev) => {
        lastEventSeq.set(ev.seq);
        if (ev.eventType === "status.changed" || ev.eventType === "events.resync") {
          void refreshStatus(false);
        }
        if (ev.eventType === "log.refsChanged" || ev.eventType === "repository.updated") {
          void refreshBranches();
          if (mode() === "history") {
            void loadHistory(0, 200);
          }
        }
      })
    : () => {};

  const scope: RepoWorkspaceScope = {
    repoId,
    mode,
    statusSummary,
    visibleStatusRows,
    viewportOffset,
    selectedFilePath,
    diffSessionId,
    diffOutline,
    selectedDiffLineCount,
    branches,
    graphId,
    graphTotalCommits,
    selectedCommitOid,
    selectedCommitSubject,
    historyBranchFilter,
    historySearchQuery,
    commitSummary,
    commitDescription,
    amend,
    signOff,
    sign,
    committing,
    canCommit,
    lastEventSeq,
    syncViewport,
    setViewportOffset,
    refreshStatus,
    toggleCommitSelection,
    toggleGroupSelection,
    selectAllForCommit,
    toggleRowExpanded,
    setFilter,
    openFileDiff,
    refreshBranches,
    loadHistory,
    submitCommit,
    stageAll,
    unstageAll,
    dispose() {
      stopEvents();
      repoScopes.delete(repoId);
    },
  };

  if (repoId) {
    repoScopes.set(repoId, scope);
  }
  return scope;
}

export function disposeRepoScope(repoId: string) {
  const existing = repoScopes.get(repoId);
  if (existing) {
    existing.dispose();
  }
}
