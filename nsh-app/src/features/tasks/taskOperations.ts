// Task operations classification ported from Electron v0.1.13
// (`src/features/tasks/model/task-operations.ts`).

import type { TaskDto } from "../../api/native";

export function isStashRestoreOperation(operation: string): boolean {
  return ["stashApply", "stashPop"].includes(operation.split(":", 1)[0]);
}

export function supportsWorkflowRecovery(operation: string): boolean {
  return (
    [
      "resolveConflicts",
      "merge",
      "cherryPick",
      "revert",
      "rebase",
      "pullMerge",
      "pullRebase",
      "pullMergeCarry",
      "pullRebaseCarry",
      "branchSwitch",
      "branchSwitchCommit",
      "branchSwitchRemote",
    ].includes(operation) ||
    operation.startsWith("shelfApply:") ||
    isStashRestoreOperation(operation)
  );
}

export function isAuthenticationFailure(task: TaskDto): boolean {
  if (task.status !== "failed" || (task.operation !== "fetch" && task.operation !== "fetchBackground")) {
    return false;
  }
  if (task.failureCode) return task.failureCode === "AUTHENTICATION_FAILED";
  if (task.errorCategory === "authentication") return true;
  return /authentication failed|authentication required|could not read username|could not read password|access denied|terminal prompts disabled/i.test(
    [task.message, ...task.logs].join("\n"),
  );
}

/** What Git and its signing tools print when a commit cannot be signed. */
const SIGNING_FAILURE =
  /gpg failed to sign|failed to write commit object|couldn't load (?:public )?key|load key ".*": |no secret key|ssh-keygen.*(?:fail|error|usage)|signing failed|error: cannot spawn |couldn't get agent socket|error: gpg\.ssh|cannot run gpg|gpg: .*(?:failed|error|no)|gpgsm: |agent refused operation|incorrect passphrase|bad passphrase/i;

export function isSigningFailure(task: TaskDto): boolean {
  if (task.status !== "failed" || !task.operation.startsWith("commit")) return false;
  return SIGNING_FAILURE.test([task.message ?? "", ...task.logs].join("\n"));
}

export function signingFailureOutput(task: TaskDto): string {
  return task.logs.filter((line) => SIGNING_FAILURE.test(line)).slice(0, 8).join("\n");
}

export function isFailedPush(task: TaskDto): boolean {
  return task.status === "failed" && task.operation.startsWith("push");
}
