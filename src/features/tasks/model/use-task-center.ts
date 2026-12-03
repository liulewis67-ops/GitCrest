import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { t } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import type { GitCrestApiClient, TaskSnapshotResponse } from "../../../api/client";

export function useTaskCenter(getApi: () => GitCrestApiClient | undefined) {
  const [tasks, setTasks] = useState<TaskSnapshotResponse[]>([]);
  const [error, setError] = useState<DisplayError>("");
  const [actionId, setActionId] = useState("");
  const refreshControllerRef = useRef<AbortController>();
  const refreshGenerationRef = useRef(0);
  const inFlightRefreshRef = useRef<Promise<void> | null>(null);
  const trailingDirtyRef = useRef(false);
  const coalesceTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => {
    refreshGenerationRef.current += 1;
    trailingDirtyRef.current = false;
    if (coalesceTimerRef.current) clearTimeout(coalesceTimerRef.current);
    coalesceTimerRef.current = undefined;
    refreshControllerRef.current?.abort();
    refreshControllerRef.current = undefined;
    inFlightRefreshRef.current = null;
  }, []);

  async function refresh() {
    const api = getApi();
    if (!api) return;
    if (coalesceTimerRef.current) {
      clearTimeout(coalesceTimerRef.current);
      coalesceTimerRef.current = undefined;
    }
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    const generation = ++refreshGenerationRef.current;
    refreshControllerRef.current = controller;
    const run = (async () => {
      try {
        const currentTasks = await api.withSignal(controller.signal).listTasks();
        if (!controller.signal.aborted && refreshGenerationRef.current === generation) {
          setTasks(currentTasks);
          setError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted && refreshGenerationRef.current === generation) {
          setError(describeApiError(reason, t("err.taskHistory")));
        }
      } finally {
        if (refreshControllerRef.current === controller) refreshControllerRef.current = undefined;
        if (refreshGenerationRef.current === generation) inFlightRefreshRef.current = null;
        if (trailingDirtyRef.current && refreshGenerationRef.current === generation) {
          trailingDirtyRef.current = false;
          void refresh();
        }
      }
    })();
    inFlightRefreshRef.current = run;
    return run;
  }

  /**
   * Event-driven task list refresh: dispatches immediately when idle, and coalesces
   * rapid lifecycle bursts arriving while a read is in flight into a single trailing reconcile.
   */
  function scheduleRefresh(coalesceWindowMs = 0) {
    if (inFlightRefreshRef.current) {
      trailingDirtyRef.current = true;
      return;
    }
    if (coalesceWindowMs <= 0) {
      void refresh();
      return;
    }
    if (coalesceTimerRef.current) return;
    coalesceTimerRef.current = setTimeout(() => {
      coalesceTimerRef.current = undefined;
      void refresh();
    }, coalesceWindowMs);
  }

  async function cancel(taskId: string) {
    const api = getApi();
    if (!api) return;
    setActionId(taskId);
    try {
      await api.cancelTask(taskId);
      await refresh();
    } catch (reason) {
      setError(describeApiError(reason, t("err.cancelTask")));
    } finally {
      setActionId("");
    }
  }

  async function copyLogs(task: TaskSnapshotResponse) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error(t("cd.clipboardUnavailable"));
      await navigator.clipboard.writeText(task.logs.join("\n"));
      setError("");
    } catch {
      setError(t("err.clipboardCopy"));
    }
  }

  function prependTask(task: TaskSnapshotResponse) {
    setTasks((current) => [task, ...current.filter((item) => item.taskId !== task.taskId)]);
  }

  function appendTask(task: TaskSnapshotResponse) {
    setTasks((current) => [...current.filter((item) => item.taskId !== task.taskId), task]);
  }

  return {
    tasks,
    error,
    setError,
    actionId,
    setActionId,
    refresh,
    scheduleRefresh,
    cancel,
    copyLogs,
    prependTask,
    appendTask,
  };
}
