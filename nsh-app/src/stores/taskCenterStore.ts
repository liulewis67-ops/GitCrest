// 4. Task Center Store — background Git tasks & blocking write-lock queries.

import { computed, signal } from "nsh";
import { GitCrest, type TaskDto } from "../api/native";
import { uiText } from "../domain/i18n";
import { pushNotice } from "./dialogStore";

export const tasks = signal<TaskDto[]>([]);
export const taskDrawerOpen = signal(false);
export const highlightedTaskId = signal<string | null>(null);
export const tasksLoading = signal(false);

const lastTaskStatuses = new Map<string, string>();
const autoOpenedConflictTasks = new Set<string>();
let initialTaskSnapshotLoaded = false;

interface TaskWaiter {
  taskId: string;
  resolve: (task: TaskDto | null) => void;
  timer: ReturnType<typeof setTimeout>;
}
const taskWaiters: TaskWaiter[] = [];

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

    if (isInitialSeed || prev === task.status) continue;

    if (task.status === "waitingForInput" && task.repoId && !autoOpenedConflictTasks.has(task.taskId)) {
      autoOpenedConflictTasks.add(task.taskId);
      try {
        GitCrest.openConflictWindow(task.repoId, task.taskId, "");
      } catch {
        // Non-fatal if secondary window cannot open; Task Center retains recovery entry.
      }
    } else if (task.status === "failed") {
      pushNotice(
        "error",
        uiText(`任务失败：${task.operation}`, `Task failed: ${task.operation}`),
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
      resolve(tasks().find((t) => t.taskId === taskId) ?? null);
    }, timeoutMs);
    taskWaiters.push({ taskId, resolve, timer });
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

export function upsertTask(task: TaskDto) {
  const current = tasks();
  const idx = current.findIndex((item) => item.taskId === task.taskId);
  if (idx >= 0) {
    const next = [...current];
    next[idx] = task;
    tasks.set(next);
  } else {
    tasks.set([task, ...current]);
  }
  notifyTaskTransitions([task], false);
}

// Fine-grained EventBus subscription: coalesces rapid task/pipeline bursts into clean refreshes.
GitCrest.onGlobalEvent((ev) => {
  if (ev.eventType.startsWith("task.") || ev.eventType.startsWith("pipeline.")) {
    scheduleTaskRefresh(120);
  }
});
