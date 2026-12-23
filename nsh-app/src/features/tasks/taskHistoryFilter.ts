// Task history filtering ported from Electron v0.1.13
// (`src/features/tasks/model/task-history-filter.ts`).

import type { RepositoryDto, TaskDto } from "../../api/native";
import { taskOperationLabel, taskOutcome, taskStatusLabel } from "./taskPresentation";

export type TaskHistoryRange = "recent" | "all" | "custom";
export const TASK_DAY_MS = 86_400_000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseLocalDateStart(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed || !DATE_RE.test(trimmed)) return undefined;
  const ms = new Date(`${trimmed}T00:00:00`).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

function parseLocalDateEndExclusive(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed || !DATE_RE.test(trimmed)) return undefined;
  const end = new Date(`${trimmed}T00:00:00`);
  if (!Number.isFinite(end.getTime())) return undefined;
  // Local calendar days include the whole end date, including daylight-saving transitions.
  end.setDate(end.getDate() + 1);
  return end.getTime();
}

export function hasInvalidDateRange(range: TaskHistoryRange, from: string, to: string): boolean {
  if (range !== "custom") return false;
  const f = from.trim();
  const t = to.trim();
  if (f && !DATE_RE.test(f)) return true;
  if (t && !DATE_RE.test(t)) return true;
  return Boolean(f && t && f > t);
}

export function filterTaskHistory(
  tasks: readonly TaskDto[],
  repositories: readonly RepositoryDto[],
  filters: {
    query: string;
    range: TaskHistoryRange;
    from: string;
    to: string;
    now: number;
    targetId?: string | null;
  },
): TaskDto[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const start = parseLocalDateStart(filters.from) ?? -Infinity;
  const end = parseLocalDateEndExclusive(filters.to) ?? Infinity;

  return tasks.filter((task) => {
    if (task.taskId === filters.targetId && !query && filters.range === "recent") return true;
    const active =
      task.status === "queued" || task.status === "running" || task.status === "waitingForInput";
    if (filters.range === "recent" && !active && task.updatedAtMs < filters.now - TASK_DAY_MS) {
      return false;
    }
    if (filters.range === "custom" && (task.updatedAtMs < start || task.updatedAtMs >= end)) {
      return false;
    }
    if (!query) return true;
    const repository = repositories.find(
      (entry) => entry.repoId === (task.repoId || task.resultRepoId),
    );
    return [
      task.taskId,
      task.operation,
      taskOperationLabel(task.operation),
      taskOutcome(task),
      taskStatusLabel(task.status),
      repository?.name,
      repository?.path,
      task.targetPath,
      task.message,
      ...task.logs,
    ]
      .filter(Boolean)
      .join("\n")
      .toLocaleLowerCase()
      .includes(query);
  });
}
