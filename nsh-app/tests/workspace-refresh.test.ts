import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskDto } from "../src/api/native";
import { getOrCreateRepoScope, disposeRepoScope } from "../src/stores/repoWorkspaceStore";
import { upsertTask, waitForTaskCompletion } from "../src/stores/taskCenterStore";
import { clearNotices, dismissNotice, notices, pushNotice, updateNotice } from "../src/stores/dialogStore";

type Event = { repoId: string; eventType: string; seq: number; changedPaths?: string[] };
const { listeners, api } = vi.hoisted(() => {
  const listeners: ((event: Event) => void)[] = [];
  return {
    listeners,
    api: {
      onGlobalEvent: (listener: (event: Event) => void) => listeners.push(listener),
      statusSummary: () => ({ rowsRevision: 0, totalFiles: 0 }),
      readVisibleStatusRows: () => [],
      statusDiffScope: () => "workingTree",
      openScopedFileDiff: vi.fn(async () => ({ sessionId: "file", rows: 4, addedCount: 1, removedCount: 1 })),
      switchBranch: vi.fn<() => Promise<TaskDto>>(),
      refreshStatus: vi.fn(async () => ({ rowsRevision: 1, totalFiles: 1 })),
      listBranches: vi.fn(async () => [{ name: "main", isCurrent: true, ahead: 1 }]),
      listTasks: vi.fn<() => Promise<TaskDto[]>>(async () => []),
      listWorktrees: async () => [],
      listTags: async () => [],
      loadHistoryFiltered: vi.fn(async () => ({ graphId: "history:repo", totalLoaded: 1 })),
    },
  };
});

vi.mock("nsh", () => ({
  host: { params: { role: "main" } },
  computed: (fn: () => unknown) => fn,
  signal: (value: unknown) => Object.assign(() => value, { set: (next: unknown) => { value = next; } }),
}));
vi.mock("../src/api/native", () => ({ GitCrest: api, isComparableImagePath: () => false }));
vi.mock("../src/stores/catalogStore", () => ({ refreshCatalog: vi.fn() }));
vi.mock("../src/stores/settingsStore", () => ({
  notificationsEnabled: () => true,
  fullFileDiffMode: () => false,
  branchChangePolicy: () => "carry",
}));
vi.mock("../src/domain/i18n", () => ({ formatCoreError: String, uiText: (zh: string) => zh }));
vi.mock("../src/features/tasks/taskPresentation", () => ({ taskOperationLabel: String }));

function emit(eventType: string, seq: number, changedPaths?: string[]) {
  for (const listener of listeners) listener({ repoId: "repo", eventType, seq, changedPaths });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  clearNotices();
  disposeRepoScope("repo");
  vi.useRealTimers();
});

it("refreshes a known merge immediately even during initial task hydration", async () => {
  const scope = getOrCreateRepoScope("repo");
  const task = { repoId: "repo", taskId: "merge-1", operation: "merge", status: "running" } as TaskDto;
  upsertTask(task);
  emit("task.progress", 1);
  const done = waitForTaskCompletion(task.taskId);
  api.listTasks.mockResolvedValueOnce([{ ...task, status: "succeeded" }]);
  emit("task.completed", 2);
  expect(api.listTasks).toHaveBeenCalledTimes(1);
  await done;
  await vi.advanceTimersByTimeAsync(0);
  expect(api.refreshStatus).toHaveBeenCalledWith("repo", true);
  expect(scope.branches()[0].ahead).toBe(1);
  await vi.advanceTimersByTimeAsync(400);
  expect(api.listTasks).toHaveBeenCalledTimes(1);
});

it("coalesces a checkout burst and ignores a late branch snapshot", async () => {
  const scope = getOrCreateRepoScope("repo");
  scope.mode.set("history");
  let release!: () => void;
  api.listBranches.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve([{ name: "old", isCurrent: true, ahead: 0 }]);
  }));
  const initial = scope.refreshBranches();
  emit("status.changed", 3);
  emit("repository.updated", 4);
  emit("log.refsChanged", 5);
  await vi.advanceTimersByTimeAsync(16);
  expect(api.refreshStatus).toHaveBeenCalledTimes(1);
  expect(api.loadHistoryFiltered).toHaveBeenCalledTimes(1);
  expect(api.listBranches).toHaveBeenCalledTimes(1);
  release();
  await initial;
  expect(api.listBranches).toHaveBeenCalledTimes(2);
  expect(scope.branches()[0].name).toBe("main");
  emit("events.resync", 6);
  await vi.advanceTimersByTimeAsync(16);
  expect(api.refreshStatus).toHaveBeenLastCalledWith("repo", true);
  expect(scope.graphRevision()).toBe(2);
});

it("drops a queued refresh when its repository tab has closed", async () => {
  getOrCreateRepoScope("repo");
  emit("status.changed", 7);
  disposeRepoScope("repo");
  await vi.advanceTimersByTimeAsync(16);
  expect(api.refreshStatus).not.toHaveBeenCalled();
});

it("keeps the active patch and selected lines intact on a different file's save", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("src/app.ts");
  scope.selectedDiffLineCount.set(2);
  emit("status.changed", 8, ["other.ts"]);
  expect(api.refreshStatus).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.openScopedFileDiff).toHaveBeenCalledTimes(1);
  expect(scope.selectedDiffLineCount()).toBe(2);
  emit("status.changed", 9, ["src/app.ts"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.openScopedFileDiff).toHaveBeenCalledTimes(2);
  expect(scope.diffRevision()).toBe(2);
});

it("acknowledges checkout before submission resolves and replaces just that notice", async () => {
  const scope = getOrCreateRepoScope("repo");
  const task = { repoId: "repo", taskId: "checkout-1", operation: "branchSwitch", status: "running" } as TaskDto;
  api.switchBranch.mockResolvedValueOnce(task);
  const switching = scope.switchBranch("main");
  const pending = notices()[0];
  expect(pending.title).toContain("正在切换");
  await vi.advanceTimersByTimeAsync(0);
  api.listTasks.mockResolvedValueOnce([{ ...task, status: "succeeded" }]);
  emit("task.completed", 10);
  await switching;
  expect(notices()).toEqual([expect.objectContaining({ id: pending.id, tone: "success" })]);
  await vi.advanceTimersByTimeAsync(2500);
  expect(notices()).toHaveLength(0);
});

it("extends duplicate feedback without remounting and preserves a dismissed task's error", async () => {
  const id = pushNotice("info", "Saved");
  const initial = notices();
  await vi.advanceTimersByTimeAsync(2200);
  expect(pushNotice("info", "Saved")).toBe(id);
  expect(notices()).toBe(initial);
  await vi.advanceTimersByTimeAsync(300);
  expect(notices()).toHaveLength(1);
  dismissNotice(id);
  updateNotice(id, "success", "Done");
  expect(notices()).toHaveLength(0);
  updateNotice(id, "error", "Failed");
  expect(notices()[0].tone).toBe("error");
});
