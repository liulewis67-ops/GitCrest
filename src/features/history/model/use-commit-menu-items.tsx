import { useMemo } from "react";
import { useI18n, type MessageKey, type TranslateParams } from "../../../shared/i18n";
import type { ContextMenuItem } from "../../../shared/ui/ContextMenu";
import {
  createCommitActionIntent,
  type CommitActionContext,
  type CommitActionId,
  type CommitActionIntent,
} from "./commit-action-context";
import { resolveCommitActionAvailability } from "./commit-action-policy";

type Translator = (key: MessageKey, params?: TranslateParams) => string;

export interface CommitMenuOptions {
  /** Optional subset filter when an entry point does not wire some actions. */
  supportedActions?: ReadonlySet<CommitActionId>;
}

function actionLabel(action: CommitActionId, context: CommitActionContext, t: Translator): string {
  const branch = context.head.kind === "branch" ? context.head.name : undefined;
  switch (action) {
    case "copySha":
      return t("hv.copySha");
    case "compareWithHead":
      return t("hv.compareWithHead");
    case "compareWithWorkingTree":
      return t("hv.compareTree");
    case "cherryPick":
      return branch ? t("hv.cherryPickInto", { branch }) : t("hv.cherryPick");
    case "revert":
      return t("hv.revert");
    case "merge":
      return branch ? t("hv.mergeInto", { branch }) : t("hv.merge");
    case "checkout":
      return t("hv.checkout");
    case "createBranch":
      return t("hv.branchHere");
    case "createTag":
      return t("hv.createTag");
    case "createWorktree":
      return t("hv.createWorktree");
    case "createPatch":
      return t("hv.createPatch");
    case "goToParent":
      return t("hv.goToParent");
    case "goToChild":
      return t("hv.goToChild");
    case "interactiveRebaseFromHere":
      return t("hv.interactiveRebase");
    case "rewordCommit":
      return t("hv.rewordCommit");
    case "editCommit":
      return t("hv.editCommit");
    case "squashCommit":
      return t("hv.squashCommit");
    case "fixupCommit":
      return t("hv.fixupCommit");
    case "dropCommit":
      return t("hv.dropCommit");
    case "undoLastCommit":
      return t("hv.undoLastCommit");
    case "reset":
      return branch ? t("hv.resetBranchToHere", { branch }) : t("hv.reset");
  }
}

const ORDERED_GROUPS: ReadonlyArray<{
  id: string;
  label?: MessageKey;
  collapsible?: boolean;
  actions: readonly CommitActionId[];
}> = [
  { id: "inspect", actions: ["copySha", "compareWithHead", "compareWithWorkingTree"] },
  { id: "core", actions: ["cherryPick", "revert", "merge", "checkout", "createBranch"] },
  { id: "more", label: "hv.groupMore", collapsible: true, actions: ["createTag", "createWorktree", "createPatch", "goToParent", "goToChild"] },
  { id: "rewrite", label: "hv.groupRewrite", collapsible: true, actions: ["interactiveRebaseFromHere", "rewordCommit", "editCommit", "squashCommit", "fixupCommit", "dropCommit", "undoLastCommit", "reset"] },
];

/**
 * Builds the single canonical menu item list shared by the CommitGraph context menu
 * and the commit details action menu.
 */
export function buildCommitMenuItems(
  context: CommitActionContext,
  dispatch: (intent: CommitActionIntent) => void,
  t: Translator,
  options?: CommitMenuOptions,
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  for (const group of ORDERED_GROUPS) {
    let isFirstInGroup = true;
    for (const action of group.actions) {
      if (options?.supportedActions && !options.supportedActions.has(action)) continue;
      if ((action === "goToParent" && context.target.parentOids === undefined)
        || (action === "goToChild" && context.target.childOids === undefined)) {
        continue;
      }
      if ((action === "interactiveRebaseFromHere" || action === "rewordCommit" || action === "editCommit" || action === "dropCommit")
        && context.target.parentOids === undefined) {
        continue;
      }
      if ((action === "squashCommit" || action === "fixupCommit")
        && (context.target.parentOids === undefined
          || (context.target.parentOids.length === 1 && context.target.firstParentParentOids === undefined))) {
        continue;
      }
      if (action === "undoLastCommit"
        && (context.head.kind !== "branch" || context.target.oid !== context.head.oid || context.target.parentOids === undefined)) {
        continue;
      }
      const availability = resolveCommitActionAvailability(action, context, t);
      const disabled = availability.kind === "disabled";
      const reason = availability.kind === "disabled"
        ? availability.reason
        : availability.kind === "requiresPreflight"
          ? availability.hint
          : undefined;
      items.push({
        id: action,
        label: actionLabel(action, context, t),
        disabled,
        title: reason,
        danger: action === "reset" || action === "dropCommit",
        separatorBefore: isFirstInGroup && items.length > 0 && !(group.collapsible && items[items.length - 1]?.collapsibleGroup),
        collapsibleGroup: group.collapsible && group.label ? { id: group.id, label: t(group.label) } : undefined,
        onSelect: () => dispatch(createCommitActionIntent(action, context)),
      });
      isFirstInGroup = false;
    }
  }
  return items;
}

export function useCommitMenuItems(
  context: CommitActionContext | undefined,
  dispatch: (intent: CommitActionIntent) => void,
  options?: CommitMenuOptions,
): ContextMenuItem[] {
  const { t } = useI18n();
  return useMemo(() => {
    if (!context) return [];
    return buildCommitMenuItems(context, dispatch, t, options);
  }, [context, dispatch, options, t]);
}
