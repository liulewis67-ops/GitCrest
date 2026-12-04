import { type DisplayError } from "../../../shared/i18n/api-errors";
import { useState } from "react";
import type { TaskSnapshotResponse } from "../../../api/client";
import type { components } from "../../../api/schema";
import type { WorkflowAction } from "./workflow-action";

export type WorkflowHeadIdentity = components["schemas"]["WorkflowHeadIdentity"];
export type RebaseTodoAction = components["schemas"]["RebaseTodoItem"]["action"];
export type ResetMode = components["schemas"]["ResetMode"];

export interface RebaseTodoPreset {
  targetOid: string;
  action: RebaseTodoAction;
}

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
  /** The branch tip or commit parent the rebase dialog starts on; undefined lets the dialog choose. */
  const [rebaseOnto, setRebaseOnto] = useState<string>();
  const [rebasePreset, setRebasePreset] = useState<RebaseTodoPreset>();
  const [rebaseRepoId, setRebaseRepoId] = useState<string>();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetRepoId, setResetRepoId] = useState<string>();
  const [resetTargetOid, setResetTargetOid] = useState<string>();
  const [resetInitialMode, setResetInitialMode] = useState<ResetMode>();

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
    setRebasePreset(undefined);
    setRebaseRepoId(undefined);
    setRebaseOpen(true);
  }

  function openRebaseOnto(oid: string, preset?: RebaseTodoPreset, repoId?: string) {
    setRebaseOnto(oid);
    setRebasePreset(preset);
    setRebaseRepoId(repoId);
    setRebaseOpen(true);
  }

  function closeRebase() {
    setRebaseOpen(false);
    setRebasePreset(undefined);
    setRebaseRepoId(undefined);
  }

  function openReset(targetOid?: string, repoId?: string, initialMode?: ResetMode) {
    setResetTargetOid(targetOid);
    setResetRepoId(repoId);
    setResetInitialMode(initialMode);
    setResetOpen(true);
  }

  function closeReset() {
    setResetOpen(false);
    setResetRepoId(undefined);
    setResetInitialMode(undefined);
  }

  function startTask(task: TaskSnapshotResponse) {
    appendTask(task);
    close();
    setTaskError("");
  }

  return { context, open, close, rebaseOpen, rebaseOnto, rebasePreset, rebaseRepoId, openRebase, openRebaseOnto, closeRebase, resetOpen, resetRepoId, resetTargetOid, resetInitialMode, openReset, closeReset, startTask };
}
