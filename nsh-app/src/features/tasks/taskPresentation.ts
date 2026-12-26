// Task presentation helpers ported from Electron v0.1.13
// (`src/features/tasks/model/task-presentation.ts`).

import type { RepositoryDto, TaskDto } from "../../api/native";
import { getLocale, t, type MessageKey } from "../../domain/i18n";

const OPERATIONS: Record<string, MessageKey> = {
  fetch: "tk.op.fetch",
  fetchBackground: "tk.op.fetchBackground",
  fetchPrune: "tk.op.fetchPrune",
  push: "tk.op.push",
  pushForceWithLease: "tk.op.pushForceWithLease",
  pullMerge: "tk.op.pullMerge",
  pullMergeCarry: "tk.op.pullMerge",
  pullRebase: "tk.op.pullRebase",
  pullRebaseCarry: "tk.op.pullRebase",
  pullFastForward: "tk.op.pullFastForward",
  clone: "tk.op.clone",
  commit: "tk.op.commit",
  stageFile: "tk.op.stage",
  stagePaths: "tk.op.stage",
  stage: "tk.op.stage",
  stageAll: "tk.op.stage",
  stageHunks: "tk.op.stage",
  unstageFile: "tk.op.unstage",
  unstagePaths: "tk.op.unstage",
  unstage: "tk.op.unstage",
  unstageAll: "tk.op.unstage",
  unstageHunks: "tk.op.unstage",
  discardChanges: "tk.op.discard",
  branchCreate: "tk.op.branchCreate",
  branchRename: "tk.op.branchRename",
  branchDelete: "tk.op.branchDelete",
  branchSwitch: "tk.op.branchSwitch",
  branchSwitchRemote: "tk.op.branchSwitch",
  branchSwitchCommit: "tk.op.checkoutCommit",
  worktreeCreate: "tk.op.worktreeCreate",
  worktreeRemove: "tk.op.worktreeRemove",
  worktreePrune: "tk.op.worktreePrune",
  remoteAdd: "tk.op.remoteAdd",
  remoteDelete: "tk.op.remoteDelete",
  remoteSetUrl: "tk.op.remoteSetUrl",
  remoteSetDefault: "tk.op.remoteSetDefault",
  remoteSetUpstream: "tk.op.remoteSetUpstream",
  remoteBranchDelete: "tk.op.remoteBranchDelete",
  resolveConflicts: "cf.title",
  merge: "tk.op.merge",
  cherryPick: "tk.op.cherryPick",
  revert: "tk.op.revert",
  rebase: "tk.op.rebase",
  rebaseRollback: "tk.op.rebaseRollback",
  reset: "tk.op.reset",
  resetRestore: "tk.op.resetRestore",
  pushTag: "tk.op.pushTag",
  deleteRemoteTag: "tk.op.deleteRemoteTag",
  stashPush: "tk.op.stashPush",
  stashApply: "tk.op.stashApply",
  stashPop: "tk.op.stashPop",
  stashDrop: "tk.op.stashDrop",
  workflowConflictSave: "tk.op.conflictSave",
  workflowConflictResolved: "tk.op.conflictResolved",
  shelfCreate: "tk.op.shelfCreate",
  shelfDelete: "tk.op.shelfDelete",
  undoRecentOperation: "tk.op.undo",
  operationAction: "tk.op.operationAction",
  workflowContinue: "tk.op.workflowContinue",
  workflowSkip: "tk.op.workflowSkip",
  workflowAbort: "tk.op.workflowAbort",
};

const PHASES: Record<string, MessageKey> = {
  "Waiting for repository access": "tk.phase.queued",
  "Waiting for submodule access": "tk.phase.queued",
  "Waiting for worktree access": "tk.phase.queued",
  Starting: "tk.phase.starting",
  "Enumerating objects": "tk.phase.enumerating",
  "Receiving objects": "tk.phase.receiving",
  "Writing objects": "tk.phase.writing",
  "Compressing objects": "tk.phase.compressing",
  "Resolving deltas": "tk.phase.resolving",
  Complete: "tk.phase.complete",
  Completed: "tk.phase.complete",
  Failed: "tk.phase.failed",
  Cancelled: "tk.phase.cancelled",
  "Waiting for input": "tk.phase.waiting",
  Interrupted: "tk.phase.interrupted",
  Stopped: "tk.phase.stopped",
};

