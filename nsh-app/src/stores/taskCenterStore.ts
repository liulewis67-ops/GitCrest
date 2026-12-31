// 4. Task Center Store — background Git tasks & blocking write-lock queries.

import { computed, host, signal } from "nsh";
import { GitCrest, type TaskDto } from "../api/native";
import { uiText } from "../domain/i18n";
import { taskOperationLabel } from "../features/tasks/taskPresentation";
import { dismissNotice, pushNotice, updateNotice } from "./dialogStore";
import { notificationsEnabled } from "./settingsStore";

export interface PipelineTriggerPrompt {
  runId: string;
  repoId: string;
  ruleId: string;
  ruleName: string;
  sourceBranch: string;
  targets: string[];
  protectedTarget: boolean;
  commandDescriptions: string[];
}

export const tasks = signal<TaskDto[]>([]);
export const taskDrawerOpen = signal(false);
export const highlightedTaskId = signal<string | null>(null);
export const tasksLoading = signal(false);
export const pendingPipelineTriggers = signal<PipelineTriggerPrompt[]>([]);

export function dismissPipelineTrigger(runId: string) {
  pendingPipelineTriggers.set(
    pendingPipelineTriggers().filter((item) => item.runId !== runId),
  );
}

const lastTaskStatuses = new Map<string, string>();
interface TaskNotice {
  id: string;
  success: string;
  detail?: string;
}
const taskNotices = new Map<string, TaskNotice>();

function finishNotice(task: TaskDto): boolean {
  const feedback = taskNotices.get(task.taskId);
  if (!feedback || !isTerminalOrWaiting(task.status)) return false;
  taskNotices.delete(task.taskId);
  if (task.status === "succeeded") {
    updateNotice(feedback.id, "success", feedback.success, feedback.detail);
  } else if (task.status === "failed") {
    const operation = taskOperationLabel(task.operation);
    updateNotice(feedback.id, "error", uiText(`${operation}失败`, `${operation} failed`), task.message || undefined);
  } else if (task.status === "waitingForInput") {
    updateNotice(feedback.id, "warning", uiText("需要处理冲突", "Conflicts need attention"), task.message || undefined);
  } else {
    updateNotice(feedback.id, "info", uiText("操作已取消", "Operation cancelled"));
  }
  return true;
}
const autoOpenedConflictTasks = new Set<string>();
let initialTaskSnapshotLoaded = false;

export type TaskTransitionListener = (task: TaskDto, prevStatus: string | undefined) => void;
const taskTransitionListeners = new Set<TaskTransitionListener>();

export function onTaskTransition(listener: TaskTransitionListener): () => void {
  taskTransitionListeners.add(listener);
  return () => {
    taskTransitionListeners.delete(listener);
  };
}

interface TaskWaiter {
  taskId: string;
  resolve: (task: TaskDto | null) => void;
  timer: ReturnType<typeof setTimeout>;
}
const taskWaiters: TaskWaiter[] = [];
let activePollTimer: ReturnType<typeof setInterval> | undefined;

function hasInFlightWork(): boolean {
  if (taskWaiters.length > 0) return true;
  return tasks().some((task) => task.status === "queued" || task.status === "running");
}

function ensureActiveTaskPolling() {
  if (hasInFlightWork()) {
    if (activePollTimer === undefined) {
      activePollTimer = setInterval(() => {
        if (!hasInFlightWork()) {
          if (activePollTimer !== undefined) {
            clearInterval(activePollTimer);
            activePollTimer = undefined;
          }
          return;
        }
        void refreshTasks();
      }, 400);
    }
  } else if (activePollTimer !== undefined) {
    clearInterval(activePollTimer);
    activePollTimer = undefined;
  }
}

function isTerminalOrWaiting(status: string): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "waitingForInput"
  );
}

