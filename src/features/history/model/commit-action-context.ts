import { isFullGitObjectId } from "./git-object-id";

export type CommitActionId =
  | "copySha"
  | "compareWithHead"
  | "compareWithWorkingTree"
  | "cherryPick"
  | "revert"
  | "merge"
  | "checkout"
  | "createBranch"
  | "createTag"
  | "createWorktree"
  | "createPatch"
  | "goToParent"
  | "goToChild"
  | "interactiveRebaseFromHere"
  | "rewordCommit"
  | "editCommit"
  | "squashCommit"
  | "fixupCommit"
  | "dropCommit"
  | "undoLastCommit"
  | "reset";

export type HeadIdentity =
  | { kind: "branch"; fullRef: string; name: string; oid: string }
  | { kind: "detached"; oid: string }
  | { kind: "unborn"; fullRef?: string; name?: string };

export interface CommitTarget {
  oid: string;
  /** Parent OIDs when already known from history or commit detail; omitted when unknown. */
  parentOids?: readonly string[];
  /** Grandparent OIDs (parents of the first parent) when already loaded in the graph. */
  firstParentParentOids?: readonly string[];
  /** Child OIDs known from the currently loaded commit graph DAG. */
  childOids?: readonly string[];
  subject?: string;
}

export interface CommitActionContextBase {
  repoId: string;
  head: HeadIdentity;
  connected: boolean;
  repositoryReadable: boolean;
  hasActiveRepositoryTask: boolean;
  hasConflicts: boolean;
  /** Displayed history scope only; never used to gate write actions. */
  historyScope?: string;
}

export interface CommitActionContext extends CommitActionContextBase {
  target: CommitTarget;
}

export interface CommitActionIntent {
  action: CommitActionId;
  repoId: string;
  targetOid: string;
  targetSubject?: string;
  targetParentCount?: number;
  targetParentOids?: readonly string[];
  targetGrandparentOid?: string;
  expectedHead: HeadIdentity;
}

export type CommitActionAvailability =
  | { kind: "enabled" }
  | { kind: "disabled"; reason: string }
  | { kind: "requiresPreflight"; hint?: string };

export function buildHeadIdentity(repository: {
  head?: string | null;
  branch?: string | null;
  detached?: boolean;
}, currentBranch?: { name: string; fullName: string; oid: string }): HeadIdentity {
  const headOid = repository.head && isFullGitObjectId(repository.head) ? repository.head : undefined;
  if (!headOid) {
    const branchName = currentBranch?.name ?? repository.branch ?? undefined;
    const fullRef = currentBranch?.fullName ?? (branchName ? `refs/heads/${branchName}` : undefined);
    return { kind: "unborn", ...(fullRef ? { fullRef } : {}), ...(branchName ? { name: branchName } : {}) };
  }
  if (repository.detached) {
    return { kind: "detached", oid: headOid };
  }
  const branchName = currentBranch?.name ?? repository.branch ?? undefined;
  if (branchName) {
    const fullRef = currentBranch?.fullName || `refs/heads/${branchName}`;
    return { kind: "branch", fullRef, name: branchName, oid: headOid };
  }
  return { kind: "detached", oid: headOid };
}

export function buildCommitActionContext(
  base: CommitActionContextBase,
  target: CommitTarget,
): CommitActionContext {
  return { ...base, target };
}

export function createCommitActionIntent(
  action: CommitActionId,
  context: CommitActionContext,
): CommitActionIntent {
  return {
    action,
    repoId: context.repoId,
    targetOid: context.target.oid,
    ...(context.target.subject !== undefined ? { targetSubject: context.target.subject } : {}),
    ...(context.target.parentOids !== undefined ? {
      targetParentCount: context.target.parentOids.length,
      targetParentOids: context.target.parentOids,
    } : {}),
    ...(context.target.firstParentParentOids?.length === 1
      ? { targetGrandparentOid: context.target.firstParentParentOids[0] }
      : {}),
    expectedHead: context.head,
  };
}
