// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RepositoryResponse, TaskSnapshotResponse } from "../../src/api/client";
import { TaskCenter } from "../../src/features/tasks/ui/TaskCenter";
import { setLocale } from "../../src/shared/i18n";

afterEach(() => { cleanup(); setLocale("en"); });

function cancellableApi(methods: Record<string, unknown>, signals: AbortSignal[] = []) {
  let api: Record<string, unknown>;
  api = { ...methods, withSignal: vi.fn((signal: AbortSignal) => { signals.push(signal); return api; }) };
  return api as unknown as import("../../src/api/client").GitCrestApiClient;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

const failedFetch: TaskSnapshotResponse = {
  taskId: "task-auth",
  repoId: "repo_fixture",
  targetPath: null,
  resultRepoId: null,
  operation: "fetch",
  status: "failed",
  phase: "Failed",
  progress: null,
  message: "Git command failed with exit code 128",
  errorCategory: "authentication",
  logs: ["fatal: Authentication failed for 'https://example.test/org/repo.git'"],
  createdAtMs: 1,
  updatedAtMs: Date.now(),
  cancelRequested: false,
};

it("hides old failures by default and searches retained history by date and log text", () => {
  const oldDate = new Date(); oldDate.setDate(oldDate.getDate() - 3); oldDate.setHours(23, 59, 59, 999);
  const old = { ...failedFetch, taskId: "old-failure", updatedAtMs: oldDate.getTime(), logs: ["unique-old-diagnostic"] };
  const active = { ...failedFetch, taskId: "old-running", status: "running" as const, updatedAtMs: oldDate.getTime() };
  const { container } = render(<TaskCenter tasks={[failedFetch, old, active]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  const card = (id: string) => container.querySelector(`[data-task-id="${id}"]`);
  expect(card("old-failure")).toBeNull(); expect(card("old-running")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Date range" }), { target: { value: "all" } });
  expect(card("old-failure")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: "UNIQUE-OLD-DIAGNOSTIC" } });
  expect(card("old-failure")).toBeTruthy(); expect(card("task-auth")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Date range" }), { target: { value: "custom" } });
  const date = `${oldDate.getFullYear()}-${String(oldDate.getMonth() + 1).padStart(2, "0")}-${String(oldDate.getDate()).padStart(2, "0")}`;
  fireEvent.change(screen.getByLabelText("From"), { target: { value: date } });
  fireEvent.change(screen.getByLabelText("Through"), { target: { value: date } });
  expect(card("old-failure")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "not-found" } });
  expect(screen.getByRole("status").textContent).toContain("No tasks match");
});

it("provides a recovery action for an authentication-failed fetch", () => {
  const onConfigureCredentials = vi.fn();
  render(<TaskCenter tasks={[failedFetch]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={onConfigureCredentials} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Configure credentials" }));
  expect(onConfigureCredentials).toHaveBeenCalledWith(failedFetch);
});

it("presents finished fetch, push and failed clone outcomes in Chinese without internal fields", () => {
  setLocale("zh");
  const tasks: TaskSnapshotResponse[] = [
    { ...failedFetch, taskId: "fetch", status: "succeeded", phase: "Complete", progress: 100, errorCategory: null, createdAtMs: 1 },
    { ...failedFetch, taskId: "push", operation: "push", status: "succeeded", phase: "Complete", progress: 100, errorCategory: null, createdAtMs: 2 },
    { ...failedFetch, taskId: "clone", repoId: null, operation: "clone", targetPath: "C:/work/new-project", createdAtMs: 3 },
  ];
  const { container } = render(<TaskCenter tasks={tasks} repositories={[{ repoId: failedFetch.repoId, path: "C:/work/project" } as RepositoryResponse]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect([...container.querySelectorAll(".taskRepositoryGroup > h3")].map((heading) => heading.textContent)).toEqual(["new-project", "project"]);
  expect([...container.querySelectorAll(".taskOutcome")].map((outcome) => outcome.textContent)).toEqual(["克隆失败。请查看下方日志和恢复操作。", "推送已完成。", "已获取远程引用。"]);
  expect(container.querySelector("progress")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  expect(container.textContent).not.toContain(failedFetch.repoId);
  expect(screen.getByText("需要身份验证")).toBeDefined();
});

it("announces running status and keeps finished tasks out of live regions", () => {
  const { container, rerender } = render(<TaskCenter tasks={[failedFetch]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  const taskList = container.querySelector(".taskList");
  expect(taskList?.hasAttribute("aria-live")).toBe(false);
  expect(screen.queryByRole("status")).toBeNull();

  rerender(<TaskCenter tasks={[{ ...failedFetch, status: "succeeded", phase: "Completed", message: "Fetch completed" }]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Remote references fetched.")).toBeDefined();
  rerender(<TaskCenter tasks={[{ ...failedFetch, status: "running" }]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect(screen.getByRole("status").textContent).toBe("Running");
});

it("moves focus into the task center and closes it with Escape", async () => {
  const onClose = vi.fn();
  render(<TaskCenter tasks={[]} error="" actionId="" onClose={onClose} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  const dialog = screen.getByRole("dialog", { name: "Tasks" });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Refresh" })));

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("does not show credential recovery for unrelated task failures", () => {
  const unrelated = { ...failedFetch, operation: "commit", errorCategory: "commandFailed" as const, logs: ["hook rejected commit"] };
  render(<TaskCenter tasks={[unrelated]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Configure credentials" })).toBeNull();
});

it("offers a reviewed retry for a rejected push", () => {
  const onReviewPush = vi.fn();
  const rejected = { ...failedFetch, operation: "pushForceWithLease", errorCategory: "pushRejected" as const, logs: ["! [rejected] main -> main (stale info)"] };
  render(<TaskCenter tasks={[rejected]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={onReviewPush} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Review and retry push" }));
  expect(onReviewPush).toHaveBeenCalledWith(rejected);
});

it("keeps a failed commit-and-push retry scoped to push", () => {
  const onReviewPush = vi.fn();
  const failedPush = { ...failedFetch, taskId: "task-push", operation: "push", errorCategory: "network" as const, message: "Network unavailable" };
  render(<TaskCenter tasks={[failedPush]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={onReviewPush} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect(screen.getByText(/The commit is still saved locally/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review and retry push" }));
  expect(onReviewPush).toHaveBeenCalledWith(failedPush);
});

it("lists workflow conflicts and offers safe recovery actions", async () => {
  const waiting = { ...failedFetch, taskId: "task-merge", operation: "merge", status: "waitingForInput" as const, message: "Resolve conflicts" };
  const preflight = {
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "merge" as const, headOid: "a".repeat(40),
    dirtyPaths: ["src/conflict.ts"], omittedDirtyPathCount: 0, conflictedPaths: ["src/conflict.ts"], omittedConflictedPathCount: 0,
    canContinue: false, canSkip: false, canAbort: true,
  };
  const resolvedPreflight = { ...preflight, conflictedPaths: [], canContinue: true };
  const api = cancellableApi({ preflightRepositoryWorkflowRecovery: vi.fn().mockResolvedValueOnce(preflight).mockResolvedValue(resolvedPreflight) });
  const onRecoverWorkflow = vi.fn();
  const onOpenConflictWindow = vi.fn();
  render(<TaskCenter api={api} tasks={[waiting]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={onRecoverWorkflow} onOpenConflictWindow={onOpenConflictWindow} />);
  expect(await screen.findByText("src/conflict.ts")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open conflict resolver" }));
  expect(onOpenConflictWindow).toHaveBeenCalledWith(waiting);
  fireEvent.focus(window);
  expect(await screen.findByText("No unresolved conflicts remain.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Abort…" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm abort" }));
  await waitFor(() => expect(onRecoverWorkflow).toHaveBeenCalledWith(waiting, resolvedPreflight, "abort"));
  expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
});

it("offers rebase recovery and skip while a rebase waits for input", async () => {
  const waiting = { ...failedFetch, taskId: "task-rebase", operation: "rebase", status: "waitingForInput" as const, message: "Resolve rebase conflicts" };
  const preview = {
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "rebase" as const, headOid: "a".repeat(40),
    dirtyPaths: ["notes.txt"], omittedDirtyPathCount: 0, conflictedPaths: ["notes.txt"], omittedConflictedPathCount: 0,
    canContinue: false, canSkip: true, canAbort: true,
  };
  const api = cancellableApi({ preflightRepositoryWorkflowRecovery: vi.fn().mockResolvedValue(preview) });
  const onRecoverWorkflow = vi.fn();
  render(<TaskCenter api={api} tasks={[waiting]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={onRecoverWorkflow} onOpenConflictWindow={vi.fn()} />);
  expect(await screen.findByText("notes.txt")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(onRecoverWorkflow).toHaveBeenCalledWith(waiting, preview, "skip");
});

it("offers conflict recovery for a pull-merge task", async () => {
  const waiting = { ...failedFetch, taskId: "task-pull-merge", operation: "pullMerge", status: "waitingForInput" as const, message: "Resolve pull conflicts" };
  const preview = {
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "merge" as const, headOid: "b".repeat(40),
    dirtyPaths: ["src/conflict.ts"], omittedDirtyPathCount: 0, conflictedPaths: ["src/conflict.ts"], omittedConflictedPathCount: 0,
    canContinue: false, canSkip: false, canAbort: true,
  };
  const api = cancellableApi({ preflightRepositoryWorkflowRecovery: vi.fn().mockResolvedValue(preview) });
  const onOpenConflictWindow = vi.fn();
  render(<TaskCenter api={api} tasks={[waiting]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={onOpenConflictWindow} />);
  expect(await screen.findByText("src/conflict.ts")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open conflict resolver" }));
  expect(onOpenConflictWindow).toHaveBeenCalledWith(waiting);
});

it("aborts replaced workflow recovery previews and cancels on unmount", async () => {
  const waiting = { ...failedFetch, taskId: "task-merge", operation: "merge", status: "waitingForInput" as const, message: "Resolve conflicts" };
  const first = deferred<Awaited<ReturnType<import("../../src/api/client").GitCrestApiClient["preflightRepositoryWorkflowRecovery"]>>>();
  const second = deferred<Awaited<ReturnType<import("../../src/api/client").GitCrestApiClient["preflightRepositoryWorkflowRecovery"]>>>();
  const signals: AbortSignal[] = [];
  const preflight = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const api = cancellableApi({ preflightRepositoryWorkflowRecovery: preflight }, signals);
  const { unmount } = render(<TaskCenter api={api} tasks={[waiting]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  await waitFor(() => expect(preflight).toHaveBeenCalledTimes(1));

  fireEvent.focus(window);
  await waitFor(() => expect(preflight).toHaveBeenCalledTimes(2));
  expect(signals[0]?.aborted).toBe(true);
  await act(async () => first.resolve({
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "merge", headOid: "a".repeat(40),
    dirtyPaths: [], omittedDirtyPathCount: 0, conflictedPaths: ["stale.ts"], omittedConflictedPathCount: 0,
    canContinue: false, canSkip: false, canAbort: true,
  }));
  expect(screen.queryByText("stale.ts")).toBeNull();

  unmount();
  expect(signals[1]?.aborted).toBe(true);
  await act(async () => second.resolve({
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "merge", headOid: "a".repeat(40),
    dirtyPaths: [], omittedDirtyPathCount: 0, conflictedPaths: ["late.ts"], omittedConflictedPathCount: 0,
    canContinue: false, canSkip: false, canAbort: true,
  }));
});

it("explains a commit that could not be signed, with Git's own lines, and links to the signing settings", () => {
  const onOpenSigningSettings = vi.fn();
  const failedCommit: TaskSnapshotResponse = {
    ...failedFetch,
    taskId: "task-sign",
    operation: "commit",
    errorCategory: null,
    logs: ["git commit --file=-", "error: gpg failed to sign the data", "fatal: failed to write commit object"],
  };
  const { container } = render(<TaskCenter tasks={[failedCommit]} error="" actionId="" onClose={vi.fn()} onRefresh={vi.fn()} onCancel={vi.fn()} onCopy={vi.fn()} onRetryClone={vi.fn()} onConfigureCredentials={vi.fn()} onOpenSigningSettings={onOpenSigningSettings} onReviewPush={vi.fn()} onRecoverWorkflow={vi.fn()} onOpenConflictWindow={vi.fn()} />);
  expect(screen.getByText(/could not be signed/)).toBeTruthy();
  expect(container.querySelector(".taskLogs pre")?.textContent).toContain("error: gpg failed to sign the data\nfatal: failed to write commit object");
  expect(container.querySelector(".taskLogs")?.hasAttribute("open")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Open signing settings" }));
  expect(onOpenSigningSettings).toHaveBeenCalled();
});

it("offers a one-click retry for an authentication-failed fetch but never for a push", () => {
  const onRetryFetch = vi.fn();
  const common = { error: "", actionId: "", onClose: vi.fn(), onRefresh: vi.fn(), onCancel: vi.fn(), onCopy: vi.fn(), onRetryClone: vi.fn(), onConfigureCredentials: vi.fn(), onReviewPush: vi.fn(), onRecoverWorkflow: vi.fn(), onOpenConflictWindow: vi.fn(), onRetryFetch } as const;
  const { rerender } = render(<TaskCenter tasks={[failedFetch]} {...common} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry fetch" }));
  expect(onRetryFetch).toHaveBeenCalledWith(failedFetch);
  rerender(<TaskCenter tasks={[{ ...failedFetch, taskId: "failed-push", operation: "push" }]} {...common} />);
  expect(screen.queryByRole("button", { name: "Retry fetch" })).toBeNull();
  // Credential recovery is only offered for fetches, so a failed push shows neither action here.
  expect(screen.queryByRole("button", { name: "Configure credentials" })).toBeNull();
});

it("rereads a recovery preview when the dialog reports an error, so Continue matches what the app found", async () => {
  const waiting = { ...failedFetch, taskId: "task-merge-2", operation: "merge", status: "waitingForInput" as const, message: "Resolve conflicts" };
  const allowed = {
    repoId: "repo_fixture", taskId: waiting.taskId, operation: "merge" as const, headOid: "a".repeat(40),
    dirtyPaths: [], omittedDirtyPathCount: 0, conflictedPaths: [], omittedConflictedPathCount: 0,
    canContinue: true, canSkip: false, canAbort: true,
  };
  const refused = { ...allowed, canContinue: false };
  const preflight = vi.fn().mockResolvedValueOnce(allowed).mockResolvedValue(refused);
  const api = cancellableApi({ preflightRepositoryWorkflowRecovery: preflight });
  const common = { api, tasks: [waiting], actionId: "", onClose: vi.fn(), onRefresh: vi.fn(), onCancel: vi.fn(), onCopy: vi.fn(), onRetryClone: vi.fn(), onConfigureCredentials: vi.fn(), onReviewPush: vi.fn(), onRecoverWorkflow: vi.fn(), onOpenConflictWindow: vi.fn() };
  const { rerender } = render(<TaskCenter {...common} error="" />);
  await screen.findByText("No unresolved conflicts remain.");
  expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(false);
  expect(preflight).toHaveBeenCalledTimes(1);
  // The click-time recheck refused; the dialog now shows an error and must reread the preview.
  rerender(<TaskCenter {...common} error="The recovery state is stale." />);
  await waitFor(() => expect(preflight).toHaveBeenCalledTimes(2));
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true));
});

it("classifies log lines in the structured console, preserves raw pre text, and confirms copy", () => {
  const onCopy = vi.fn();
  const detailedFailure: TaskSnapshotResponse = {
    ...failedFetch,
    taskId: "task-console",
    commandExitCode: 128,
    diagnosticsTruncated: true,
    message: "Git command failed with exit code 128",
    logs: [
      "git push origin main",
      "remote: Counting objects: 100% (3/3), done.",
      "hint: Updates were rejected because the remote contains work that you do not have locally.",
      "! [rejected] main -> main (fetch first)",
      "error: failed to push some refs to 'https://example.test/org/repo.git'",
    ],
  };
  const { container } = render(
    <TaskCenter
      tasks={[detailedFailure]}
      error=""
      actionId=""
      onClose={vi.fn()}
      onRefresh={vi.fn()}
      onCancel={vi.fn()}
      onCopy={onCopy}
      onRetryClone={vi.fn()}
      onConfigureCredentials={vi.fn()}
      onReviewPush={vi.fn()}
      onRecoverWorkflow={vi.fn()}
      onOpenConflictWindow={vi.fn()}
    />,
  );
  expect(container.querySelector(".taskExitCode")?.textContent).toBe("exit 128");
  expect(screen.getByText("Truncated")).toBeTruthy();
  const lines = [...container.querySelectorAll(".taskLogLine")];
  expect(lines.map((line) => line.className)).toEqual([
    "taskLogLine is-error",
    "taskLogLine is-command",
    "taskLogLine is-remote",
    "taskLogLine is-warning",
    "taskLogLine is-error",
    "taskLogLine is-error",
  ]);
  expect(container.querySelector(".taskLogs pre")?.textContent).toBe([detailedFailure.message, ...detailedFailure.logs].join("\n"));
  fireEvent.click(screen.getByRole("button", { name: "Copy log" }));
  expect(onCopy).toHaveBeenCalledWith(detailedFailure);
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
});