const STATUS_KEYS: Record<string, MessageKey> = {
  queued: "tk.status.queued",
  running: "tk.status.running",
  waitingForInput: "tk.status.waitingForInput",
  succeeded: "tk.status.succeeded",
  failed: "tk.status.failed",
  cancelled: "tk.status.cancelled",
};

const OUTCOME_KEYS: Record<string, MessageKey> = {
  queued: "tk.outcome.queued",
  running: "tk.outcome.running",
  waitingForInput: "tk.outcome.waitingForInput",
  succeeded: "tk.outcome.succeeded",
  failed: "tk.outcome.failed",
  cancelled: "tk.outcome.cancelled",
};

const FAILURE_HINTS: Record<string, MessageKey> = {
  LOCAL_CHANGES_WOULD_BE_OVERWRITTEN: "tk.failure.localChanges",
  UNTRACKED_FILES_WOULD_BE_OVERWRITTEN: "tk.failure.untrackedFiles",
  HISTORY_CONFLICT: "tk.failure.historyConflict",
  RESTORE_CONFLICT: "tk.failure.restoreConflict",
  GIT_OPERATION_PAUSED: "tk.failure.paused",
  AUTHENTICATION_FAILED: "tk.error.authentication",
  REMOTE_POLICY_REJECTED: "tk.failure.remotePolicy",
  LEASE_STALE: "tk.failure.leaseStale",
  PUSH_REJECTED: "tk.error.pushRejected",
  PRECONDITION_CHANGED: "tk.failure.preconditionChanged",
  OUTCOME_UNKNOWN: "tk.error.outcomeUnknown",
  GIT_UNAVAILABLE: "tk.error.gitUnavailable",
  NETWORK: "tk.error.network",
  TIMED_OUT: "tk.failure.timedOut",
  COMMAND_FAILED: "tk.error.commandFailed",
};

const ERROR_CATEGORY_HINTS: Record<string, MessageKey> = {
  authentication: "tk.error.authentication",
  network: "tk.error.network",
  gitUnavailable: "tk.error.gitUnavailable",
  commandFailed: "tk.error.commandFailed",
  pushRejected: "tk.error.pushRejected",
  outcomeUnknown: "tk.error.outcomeUnknown",
};

export function taskOperationLabel(operation: string): string {
  const name = /^(stashApply|stashPop):/.test(operation) ? operation.split(":", 1)[0] : operation;
  const key = operation.startsWith("shelfApply:")
    ? "tk.op.shelfApply"
    : Object.prototype.hasOwnProperty.call(OPERATIONS, name)
      ? OPERATIONS[name]
      : undefined;
  return t(key || (operation.startsWith("workflow") ? "tk.op.workflow" : "tk.op.other"));
}

export function taskStatusLabel(status: string): string {
  const key = Object.prototype.hasOwnProperty.call(STATUS_KEYS, status)
    ? STATUS_KEYS[status]
    : undefined;
  return key ? t(key) : status;
}

export function taskPhaseLabel(phase: string): string {
  return t(Object.prototype.hasOwnProperty.call(PHASES, phase) ? PHASES[phase] : "tk.phase.working");
}

export function failureCodeHint(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  if (Object.prototype.hasOwnProperty.call(FAILURE_HINTS, code)) {
    return t(FAILURE_HINTS[code]);
  }
  return undefined;
}

export function taskFailureHint(task: TaskDto): string | undefined {
  if (task.failureCode && Object.prototype.hasOwnProperty.call(FAILURE_HINTS, task.failureCode)) {
    return t(FAILURE_HINTS[task.failureCode]);
  }
  if (
    task.errorCategory &&
    Object.prototype.hasOwnProperty.call(ERROR_CATEGORY_HINTS, task.errorCategory)
  ) {
    return t(ERROR_CATEGORY_HINTS[task.errorCategory]);
  }
  return undefined;
}

