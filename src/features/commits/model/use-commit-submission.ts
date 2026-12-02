import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { t } from "../../../shared/i18n";
import { useRef, useState } from "react";
import {
  GitCrestApiError,
  type CommitFileIntent,
  type CommitRequest,
  type GitCrestApiClient,
  type TaskSnapshotResponse,
} from "../../../api/client";
import type { CommitAction } from "./commit-action";
import type { PushTarget } from "../../remotes";
import { markCommitSubmitStart } from "./commit-perf";

type CommitSelections = NonNullable<CommitRequest["selections"]>;
type CommitIntent = { action: CommitAction; target?: PushTarget; forceWithLease: boolean };

export interface CommitTaskContext {
  repoId: string;
  requestId: string;
  selections: string;
  committedPaths: string[];
  message: string;
  intent: CommitIntent;
}

interface CommitSubmissionOptions {
  getApi: () => GitCrestApiClient | undefined;
  repoId?: string;
  expectedHead?: string | null;
  message: string;
  selections: CommitSelections;
  fileIntents: CommitFileIntent[];
  amend: boolean;
  signOff: boolean;
  sign: boolean;
  setSelections: (selections: CommitSelections) => void;
  appendTask: (task: TaskSnapshotResponse) => void;
  setTaskError: (message: DisplayError) => void;
  openPushTargetPicker: () => void;
  refreshRepositoryStatus: (repoId: string) => void;
  retryDiff: () => void;
}

function createCommitRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `commit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useCommitSubmission({
  getApi,
  repoId,
  expectedHead,
  message,
  selections,
  fileIntents,
  amend,
  signOff,
  sign,
  setSelections,
  appendTask,
  setTaskError,
  openPushTargetPicker,
  refreshRepositoryStatus,
  retryDiff,
}: CommitSubmissionOptions) {
  const [busy, setBusy] = useState(false);
  const taskContextsRef = useRef(new Map<string, CommitTaskContext>());

  async function submit(action: CommitAction, canCommit: boolean, target?: PushTarget) {
    const api = getApi();
    if (!api || !repoId || !canCommit) return;
    if (action === "commitAndPushTo" && !target) {
      openPushTargetPicker();
      return;
    }
    // Freeze submission inputs at click time so edits while waiting never mutate this commit.
    const frozenRepoId = repoId;
    const frozenMessage = message;
    const frozenSelections = JSON.stringify(selections);
    const frozenFiles = fileIntents.map((item) => ({ ...item }));
    const frozenPaths = frozenFiles.map((item) => item.path);
    const requestId = createCommitRequestId();

    setBusy(true);
    setTaskError("");
    markCommitSubmitStart(requestId, frozenFiles.length);
    try {
      const task = await api.commitRepository(frozenRepoId, frozenMessage, {
        amend,
        signOff,
        sign,
        intent: {
          mode: "selection",
          files: frozenFiles,
          expectedHead: expectedHead ?? null,
          requestId,
        },
      });
      appendTask(task);
      taskContextsRef.current.set(task.taskId, {
        repoId: frozenRepoId,
        requestId,
        selections: frozenSelections,
        committedPaths: frozenPaths,
        message: frozenMessage,
        intent: {
          action,
          ...(target ? { target } : {}),
          forceWithLease: action === "commitAndPushForce" || (action !== "commit" && amend),
        },
      });
    } catch (error) {
      if (error instanceof GitCrestApiError && error.body.error.code === "RESOURCE_VERSION_STALE") {
        setSelections([]);
        retryDiff();
        refreshRepositoryStatus(frozenRepoId);
      }
      setTaskError(describeApiError(error, t("err.commitStart")));
    } finally {
      setBusy(false);
    }
  }

  function peekTaskContext(taskId: string): CommitTaskContext | undefined {
    return taskContextsRef.current.get(taskId);
  }

  function takeTaskContext(taskId: string): CommitTaskContext | undefined {
    const context = taskContextsRef.current.get(taskId);
    taskContextsRef.current.delete(taskId);
    return context;
  }

  return { busy, submit, peekTaskContext, takeTaskContext };
}
