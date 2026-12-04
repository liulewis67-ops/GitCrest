import type { MessageKey, TranslateParams } from "../../../shared/i18n";
import { isFullGitObjectId } from "./git-object-id";
import type {
  CommitActionAvailability,
  CommitActionContext,
  CommitActionId,
} from "./commit-action-context";

type Translator = (key: MessageKey, params?: TranslateParams) => string;

function writeBlocker(context: CommitActionContext, t: Translator): string | undefined {
  if (!context.connected) return t("details.connectFirst");
  if (!context.repositoryReadable) return t("details.repoUnavailable");
  if (context.hasActiveRepositoryTask) return t("details.waitTask");
  return undefined;
}

/**
 * Pure, zero-I/O availability check driven solely by the currently loaded snapshot.
 * History scope (current branch, remote branch, file filter, search) never gates actions.
 * Unknown graph relationships stay `requiresPreflight` so Rust Core remains authoritative.
 */
export function resolveCommitActionAvailability(
  action: CommitActionId,
  context: CommitActionContext,
  t: Translator,
): CommitActionAvailability {
  if (!isFullGitObjectId(context.target.oid)) {
    return { kind: "disabled", reason: t("hv.invalidCommit") };
  }

  if (action === "copySha") {
    return { kind: "enabled" };
  }

  if (action === "goToParent") {
    if (context.target.parentOids && context.target.parentOids.length === 0) {
      return { kind: "disabled", reason: t("hv.noParentCommit") };
    }
    return { kind: "enabled" };
  }

  if (action === "goToChild") {
    if (context.target.childOids && context.target.childOids.length === 0) {
      return { kind: "disabled", reason: t("hv.noChildCommit") };
    }
    return { kind: "enabled" };
  }

  if (action === "compareWithHead") {
    if (!context.connected) return { kind: "disabled", reason: t("details.connectFirst") };
    if (!context.repositoryReadable) return { kind: "disabled", reason: t("details.repoUnavailable") };
    if (context.head.kind === "unborn") return { kind: "disabled", reason: t("hv.noHead") };
    if (context.target.oid === context.head.oid) {
      return { kind: "disabled", reason: t("hv.compareIsHead") };
    }
    return { kind: "enabled" };
  }

  if (action === "compareWithWorkingTree") {
    if (!context.connected) return { kind: "disabled", reason: t("details.connectFirst") };
    if (!context.repositoryReadable) return { kind: "disabled", reason: t("details.repoUnavailable") };
    return { kind: "enabled" };
  }

  if (action === "createPatch") {
    if (!context.connected) return { kind: "disabled", reason: t("details.connectFirst") };
    if (!context.repositoryReadable) return { kind: "disabled", reason: t("details.repoUnavailable") };
    if (context.target.parentOids && context.target.parentOids.length > 1) {
      return { kind: "disabled", reason: t("hv.patchMergeUnsupported") };
    }
    return { kind: "enabled" };
  }

  const blocker = writeBlocker(context, t);
  if (blocker) {
    return { kind: "disabled", reason: blocker };
  }

  if (action === "checkout" || action === "createBranch" || action === "createTag" || action === "createWorktree") {
    return { kind: "requiresPreflight" };
  }

  // Remaining actions mutate HEAD / current branch (cherryPick, revert, merge, reset).
  if (context.hasConflicts) {
    return { kind: "disabled", reason: t("hv.resolveConflictsFirst") };
  }
  if (context.head.kind === "unborn") {
    return { kind: "disabled", reason: t("hv.noHead") };
  }
  if (context.head.kind === "detached") {
    return { kind: "disabled", reason: t("hv.detachedHeadBlocked") };
  }

  if (action === "reset") {
    if (context.target.oid === context.head.oid) {
      return { kind: "disabled", reason: t("hv.resetIsHead") };
    }
    return { kind: "requiresPreflight" };
  }

  if (action === "undoLastCommit") {
    if (context.target.oid !== context.head.oid) {
      return { kind: "disabled", reason: t("hv.resetIsHead") };
    }
    if (!context.target.parentOids || context.target.parentOids.length === 0) {
      return { kind: "disabled", reason: t("hv.undoRootUnsupported") };
    }
    if (context.target.parentOids.length > 1) {
      return { kind: "disabled", reason: t("hv.undoMergeUnsupported") };
    }
    return { kind: "requiresPreflight" };
  }

  if (action === "interactiveRebaseFromHere" || action === "rewordCommit" || action === "editCommit" || action === "dropCommit") {
    if (!context.target.parentOids || context.target.parentOids.length === 0) {
      return { kind: "disabled", reason: t("hv.rebaseRootUnsupported") };
    }
    if (context.target.parentOids.length > 1) {
      return { kind: "disabled", reason: t("hv.rebaseMergeUnsupported") };
    }
    return { kind: "requiresPreflight" };
  }

  if (action === "squashCommit" || action === "fixupCommit") {
    if (!context.target.parentOids || context.target.parentOids.length === 0) {
      return { kind: "disabled", reason: t("hv.rebaseRootUnsupported") };
    }
    if (context.target.parentOids.length > 1) {
      return { kind: "disabled", reason: t("hv.rebaseMergeUnsupported") };
    }
    if (!context.target.firstParentParentOids || context.target.firstParentParentOids.length === 0) {
      return { kind: "disabled", reason: t("hv.squashIntoRootUnsupported") };
    }
    if (context.target.firstParentParentOids.length > 1) {
      return { kind: "disabled", reason: t("hv.rebaseMergeUnsupported") };
    }
    return { kind: "requiresPreflight" };
  }

  if (action === "merge") {
    if (context.target.oid === context.head.oid) {
      return { kind: "disabled", reason: t("hv.mergeAlreadyIncluded") };
    }
    return { kind: "requiresPreflight" };
  }

  // cherryPick and revert:
  // Never disabled by historyScope or target === HEAD.
  // Merge commits (parentOids.length > 1) enter review/preflight for explicit mainline parent selection.
  // Root commits (parentOids.length === 0) and unknown parents stay requiresPreflight.
  if (context.target.parentOids && context.target.parentOids.length > 1) {
    return { kind: "requiresPreflight", hint: t("hv.mergeCommitMainlineHint") };
  }

  return { kind: "requiresPreflight" };
}