export function taskOutcome(task: TaskDto): string {
  if (task.status === "succeeded") {
    if (task.operation.startsWith("fetch")) return t("tk.outcome.fetch");
    if (task.operation.startsWith("push")) return t("tk.outcome.push");
    if (task.operation === "clone") return t("tk.outcome.clone");
    if (task.operation === "commit") return t("tk.outcome.commit");
  }
  const key = Object.prototype.hasOwnProperty.call(OUTCOME_KEYS, task.status)
    ? OUTCOME_KEYS[task.status]
    : "tk.outcome.running";
  return t(key, { operation: taskOperationLabel(task.operation) });
}

const REALISTIC_EPOCH_MS = 946_684_800_000;

export function isRealisticTimestamp(timestamp: number): boolean {
  return Number.isFinite(timestamp) && timestamp >= REALISTIC_EPOCH_MS;
}

export function formatTaskDuration(createdAtMs: number, updatedAtMs: number): string | undefined {
  if (
    !isRealisticTimestamp(createdAtMs) ||
    !isRealisticTimestamp(updatedAtMs) ||
    updatedAtMs < createdAtMs
  ) {
    return undefined;
  }
  const elapsedMs = updatedAtMs - createdAtMs;
  if (elapsedMs < 1000 || elapsedMs >= 86_400_000) return undefined;
  if (elapsedMs < 10_000) return `${(elapsedMs / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(elapsedMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export type LogLineKind = "command" | "error" | "warning" | "remote" | "plain";

export function classifyLogLine(line: string): LogLineKind {
  const trimmed = line.trimStart();
  if (/^(?:git\s|\$\s)/.test(trimmed)) return "command";
  if (
    /^(?:fatal:|error:|! \[|CONFLICT\b|remote:\s*(?:error|fatal):|gpg:.*(?:failed|error)|Git command failed\b|Hook (?:command )?failed\b)/i.test(
      trimmed,
    )
  ) {
    return "error";
  }
  if (/^(?:warning:|hint:|remote:\s*warning:)/i.test(trimmed)) return "warning";
  if (/^remote:/i.test(trimmed)) return "remote";
  return "plain";
}

export function taskRelativeTime(timestamp: number, now = Date.now()): string {
  if (!isRealisticTimestamp(timestamp)) return "";
  const seconds = Math.round((timestamp - now) / 1000);
  if (Math.abs(seconds) < 60) return t("tk.justNow");
  const [divisor, unit] =
    Math.abs(seconds) < 3600
      ? ([60, "minute"] as const)
      : Math.abs(seconds) < 86400
        ? ([3600, "hour"] as const)
        : ([86400, "day"] as const);
  const count = Math.round(seconds / divisor);
  try {
    return new Intl.RelativeTimeFormat(getLocale(), { numeric: "auto" }).format(count, unit);
  } catch {
    const abs = Math.abs(count);
    const zh = getLocale() === "zh";
    if (unit === "minute") return zh ? `${abs} 分钟前` : `${abs}m ago`;
    if (unit === "hour") return zh ? `${abs} 小时前` : `${abs}h ago`;
    return zh ? `${abs} 天前` : `${abs}d ago`;
  }
}

export function getRepositoryDisplayName(path: string): string {
  const cleaned = path.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return t("tk.repository");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

export interface TaskRepositoryGroup {
  key: string;
  name: string;
  tasks: TaskDto[];
}

export function groupTasksByRepository(
  tasks: readonly TaskDto[],
  repositories: readonly RepositoryDto[],
): TaskRepositoryGroup[] {
  const groups = new Map<string, TaskRepositoryGroup>();
  const sorted = [...tasks].sort((left, right) => {
    const l = isRealisticTimestamp(left.createdAtMs) ? left.createdAtMs : left.updatedAtMs;
    const r = isRealisticTimestamp(right.createdAtMs) ? right.createdAtMs : right.updatedAtMs;
    return r - l;
  });
  for (const task of sorted) {
    const repoId = task.repoId || task.resultRepoId;
    const repository = repositories.find((entry) => entry.repoId === repoId);
    const key = repoId || task.targetPath || "unassigned";
    let group = groups.get(key);
    if (!group) {
      const name = repository
        ? repository.name || getRepositoryDisplayName(repository.path)
        : task.targetPath
          ? getRepositoryDisplayName(task.targetPath)
          : t("tk.repository");
      group = { key, name, tasks: [] };
      groups.set(key, group);
    }
    group.tasks.push(task);
  }
  return [...groups.values()];
}
