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
  taskDrawerOpen.set(force ?? !taskDrawerOpen());
}

export function openTaskCenterForTask(taskId?: string | null) {
  taskDrawerOpen.set(true);
  if (taskId) {
    highlightedTaskId.set(taskId);
  }
}

export async function refreshTasks(): Promise<TaskDto[]> {
  tasksLoading.set(true);
  try {
    const list = await GitCrest.listTasks();
    tasks.set(list);
    return list;
  } catch {
    return tasks();
  } finally {
    tasksLoading.set(false);
  }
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

// Fine-grained EventBus subscription: only refreshes tasks on task/pipeline events (zero polling storm).
GitCrest.onGlobalEvent((ev) => {
  if (ev.eventType.startsWith("task.") || ev.eventType.startsWith("pipeline.")) {
    void refreshTasks();
  }
});
