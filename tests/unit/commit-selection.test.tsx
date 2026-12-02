// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCrestApiClient, StatusSnapshotResponse, TaskSnapshotResponse } from "../../src/api/client";
import {
  EMPTY_SELECTION_STATE,
  getSensitiveCommitPaths,
  resolveCommitFileIntents,
  useCommitDraft,
  useCommitSubmission,
} from "../../src/features/commits";
import { getRepositoryEventRefreshPlan } from "../../src/features/repositories";

afterEach(cleanup);

const snapshot: StatusSnapshotResponse = {
  repoId: "repo-a",
  refreshedAtMs: 1,
  files: [
    { path: "a.txt", indexStatus: ".", worktreeStatus: "M", kind: "modified", categories: ["unstaged"], modeChanged: false },
    { path: "b.txt", indexStatus: "M", worktreeStatus: ".", kind: "modified", categories: ["staged"], modeChanged: false },
    { path: "c.txt", indexStatus: "M", worktreeStatus: ".", kind: "modified", categories: ["staged"], modeChanged: false },
    { path: "p.txt", indexStatus: "M", worktreeStatus: "M", kind: "modified", categories: ["staged", "unstaged"], modeChanged: false },
    { path: ".env.local", indexStatus: "?", worktreeStatus: "?", kind: "untracked", categories: ["untracked"], modeChanged: false },
    { path: "conflict.txt", indexStatus: "U", worktreeStatus: "U", kind: "conflicted", categories: ["conflicted"], modeChanged: false },
    { path: "ignored.log", indexStatus: "!", worktreeStatus: "!", kind: "ignored", categories: ["ignored"], modeChanged: false },
  ],
};

