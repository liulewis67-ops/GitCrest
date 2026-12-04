import { useCallback, useMemo } from "react";
import { Icon as UiIcon } from "../../../shared/ui/Icon";
import { useI18n } from "../../../shared/i18n";
import { MenuButton } from "../../../shared/ui/MenuButton";
import type { CommitActionContext, CommitActionId, CommitActionIntent } from "../model/commit-action-context";
import { useCommitMenuItems } from "../model/use-commit-menu-items";

export type CommitWorkflowAction = "merge" | "cherryPick" | "revert";

type ContextCommitActionsProps = {
  context: CommitActionContext;
  onAction: (intent: CommitActionIntent) => void;
  className?: string;
};

type LegacyCommitActionsProps = {
  context?: undefined;
  onAction?: undefined;
  oid: string;
  /** Set when Git operations cannot start; every operation item shows it. */
  workflowDisabledReason?: string;
  onWorkflow: (action: CommitWorkflowAction, oid: string) => void;
  onCreateBranch: (oid: string) => void;
  onCreateTag: (oid: string) => void;
  onCopySha: (oid: string) => void;
  /** Opens the branch switcher on this commit to check it out with a detached HEAD. */
  onCheckout?: (oid: string) => void;
  /** Opens the reset dialog with this commit as the target. */
  onReset?: (oid: string) => void;
  /** Why resetting to this commit is unavailable, such as it already being HEAD. */
  resetDisabledReason?: string;
  /** Opens the comparison with this commit as its base, optionally against the working tree. */
  onCompare?: (oid: string, workingTree: boolean) => void;
  className?: string;
};

export type CommitActionsMenuProps = ContextCommitActionsProps | LegacyCommitActionsProps;

/** Secondary operations on one commit, kept behind a single button instead of a row of always-visible actions. */
export function CommitActionsMenu(props: CommitActionsMenuProps) {
  const { t } = useI18n();
  const className = props.className ?? "quietButton compact iconButton";
  const oid = props.context ? props.context.target.oid : props.oid;

  const fallbackContext = useMemo<CommitActionContext | undefined>(() => {
    if (props.context) return props.context;
    const isResetHead = Boolean(props.resetDisabledReason);
    return {
      repoId: "",
      target: { oid: props.oid },
      head: { kind: "branch", fullRef: "refs/heads/HEAD", name: "", oid: isResetHead ? props.oid : "" },
      connected: true,
      repositoryReadable: true,
      hasActiveRepositoryTask: false,
      hasConflicts: false,
    };
  }, [props]);

  const legacySupportedActions = useMemo<ReadonlySet<CommitActionId> | undefined>(() => {
    if (props.context) return undefined;
    const allowed = new Set<CommitActionId>(["copySha", "cherryPick", "revert", "merge", "createBranch", "createTag"]);
    if (props.onCompare) {
      allowed.add("compareWithHead");
      allowed.add("compareWithWorkingTree");
    }
    if (props.onCheckout) allowed.add("checkout");
    if (props.onReset) allowed.add("reset");
    return allowed;
  }, [props]);

  const dispatch = useCallback((intent: CommitActionIntent) => {
    if (props.context) {
      props.onAction(intent);
      return;
    }
    switch (intent.action) {
      case "copySha":
        props.onCopySha(intent.targetOid);
        break;
      case "compareWithHead":
        props.onCompare?.(intent.targetOid, false);
        break;
      case "compareWithWorkingTree":
        props.onCompare?.(intent.targetOid, true);
        break;
      case "merge":
      case "cherryPick":
      case "revert":
        props.onWorkflow(intent.action, intent.targetOid);
        break;
      case "checkout":
        props.onCheckout?.(intent.targetOid);
        break;
      case "createBranch":
        props.onCreateBranch(intent.targetOid);
        break;
      case "createTag":
        props.onCreateTag(intent.targetOid);
        break;
      case "reset":
        props.onReset?.(intent.targetOid);
        break;
    }
  }, [props]);

  const menuOptions = useMemo(
    () => (legacySupportedActions ? { supportedActions: legacySupportedActions } : undefined),
    [legacySupportedActions],
  );
  const rawItems = useCommitMenuItems(fallbackContext, dispatch, menuOptions);

  // Preserve custom disabled reasons passed via the legacy prop signature.
  const items = useMemo(() => {
    if (props.context) return rawItems;
    const blockedReason = props.workflowDisabledReason;
    const resetReason = props.resetDisabledReason;
    return rawItems.map((item) => {
      if (item.id === "copySha" || item.id === "compareWithHead" || item.id === "compareWithWorkingTree") {
        return item;
      }
      if (item.id === "reset") {
        const reason = blockedReason ?? resetReason ?? item.title;
        return reason ? { ...item, disabled: true, title: reason } : item;
      }
      return blockedReason ? { ...item, disabled: true, title: blockedReason } : item;
    });
  }, [props, rawItems]);

  return <MenuButton
    className={className}
    label={t("hv.actionsFor", { oid: oid.slice(0, 7) })}
    title={t("hv.actions")}
    menuLabel={t("hv.actionsFor", { oid: oid.slice(0, 7) })}
    items={items}
    explainUnavailable={Boolean(props.context)}
  ><span aria-hidden="true"><UiIcon name="more" /></span></MenuButton>;
}