function notifyTaskTransitions(nextList: TaskDto[], isInitialSeed: boolean) {
  for (const task of nextList) {
    const prev = lastTaskStatuses.get(task.taskId);
    lastTaskStatuses.set(task.taskId, task.status);

    if (isTerminalOrWaiting(task.status)) {
      for (let i = taskWaiters.length - 1; i >= 0; i -= 1) {
        if (taskWaiters[i].taskId === task.taskId) {
          const waiter = taskWaiters.splice(i, 1)[0];
          clearTimeout(waiter.timer);
          waiter.resolve(task);
        }
      }
    }

    const updatedNotice = finishNotice(task);
    if ((isInitialSeed && prev === undefined) || prev === task.status) continue;

    if (isTerminalOrWaiting(task.status)) {
      for (const listener of taskTransitionListeners) {
        try {
          listener(task, prev);
        } catch {
          // Isolate subscriber errors so remaining task transitions still fire
        }
      }
    }

    if (
      prev === "waitingForInput" &&
      (task.status === "succeeded" || task.status === "cancelled") &&
      task.repoId
    ) {
      try {
        GitCrest.closeConflictWindow(task.repoId, task.taskId);
      } catch {
        // Ignore if no ConflictWindow is open for this task
      }
    }

    if (task.status === "waitingForInput" && task.repoId && !autoOpenedConflictTasks.has(task.taskId)) {
      autoOpenedConflictTasks.add(task.taskId);
      try {
        GitCrest.openConflictWindow(task.repoId, task.taskId, "");
      } catch {
        // Non-fatal if secondary window cannot open; Task Center retains recovery entry.
      }
    } else if (!updatedNotice && task.status === "failed") {
      const opLabel = taskOperationLabel(task.operation);
      pushNotice(
        "error",
        uiText(`任务失败：${opLabel}`, `Task failed: ${opLabel}`),
        task.message || undefined,
      );
    } else if (
      !updatedNotice &&
      task.status === "succeeded" &&
      notificationsEnabled() &&
      ["push", "pull", "rebase", "merge", "clone", "cherryPick", "revert"].includes(task.operation)
    ) {
      const opLabel = taskOperationLabel(task.operation);
      pushNotice(
        "success",
        uiText(`后台任务已完成：${opLabel}`, `Task completed: ${opLabel}`),
        task.message || undefined,
      );
    }
  }
}

export function waitForTaskCompletion(
  taskId: string,
  timeoutMs = 120_000,
): Promise<TaskDto | null> {
  const existing = tasks().find((t) => t.taskId === taskId);
  if (existing && isTerminalOrWaiting(existing.status)) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const idx = taskWaiters.findIndex((w) => w.taskId === taskId && w.resolve === resolve);
      if (idx >= 0) taskWaiters.splice(idx, 1);
      ensureActiveTaskPolling();
      resolve(tasks().find((t) => t.taskId === taskId) ?? null);
    }, timeoutMs);
    taskWaiters.push({ taskId, resolve, timer });
    ensureActiveTaskPolling();
    scheduleTaskRefresh(60);
  });
}

export const activeTasks = computed(() =>
  tasks().filter(
    (task) =>
      task.status === "queued" || task.status === "running" || task.status === "waitingForInput",
  ),
);

export const activeTaskCount = computed(() => activeTasks().length);

export const waitingConflictTasks = computed(() =>
  tasks().filter((task) => task.status === "waitingForInput"),
);

export function hasBlockingWriteTask(repoId: string): boolean {
  if (!repoId) return false;
  return activeTasks().some(
    (task) => task.repoId === repoId && (task.status === "queued" || task.status === "running"),
  );
}

export function toggleTaskDrawer(force?: boolean) {
  const next = force ?? !taskDrawerOpen();
  taskDrawerOpen.set(next);
  if (!next) {
    highlightedTaskId.set(null);
  }
}

export function openTaskCenterForTask(taskId?: string | null) {
  if (taskId) {
    highlightedTaskId.set(taskId);
  }
  taskDrawerOpen.set(true);
}

let inFlightRefresh: Promise<TaskDto[]> | null = null;
let trailingDirty = false;
let coalesceTimer: ReturnType<typeof setTimeout> | undefined;

export async function refreshTasks(): Promise<TaskDto[]> {
  if (coalesceTimer !== undefined) {
    clearTimeout(coalesceTimer);
    coalesceTimer = undefined;
  }
  if (inFlightRefresh) {
    trailingDirty = true;
    return inFlightRefresh;
  }
  tasksLoading.set(true);
  const run = (async () => {
    try {
      const list = await GitCrest.listTasks();
      const isInitialSeed = !initialTaskSnapshotLoaded;
      initialTaskSnapshotLoaded = true;
      tasks.set(list);
      notifyTaskTransitions(list, isInitialSeed);
      ensureActiveTaskPolling();
      return list;
    } catch {
      return tasks();
    } finally {
      tasksLoading.set(false);
      inFlightRefresh = null;
      if (trailingDirty) {
        trailingDirty = false;
        void refreshTasks();
      }
    }
  })();
  inFlightRefresh = run;
  return run;
}

/** Coalesced event-driven task refresh (matches v0.1.13 `useTaskCenter.scheduleRefresh`). */
export function scheduleTaskRefresh(coalesceWindowMs = 120) {
  if (inFlightRefresh) {
    trailingDirty = true;
    return;
  }
  if (coalesceWindowMs <= 0) {
    void refreshTasks();
    return;
  }
  if (coalesceTimer !== undefined) return;
  coalesceTimer = setTimeout(() => {
    coalesceTimer = undefined;
    void refreshTasks();
  }, coalesceWindowMs);
}