describe("local commit selection model", () => {
  it("defaults staged/partial files to selected (index) and unstaged/untracked to unselected", () => {
    const intents = resolveCommitFileIntents(snapshot, EMPTY_SELECTION_STATE);
    expect(intents).toEqual([
      { path: "b.txt", source: "index", kind: "whole" },
      { path: "c.txt", source: "index", kind: "whole" },
      { path: "p.txt", source: "index", kind: "whole" },
    ]);
  });

  it("supports selecting unstaged/untracked, deselecting staged, and switching partial mode to workingTree", () => {
    const { result } = renderHook(() => useCommitDraft("repo-a"));

    act(() => {
      result.current.toggleCommitFile("a.txt", false);
      result.current.toggleCommitFile("c.txt", true);
      result.current.toggleCommitFile(".env.local", false);
      result.current.setPartialCommitMode("p.txt", "workingTree");
    });

    const intents = resolveCommitFileIntents(snapshot, result.current.fileSelection);
    expect(intents).toEqual([
      { path: "a.txt", source: "workingTree", kind: "whole" },
      { path: "b.txt", source: "index", kind: "whole" },
      { path: "p.txt", source: "workingTree", kind: "whole" },
      { path: ".env.local", source: "workingTree", kind: "whole" },
    ]);
    expect(getSensitiveCommitPaths(intents.map((i) => i.path))).toEqual([".env.local"]);
  });

  it("isolates file selections per repository and clears only committed paths", () => {
    const { result, rerender } = renderHook(({ repoId }) => useCommitDraft(repoId), {
      initialProps: { repoId: "repo-a" },
    });

    act(() => {
      result.current.setSummary("feat: commit a");
      result.current.toggleCommitFile("a.txt", false);
      result.current.toggleCommitFile(".env.local", false);
    });

    rerender({ repoId: "repo-b" });
    expect(result.current.fileSelection.overrides.size).toBe(0);
    act(() => {
      result.current.toggleCommitFile("other.txt", false);
    });

    // Clear only a.txt on repo-a (simulating commit of a.txt while .env.local was checked during commit)
    act(() => {
      result.current.clearCommitted("repo-a", "feat: commit a", "[]", ["a.txt"]);
    });

    // repo-b untouched
    expect(result.current.fileSelection.overrides.get("other.txt")).toBe(true);

    rerender({ repoId: "repo-a" });
    expect(result.current.summary).toBe("");
    expect(result.current.fileSelection.overrides.has("a.txt")).toBe(false);
    expect(result.current.fileSelection.overrides.get(".env.local")).toBe(true);
  });

  it("prunes disappeared files automatically without expanding selection", () => {
    const { result } = renderHook(() => useCommitDraft("repo-a"));
    act(() => {
      result.current.toggleCommitFile("a.txt", false);
    });
    const shrunk: StatusSnapshotResponse = {
      ...snapshot,
      files: snapshot.files.filter((f) => f.path !== "a.txt"),
    };
    const intents = resolveCommitFileIntents(shrunk, result.current.fileSelection);
    expect(intents.some((item) => item.path === "a.txt")).toBe(false);
  });

  it("plans incremental status refresh for repository.commit.completed events and falls back when resync is needed", () => {
    const incremental = getRepositoryEventRefreshPlan(
      {
        eventId: "1",
        protocolVersion: 1,
        repoId: "repo-a",
        type: "repository.commit.completed",
        occurredAtMs: 10,
        payload: {
          taskId: "t-1",
          repoId: "repo-a",
          requestId: "req-1",
          commitOid: "a".repeat(40),
          affectedPaths: ["a.txt", "b.txt"],
          needsFullResync: false,
        },
      },
      false,
      "repo-a",
      (id) => id === "repo-a",
    );
    expect(incremental).toEqual({
      refreshRepositories: false,
      reportRepositoryRefreshError: false,
      repoId: "repo-a",
      status: { full: false, paths: ["a.txt", "b.txt"] },
      refreshBranches: false,
      refreshRemotes: false,
      refreshHistory: true,
    });

    const full = getRepositoryEventRefreshPlan(
      {
        eventId: "2",
        protocolVersion: 1,
        repoId: "repo-a",
        type: "repository.commit.completed",
        occurredAtMs: 20,
        payload: {
          taskId: "t-2",
          repoId: "repo-a",
          requestId: "req-2",
          commitOid: "b".repeat(40),
          affectedPaths: [],
          needsFullResync: true,
        },
      },
      false,
      "repo-a",
      (id) => id === "repo-a",
    );
    expect(full?.status).toEqual({ full: true, paths: [] });
  });

  it("freezes selection commit intent and requestId at submit time and returns it via peek/takeTaskContext", async () => {
    const fakeTask: TaskSnapshotResponse = {
      taskId: "task-commit-1",
      repoId: "repo-a",
      targetPath: null,
      resultRepoId: null,
      operation: "commit",
      status: "queued",
      phase: "Queued",
      progress: null,
      message: null,
      errorCategory: null,
      logs: [],
      createdAtMs: 1,
      updatedAtMs: 1,
      cancelRequested: false,
      diagnosticsTruncated: false,
    };
    const commitRepository = vi.fn().mockResolvedValue(fakeTask);
    const api = { commitRepository } as unknown as GitCrestApiClient;
    const appendTask = vi.fn();

    const { result } = renderHook(() => useCommitSubmission({
      getApi: () => api,
      repoId: "repo-a",
      expectedHead: "c".repeat(40),
      message: "feat: direct commit",
      selections: [],
      fileIntents: [{ path: "a.txt", source: "workingTree", kind: "whole" }],
      amend: false,
      signOff: false,
      sign: false,
      setSelections: vi.fn(),
      appendTask,
      setTaskError: vi.fn(),
      openPushTargetPicker: vi.fn(),
      refreshRepositoryStatus: vi.fn(),
      retryDiff: vi.fn(),
    }));

    await act(async () => {
      await result.current.submit("commit", true);
    });

    expect(commitRepository).toHaveBeenCalledOnce();
    const [calledRepoId, calledMessage, calledOptions] = commitRepository.mock.calls[0];
    expect(calledRepoId).toBe("repo-a");
    expect(calledMessage).toBe("feat: direct commit");
    expect(calledOptions.intent.mode).toBe("selection");
    expect(calledOptions.intent.expectedHead).toBe("c".repeat(40));
    expect(calledOptions.intent.files).toEqual([{ path: "a.txt", source: "workingTree", kind: "whole" }]);
    expect(typeof calledOptions.intent.requestId).toBe("string");
    expect(calledOptions.intent.requestId.length).toBeGreaterThan(0);

    expect(result.current.peekTaskContext("task-commit-1")?.committedPaths).toEqual(["a.txt"]);
    expect(result.current.takeTaskContext("task-commit-1")?.committedPaths).toEqual(["a.txt"]);
    expect(result.current.peekTaskContext("task-commit-1")).toBeUndefined();
  });
});
