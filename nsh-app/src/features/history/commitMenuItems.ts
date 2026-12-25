// Canonical commit action menu builder faithfully aligned with v0.1.13
// (`src/features/history/model/use-commit-menu-items.tsx`), shared by both
// the NativeCommitGraph right-click floating menu and CommitInspector's `...` menu.

import { GitCrest } from "../../api/native";
import type { MenuActionItem } from "../../components";
import {
  buildCommitActionContext,
  buildHeadIdentity,
  resolveCommitActionAvailability,
  type CommitActionContext,
  type CommitActionId,
} from "../../domain/commit-action-policy";
import { t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  hasBlockingWriteTask,
  openDialog,
  pushNotice,
  type RepoWorkspaceScope,
} from "../../stores";

export interface CommitMenuTarget {
  oid: string;
  subject: string;
  parentOids?: readonly string[];
  childOids?: readonly string[];
  firstParentParentOids?: readonly string[];
}

export function buildCommitActionItems(
  scope: RepoWorkspaceScope,
  target: CommitMenuTarget,
): MenuActionItem[] {
  const repo = activeRepository();
  const status = scope.statusSummary();
  const currentBranch = scope.branches().find((b) => b.isCurrent);
  const head = buildHeadIdentity(
    {
      branch: repo?.branch ?? null,
      detached: repo?.detached ?? false,
      head: repo?.head ?? null,
    },
    currentBranch
      ? { name: currentBranch.name, fullName: currentBranch.fullName, oid: currentBranch.oid }
      : undefined,
  );
  const context: CommitActionContext = buildCommitActionContext(
    {
      repoId: scope.repoId,
      head,
      connected: true,
      repositoryReadable: repo?.availability !== "missing",
      hasActiveRepositoryTask: hasBlockingWriteTask(scope.repoId),
      hasConflicts: status.conflictedCount > 0 || repo?.state === "conflicted",
      historyScope: scope.historyBranchFilter() || undefined,
    },
    {
      oid: target.oid,
      subject: target.subject,
      ...(target.parentOids !== undefined ? { parentOids: target.parentOids } : {}),
      ...(target.childOids !== undefined ? { childOids: target.childOids } : {}),
      ...(target.firstParentParentOids !== undefined
        ? { firstParentParentOids: target.firstParentParentOids }
        : {}),
    },
  );

  const avail = (action: CommitActionId) => resolveCommitActionAvailability(action, context, t);
  const isDisabled = (action: CommitActionId) => avail(action).kind === "disabled";
  const reasonHint = (action: CommitActionId): string | undefined => {
    const a = avail(action);
    if (a.kind === "disabled") return a.reason;
    if (a.kind === "requiresPreflight") return a.hint;
    return undefined;
  };
  const branchName = head.kind === "branch" ? head.name : undefined;

  const moreGroup = { id: "more", label: t("hv.groupMore") };
  const rewriteGroup = { id: "rewrite", label: t("hv.groupRewrite") };

  const items: MenuActionItem[] = [
    // Group 1: Inspect & Compare (v0.1.13 `inspect`)
    {
      id: "copy-sha",
      label: `${t("hv.copySha")} (${target.oid.slice(0, 7)})`,
      icon: "copy",
      onSelect: () => {
        GitCrest.copyToClipboard(target.oid);
        pushNotice("info", uiText("已复制提交 SHA", "Copied commit SHA"), target.oid.slice(0, 7));
      },
    },
    {
      id: "copy-subject",
      label: uiText("复制提交信息", "Copy commit message"),
      icon: "copy",
      onSelect: () => {
        const detail = scope.selectedCommitDetail();
        const text = detail && detail.oid === target.oid ? detail.message : target.subject;
        GitCrest.copyToClipboard(text);
        pushNotice("info", uiText("已复制提交信息", "Copied commit message"));
      },
    },
    {
      id: "compare-head",
      label: t("hv.compareWithHead"),
      icon: "changes",
      disabled: isDisabled("compareWithHead"),
      hint: reasonHint("compareWithHead"),
      onSelect: () =>
        openDialog({
          kind: "compare",
          repoId: scope.repoId,
          base: target.oid,
          head: "HEAD",
        }),
    },
    {
      id: "compare-worktree",
      label: t("hv.compareTree"),
      icon: "changes",
      disabled: isDisabled("compareWithWorkingTree"),
      hint: reasonHint("compareWithWorkingTree"),
      onSelect: () =>
        openDialog({
          kind: "compare",
          repoId: scope.repoId,
          base: target.oid,
          head: "",
        }),
    },

    // Group 2: Core Git Operations (v0.1.13 `core`)
    {
      id: "cherry-pick",
      label: branchName ? t("hv.cherryPickInto", { branch: branchName }) : t("hv.cherryPick"),
      icon: "commit",
      separatorBefore: true,
      disabled: isDisabled("cherryPick"),
      hint: reasonHint("cherryPick"),
      onSelect: () =>
        openDialog({
          kind: "workflow",
          repoId: scope.repoId,
          action: "cherryPick",
          targetOid: target.oid,
        }),
    },
    {
      id: "revert",
      label: t("hv.revert"),
      icon: "undo",
      disabled: isDisabled("revert"),
      hint: reasonHint("revert"),
      onSelect: () =>
        openDialog({
          kind: "workflow",
          repoId: scope.repoId,
          action: "revert",
          targetOid: target.oid,
        }),
    },
    {
      id: "merge",
      label: branchName ? t("hv.mergeInto", { branch: branchName }) : t("hv.merge"),
      icon: "merge",
      disabled: isDisabled("merge"),
      hint: reasonHint("merge"),
      onSelect: () =>
        openDialog({
          kind: "workflow",
          repoId: scope.repoId,
          action: "merge",
          targetOid: target.oid,
        }),
    },
    {
      id: "checkout",
      label: t("hv.checkout"),
      icon: "cornerDownRight",
      disabled: isDisabled("checkout"),
      hint: reasonHint("checkout"),
      onSelect: () => void scope.switchBranch(target.oid, false, true),
    },
    {
      id: "create-branch",
      label: t("hv.branchHere"),
      icon: "branch",
      disabled: isDisabled("createBranch"),
      hint: reasonHint("createBranch"),
      onSelect: () =>
        openDialog({
          kind: "createBranch",
          repoId: scope.repoId,
          startPoint: target.oid,
        }),
    },

    // Group 3: More — folded by default matching v0.1.13 `more`
    {
      id: "create-tag",
      label: t("hv.createTag"),
      icon: "tag",
      separatorBefore: true,
      collapsibleGroup: moreGroup,
      disabled: isDisabled("createTag"),
      hint: reasonHint("createTag"),
      onSelect: () =>
        openDialog({
          kind: "createTag",
          repoId: scope.repoId,
          oid: target.oid,
        }),
    },
    {
      id: "create-worktree",
      label: t("hv.createWorktree"),
      icon: "folderPlus",
      collapsibleGroup: moreGroup,
      disabled: isDisabled("createWorktree"),
      hint: reasonHint("createWorktree"),
      onSelect: () =>
        openDialog({
          kind: "addWorktree",
          repoId: scope.repoId,
          branch: target.oid,
          fromRemote: false,
        }),
    },
    {
      id: "create-patch",
      label: t("hv.createPatch"),
      icon: "download",
      collapsibleGroup: moreGroup,
      disabled: isDisabled("createPatch"),
      hint: reasonHint("createPatch"),
      onSelect: () => void scope.exportCommitPatch(target.oid),
    },
  ];

  if (target.parentOids !== undefined) {
    items.push({
      id: "go-to-parent",
      label: t("hv.goToParent"),
      icon: "arrowDown",
      collapsibleGroup: moreGroup,
      disabled: isDisabled("goToParent"),
      hint: reasonHint("goToParent"),
      onSelect: () => {
        const parent = target.parentOids?.[0];
        if (parent) void scope.inspectCommit(parent);
      },
    });
  }

  if (target.childOids !== undefined) {
    items.push({
      id: "go-to-child",
      label: t("hv.goToChild"),
      icon: "arrowUp",
      collapsibleGroup: moreGroup,
      disabled: isDisabled("goToChild"),
      hint: reasonHint("goToChild"),
      onSelect: () => {
        const child = target.childOids?.[0];
        if (child) void scope.inspectCommit(child);
      },
    });
  }

  // Group 4: Rewrite & Reset — folded by default matching v0.1.13 `rewrite`
  const baseParentOid = target.parentOids?.[0];
  const grandparentOid = target.firstParentParentOids?.[0];

  if (target.parentOids !== undefined) {
    items.push(
      {
        id: "interactive-rebase",
        label: t("hv.interactiveRebase"),
        icon: "branch",
        collapsibleGroup: rewriteGroup,
        disabled: isDisabled("interactiveRebaseFromHere"),
        hint: reasonHint("interactiveRebaseFromHere"),
        onSelect: () => {
          if (!baseParentOid) return;
          openDialog({
            kind: "interactiveRebase",
            repoId: scope.repoId,
            ontoOid: baseParentOid,
            initialAction: { targetOid: target.oid, action: "pick" },
          });
        },
      },
      {
        id: "reword-commit",
        label: t("hv.rewordCommit"),
        icon: "edit",
        collapsibleGroup: rewriteGroup,
        disabled: isDisabled("rewordCommit"),
        hint: reasonHint("rewordCommit"),
        onSelect: () => {
          if (!baseParentOid) return;
          openDialog({
            kind: "interactiveRebase",
            repoId: scope.repoId,
            ontoOid: baseParentOid,
            initialAction: { targetOid: target.oid, action: "reword" },
          });
        },
      },
      {
        id: "edit-commit",
        label: t("hv.editCommit"),
        icon: "edit",
        collapsibleGroup: rewriteGroup,
        disabled: isDisabled("editCommit"),
        hint: reasonHint("editCommit"),
        onSelect: () => {
          if (!baseParentOid) return;
          openDialog({
            kind: "interactiveRebase",
            repoId: scope.repoId,
            ontoOid: baseParentOid,
            initialAction: { targetOid: target.oid, action: "edit" },
          });
        },
      },
    );

    if (target.parentOids.length !== 1 || target.firstParentParentOids !== undefined) {
      items.push(
        {
          id: "squash-commit",
          label: t("hv.squashCommit"),
          icon: "merge",
          collapsibleGroup: rewriteGroup,
          disabled: isDisabled("squashCommit"),
          hint: reasonHint("squashCommit"),
          onSelect: () => {
            if (!grandparentOid) return;
            openDialog({
              kind: "interactiveRebase",
              repoId: scope.repoId,
              ontoOid: grandparentOid,
              initialAction: { targetOid: target.oid, action: "squash" },
            });
          },
        },
        {
          id: "fixup-commit",
          label: t("hv.fixupCommit"),
          icon: "merge",
          collapsibleGroup: rewriteGroup,
          disabled: isDisabled("fixupCommit"),
          hint: reasonHint("fixupCommit"),
          onSelect: () => {
            if (!grandparentOid) return;
            openDialog({
              kind: "interactiveRebase",
              repoId: scope.repoId,
              ontoOid: grandparentOid,
              initialAction: { targetOid: target.oid, action: "fixup" },
            });
          },
        },
      );
    }

    items.push({
      id: "drop-commit",
      label: t("hv.dropCommit"),
      icon: "trash",
      danger: true,
      collapsibleGroup: rewriteGroup,
      disabled: isDisabled("dropCommit"),
      hint: reasonHint("dropCommit"),
      onSelect: () => {
        if (!baseParentOid) return;
        openDialog({
          kind: "interactiveRebase",
          repoId: scope.repoId,
          ontoOid: baseParentOid,
          initialAction: { targetOid: target.oid, action: "drop" },
        });
      },
    });
  }

  if (head.kind === "branch" && target.oid === head.oid && target.parentOids !== undefined) {
    items.push({
      id: "undo-last-commit",
      label: t("hv.undoLastCommit"),
      icon: "undo",
      collapsibleGroup: rewriteGroup,
      disabled: isDisabled("undoLastCommit"),
      hint: reasonHint("undoLastCommit"),
      onSelect: () => {
        if (!baseParentOid) return;
        openDialog({
          kind: "reset",
          repoId: scope.repoId,
          targetOid: baseParentOid,
          initialMode: "soft",
        });
      },
    });
  }

  const resetDisabled = isDisabled("reset");
  const resetHint = reasonHint("reset");
  const resetLabel = branchName
    ? t("hv.resetBranchToHere", { branch: branchName })
    : t("hv.reset");

  items.push(
    {
      id: "reset-soft",
      label: `${resetLabel} (Soft)…`,
      collapsibleGroup: rewriteGroup,
      disabled: resetDisabled,
      hint: resetHint,
      onSelect: () =>
        openDialog({
          kind: "reset",
          repoId: scope.repoId,
          targetOid: target.oid,
          initialMode: "soft",
        }),
    },
    {
      id: "reset-mixed",
      label: `${resetLabel} (Mixed)…`,
      collapsibleGroup: rewriteGroup,
      disabled: resetDisabled,
      hint: resetHint,
      onSelect: () =>
        openDialog({
          kind: "reset",
          repoId: scope.repoId,
          targetOid: target.oid,
          initialMode: "mixed",
        }),
    },
    {
      id: "reset-hard",
      label: `${resetLabel} (Hard)…`,
      danger: true,
      collapsibleGroup: rewriteGroup,
      disabled: resetDisabled,
      hint: resetHint,
      onSelect: () =>
        openDialog({
          kind: "reset",
          repoId: scope.repoId,
          targetOid: target.oid,
          initialMode: "hard",
        }),
    },
  );

  return items;
}
