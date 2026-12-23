// 4. Task Center Store — background Git tasks & blocking write-lock queries.

import { computed, signal } from "nsh";
import { GitCrest, type TaskDto } from "../api/native";

export const tasks = signal<TaskDto[]>([]);
export const taskDrawerOpen = signal(false);
export const highlightedTaskId = signal<string | null>(null);
export const tasksLoading = signal(false);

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
      tasks.set(list);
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
}

// Fine-grained EventBus subscription: coalesces rapid task/pipeline bursts into clean refreshes.
GitCrest.onGlobalEvent((ev) => {
  if (ev.eventType.startsWith("task.") || ev.eventType.startsWith("pipeline.")) {
    scheduleTaskRefresh(120);
  }
});
