import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskDto, VirtualStatusRow } from "../src/api/native";
import { getOrCreateRepoScope, disposeRepoScope, rowDiffScope } from "../src/stores/repoWorkspaceStore";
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
      openCommitFileDiff: vi.fn(async () => ({ sessionId: "history-file" })),
      readImageDiff: vi.fn(async () => ({ path: "logo.png" })),
      readFileBlame: vi.fn(async () => [{ shortOid: "123abcd" }]),
      stageSelectedDiffLines: vi.fn<() => Promise<TaskDto>>(),
      stageDiffHunk: vi.fn<() => Promise<TaskDto>>(),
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
vi.mock("../src/api/native", () => ({ GitCrest: api, isComparableImagePath: (path: string) => path.endsWith(".png") }));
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

it("opens the scope represented by the status group, including partially staged files", () => {
  const partial = { staged: true, unstaged: true, group: "staged" } as VirtualStatusRow;
  expect(rowDiffScope(partial)).toBe("index");
  for (const group of ["unstaged", "untracked", "conflicted"]) {
    expect(rowDiffScope({ ...partial, group })).toBe("workingTree");
  }
});

it("removes old patch actions immediately and lets only the newest response win", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("first.ts");
  scope.selectedDiffLineCount.set(2);
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof api.openScopedFileDiff>>>();
  api.openScopedFileDiff.mockReturnValueOnce(slow.promise);
  const pending = scope.openFileDiff("second.ts");
  expect(scope.selectedFilePath()).toBe("second.ts");
  expect(scope.diffSessionId()).toBe("");
  expect(scope.diffStats().rows).toBe(0);
  expect(scope.selectedDiffLineCount()).toBe(0);
  await scope.stageHunk(0);
  expect(api.stageDiffHunk).not.toHaveBeenCalled();
  await scope.openFileDiff("third.ts", "index");
  slow.resolve({ sessionId: "old", rows: 10, addedCount: 5, removedCount: 5 });
  await pending;
  expect(scope.diffSessionId()).toBe("file");
  expect(scope.diffScope()).toBe("index");
  expect(scope.diffStats().rows).toBe(4);
});

it("preserves the mounted patch during a refresh and allows retry after a failed scope switch", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("partial.ts", "index");
  const refreshing = scope.openFileDiff("partial.ts", "index", true);
  expect(scope.diffSessionId()).toBe("file");
  await refreshing;
  api.openScopedFileDiff.mockRejectedValueOnce("index changed");
  const switching = scope.openFileDiff("partial.ts", "workingTree");
  expect(scope.diffSessionId()).toBe("");
  await switching;
  expect(scope.diffError()).toBe("index changed");
  await scope.openFileDiff("partial.ts", "workingTree");
  expect(scope.diffError()).toBe("");
  expect(scope.diffSessionId()).toBe("file");
});

it("drops a stale blame and image response after another file is opened", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("first.ts");
  const blame = scope.toggleBlame();
  const image = scope.openFileDiff("logo.png");
  await blame;
  expect(scope.blameLines()).toEqual([]);
  await image;
  expect(scope.imageDiff()).toBeTruthy();
  const next = scope.openFileDiff("second.ts");
  expect(scope.imageDiff()).toBeNull();
  await next;
  const lateImage = scope.openFileDiff("logo.png");
  await scope.openFileDiff("last.ts");
  await lateImage;
  expect(scope.imageDiff()).toBeNull();
  expect(scope.diffSessionId()).toBe("file");
});

it("keeps commit previews isolated when an image fails and a newer request replaces it", async () => {
  const scope = getOrCreateRepoScope("repo");
  scope.selectedCommitOid.set("abc");
  await scope.openCommitFileDiff("abc", "source.ts");
  api.readImageDiff.mockRejectedValueOnce("missing image");
  const switching = scope.openCommitFileDiff("abc", "logo.png");
  expect(scope.commitDiffSessionId()).toBe("");
  await switching;
  expect(scope.commitDiffError()).toBe("missing image");
  await scope.openCommitFileDiff("abc", "logo.png", true);
  expect(scope.commitDiffError()).toBe("");
  expect(scope.commitImageDiff()).toBeTruthy();
  const slow = Promise.withResolvers<{ sessionId: string }>();
  api.openCommitFileDiff.mockReturnValueOnce(slow.promise);
  const stale = scope.openCommitFileDiff("abc", "source.ts");
  expect(scope.commitImageDiff()).toBeNull();
  await scope.openCommitFileDiff("abc", "other.ts");
  slow.reject("late error");
  await stale;
  expect(scope.commitDiffSessionId()).toBe("history-file");
  expect(scope.commitDiffError()).toBe("");
});

it("accepts only one staging action and does not clear another file's new selection", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("first.ts");
  scope.selectedDiffLineCount.set(1);
  const staged = Promise.withResolvers<TaskDto>();
  api.stageSelectedDiffLines.mockReturnValueOnce(staged.promise);
  const pending = scope.stageSelectedLines();
  expect(scope.diffStaging()).toBe("stage");
  await scope.stageHunk(0);
  await scope.stageSelectedLines();
  expect(api.stageSelectedDiffLines).toHaveBeenCalledTimes(1);
  expect(api.stageDiffHunk).not.toHaveBeenCalled();
  api.openScopedFileDiff.mockResolvedValueOnce({ sessionId: "second", rows: 2, addedCount: 1, removedCount: 0 });
  await scope.openFileDiff("second.ts");
  scope.selectedDiffLineCount.set(2);
  staged.resolve({ repoId: "repo", taskId: "stage-once", status: "succeeded", operation: "stageLines" } as TaskDto);
  await pending;
  expect(scope.diffStaging()).toBe("");
  expect(scope.selectedDiffLineCount()).toBe(2);
  expect(api.refreshStatus).toHaveBeenCalledTimes(1);
});

it("unlocks staging after an early failure and preserves lines for retry", async () => {
  const scope = getOrCreateRepoScope("repo");
  await scope.openFileDiff("partial.ts", "index");
  scope.selectedDiffLineCount.set(1);
  api.stageDiffHunk.mockRejectedValueOnce("index locked");
  await scope.stageHunk(0, true);
  expect(api.stageDiffHunk).toHaveBeenCalledWith("repo", "file", "index", 0, true);
  expect(scope.diffStaging()).toBe("");
  expect(scope.selectedDiffLineCount()).toBe(1);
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
