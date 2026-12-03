// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCrestApiClient, TaskSnapshotResponse } from "../../src/api/client";
import { useTaskCenter } from "../../src/features/tasks/model/use-task-center";

afterEach(cleanup);

function makeTask(taskId: string, status: TaskSnapshotResponse["status"]): TaskSnapshotResponse {
  return {
    taskId,
    repoId: "repo-1",
    targetPath: null,
    resultRepoId: null,
    operation: "commit",
    status,
    phase: status,
    progress: status === "succeeded" ? 100 : 10,
    message: null,
    errorCategory: null,
    logs: [],
    createdAtMs: 1,
    updatedAtMs: 2,
    cancelRequested: false,
    diagnosticsTruncated: false,
  };
}

describe("useTaskCenter coalesced refresh (PERF-202)", () => {
  it("coalesces burst refresh calls into one in-flight read plus one trailing reconcile", async () => {
    let resolveFirst!: (tasks: TaskSnapshotResponse[]) => void;
    let resolveSecond!: (tasks: TaskSnapshotResponse[]) => void;
    const listTasks = vi.fn()
      .mockImplementationOnce(() => new Promise<TaskSnapshotResponse[]>((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<TaskSnapshotResponse[]>((resolve) => { resolveSecond = resolve; }));

    const api = {
      withSignal: () => ({ listTasks }),
    } as unknown as GitCrestApiClient;

    const { result } = renderHook(() => useTaskCenter(() => api));

    act(() => {
      result.current.scheduleRefresh();
      // Four rapid lifecycle bursts arrive while first request is still in flight.
      result.current.scheduleRefresh();
      result.current.scheduleRefresh();
      result.current.scheduleRefresh();
      result.current.scheduleRefresh();
    });

    expect(listTasks).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst([makeTask("t-1", "running")]);
      await Promise.resolve();
    });
    expect(result.current.tasks[0]?.status).toBe("running");
    expect(listTasks).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSecond([makeTask("t-1", "succeeded")]);
      await Promise.resolve();
    });
    expect(result.current.tasks[0]?.status).toBe("succeeded");
    expect(listTasks).toHaveBeenCalledTimes(2);
  });
});