export function upsertTask(task: TaskDto, feedback?: TaskNotice) {
  const current = tasks();
  const idx = current.findIndex((item) => item.taskId === task.taskId);
  // A fast operation can post its completion before the submit call returns.
  if (idx >= 0 && isTerminalOrWaiting(current[idx].status) && !isTerminalOrWaiting(task.status)) {
    if (feedback) {
      dismissNotice(feedback.id);
    }
    return;
  }
  if (feedback) taskNotices.set(task.taskId, feedback);
  if (idx >= 0) {
    const next = [...current];
    next[idx] = task;
    tasks.set(next);
  } else {
    tasks.set([task, ...current]);
  }
  notifyTaskTransitions([task], false);
  ensureActiveTaskPolling();
}

// Fine-grained EventBus subscription: coalesces rapid task/pipeline bursts into clean refreshes
// and surfaces automatic `afterPush`/`afterCommit` pipeline trigger confirmation prompts.
// Guarded to the main window so `DiffReadOnly` and `ConflictSession` secondary windows do not
// invoke `onGlobalEvent` (which requires `WindowCapability::MainReadWrite`) during bundle evaluation.
const windowRole = ((host.params ?? {}) as Record<string, unknown>).role;
if (!windowRole || windowRole === "main") {
  try {
    GitCrest.onGlobalEvent((ev) => {
      if (ev.eventType === "pipeline.trigger.pending" && ev.payloadJson) {
        try {
          const payload = JSON.parse(ev.payloadJson) as Record<string, unknown>;
          const runId = typeof payload.runId === "string" ? payload.runId : "";
          const repoId = ev.repoId || (typeof payload.repoId === "string" ? payload.repoId : "");
          const targets = Array.isArray(payload.targets)
            ? payload.targets.filter((item): item is string => typeof item === "string")
            : [];
          const commandDescriptions = Array.isArray(payload.commandDescriptions)
            ? payload.commandDescriptions.filter((item): item is string => typeof item === "string")
            : [];
          if (runId && repoId && (targets.length > 0 || commandDescriptions.length > 0)) {
            const prompt: PipelineTriggerPrompt = {
              runId,
              repoId,
              ruleId: typeof payload.ruleId === "string" ? payload.ruleId : "",
              ruleName: typeof payload.ruleName === "string" ? payload.ruleName : "",
              sourceBranch: typeof payload.sourceBranch === "string" ? payload.sourceBranch : "",
              targets,
              protectedTarget: payload.protectedTarget === true,
              commandDescriptions,
            };
            pendingPipelineTriggers.set([
              ...pendingPipelineTriggers().filter((existing) => existing.runId !== runId),
              prompt,
            ]);
          }
        } catch {
          // Ignore malformed event payload
        }
      } else if (ev.eventType === "pipeline.run.updated" && ev.payloadJson) {
        try {
          const payload = JSON.parse(ev.payloadJson) as Record<string, unknown>;
          const runId = typeof payload.runId === "string" ? payload.runId : "";
          const status = typeof payload.status === "string" ? payload.status : "";
          if (runId && status && status !== "pendingConfirmation") {
            dismissPipelineTrigger(runId);
          }
        } catch {
          // Ignore malformed event payload
        }
      } else if (ev.eventType === "pipeline.conflict.aborted" && ev.payloadJson) {
        try {
          const payload = JSON.parse(ev.payloadJson) as Record<string, unknown>;
          const targetBranch = typeof payload.targetBranch === "string" ? payload.targetBranch : "";
          pushNotice(
            "warning",
            uiText("自动化合并冲突已中止", "Automation merge aborted"),
            targetBranch
              ? uiText(
                  `目标分支 ${targetBranch} 的冲突合并已中止，可在任务中心继续或跳过。`,
                  `Conflict resolution for ${targetBranch} was aborted; resume or skip from Task Center.`,
                )
              : undefined,
          );
        } catch {
          // Ignore malformed event payload
        }
      }
      if (ev.eventType === "task.completed" || ev.eventType === "events.resync") {
        // A pending progress timer must never delay the final state.
        scheduleTaskRefresh(0);
      } else if (
        ev.eventType.startsWith("task.") ||
        ev.eventType.startsWith("pipeline.") ||
        ((ev.eventType === "repository.updated" ||
          ev.eventType === "status.changed" ||
          ev.eventType === "log.refsChanged") &&
          waitingConflictTasks().some((task) => !ev.repoId || task.repoId === ev.repoId))
      ) {
        scheduleTaskRefresh(120);
      }
    });
  } catch {
    // Ignore when bridge capability does not allow global event subscription.
  }
}
