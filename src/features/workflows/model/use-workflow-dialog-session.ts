import { type DisplayError } from "../../../shared/i18n/api-errors";
import { useState } from "react";
import type { TaskSnapshotResponse } from "../../../api/client";
import type { components } from "../../../api/schema";
import type { WorkflowAction } from "./workflow-action";

export type WorkflowHeadIdentity = components["schemas"]["WorkflowHeadIdentity"];

interface WorkflowDialogContext {
  repoId: string;
  targetOid: string;
  action: WorkflowAction;
  targetLabel?: string;
  review?: boolean;
  expectedHeadIdentity?: WorkflowHeadIdentity;
  expectedHeadOid?: string;
}

interface WorkflowDialogSessionOptions {
  appendTask: (task: TaskSnapshotResponse) => void;
  setTaskError: (message: DisplayError) => void;
}

export function useWorkflowDialogSession({ appendTask, setTaskError }: WorkflowDialogSessionOptions) {
  const [context, setContext] = useState<WorkflowDialogContext>();
  const [rebaseOpen, setRebaseOpen] = useState(false);
  /** The branch tip the rebase dialog starts on; undefined lets the dialog choose. */
  const [rebaseOnto, setRebaseOnto] = useState<string>();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetRepoId, setResetRepoId] = useState<string>();
  const [resetTargetOid, setResetTargetOid] = useState<string>();

  function open(
    repoId: string,
    targetOid: string,
    action: WorkflowAction,
    targetLabel?: string,
    review = false,
    expectedHeadIdentity?: WorkflowHeadIdentity,
    expectedHeadOid?: string,
  ) {
    setContext({ repoId, targetOid, action, targetLabel, review, expectedHeadIdentity, expectedHeadOid });
  }

  function close() {
    setContext(undefined);
  }

  function openRebase() {
    setRebaseOnto(undefined);
    setRebaseOpen(true);
  }

  function openRebaseOnto(oid: string) {
    setRebaseOnto(oid);
    setRebaseOpen(true);
  }

  function closeRebase() {
    setRebaseOpen(false);
  }

  function openReset(targetOid?: string, repoId?: string) {
    setResetTargetOid(targetOid);
    setResetRepoId(repoId);
    setResetOpen(true);
  }

  function closeReset() {
    setResetOpen(false);
    setResetRepoId(undefined);
  }

  function startTask(task: TaskSnapshotResponse) {
    appendTask(task);
    close();
    setTaskError("");
  }

  return { context, open, close, rebaseOpen, rebaseOnto, openRebase, openRebaseOnto, closeRebase, resetOpen, resetRepoId, resetTargetOid, openReset, closeReset, startTask };
}
