// History Branches Sidebar faithfully restored from v0.1.13 (`src/pages/workspace/BranchesSidebar.tsx`):
// 36px panel header ("Branches" + count + Switcher button), compact search input, clean borderless
// Local / Remote collapsible groups with branch/cloud SVG icons, neutral HEAD pill, green ↑ / amber ↓
// sync badges, star favorite toggle, plus Worktrees, Tags, Submodules, and Remotes sections.

import { computed, Scroll, signal, Text, View } from "nsh";
import { GitCrest, type BranchDto, type TagDto, type WorktreeDto } from "../../api/native";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  SearchField,
  type MenuActionItem,
} from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  eventMenuPoint,
  openDialog,
  openFloatingContextMenu,
  pushNotice,
  switchWorktree,
  upsertTask,
  waitForTaskCompletion,
  type PointerPositionEvent,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface BranchesSidebarProps {
  scope: RepoWorkspaceScope;
}

export function BranchesSidebar(props: BranchesSidebarProps) {
  const filter = props.scope.branchSidebarFilter;
  const localOpen = signal(true);
  const remoteOpen = signal(true);
  const worktreesOpen = signal(true);
  const tagsOpen = signal(false);
  const submodulesOpen = signal(false);

  const filteredBranches = computed(() => {
    const q = filter().trim().toLowerCase();
    const list = props.scope
      .branches()
      .filter((b) => !(b.kind === "remote" && b.fullName.endsWith("/HEAD")));
    const sorted = [...list].sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    if (!q) return sorted;
    return sorted.filter(
      (b) => b.name.toLowerCase().includes(q) || b.fullName.toLowerCase().includes(q),
    );
  });

  const localBranches = computed(() => filteredBranches().filter((b) => b.kind === "local"));
  const remoteBranches = computed(() => filteredBranches().filter((b) => b.kind === "remote"));

  function branchMenuItems(branch: BranchDto): MenuActionItem[] {
    const isRemote = branch.kind === "remote";
    return [
      {
        id: "filter-history",
        label: uiText("仅查看此分支历史", "Filter history to branch"),
        icon: "history",
        onSelect: () => {
          props.scope.historyBranchFilter.set(branch.name);
          void props.scope.loadHistory(0, 100);
        },
      },
      {
        id: "switch",
        label: isRemote
          ? uiText("检出为本地跟踪分支", "Checkout tracking local branch")
          : uiText("切换到此分支", "Switch to branch"),
        icon: "cornerDownRight",
        disabled: branch.isCurrent,
        onSelect: () => void props.scope.switchBranch(branch.name, isRemote, false),
      },
      {
        id: "new-branch-from",
        label: uiText("基于此分支新建分支…", "Create branch from here…"),
        icon: "branch",
        separatorBefore: true,
        onSelect: () =>
          openDialog({
            kind: "createBranch",
            repoId: props.scope.repoId,
            startPoint: branch.oid || branch.name,
          }),
      },
      {
        id: "new-worktree",
        label: uiText("为此分支创建工作树…", "Add worktree for branch…"),
        icon: "folderPlus",
        onSelect: () =>
          openDialog({
            kind: "addWorktree",
            repoId: props.scope.repoId,
            branch: branch.name,
            fromRemote: isRemote,
          }),
      },
      {
        id: "merge",
        label: uiText("合并到当前分支", "Merge into current branch"),
        icon: "merge",
        disabled: branch.isCurrent || !branch.oid,
        separatorBefore: true,
        onSelect: () =>
          openDialog({
            kind: "workflow",
            repoId: props.scope.repoId,
            action: "merge",
            targetOid: branch.oid,
          }),
      },
      {
        id: "compare",
        label: uiText("与 HEAD 对比…", "Compare with HEAD…"),
        icon: "changes",
        onSelect: () =>
          openDialog({
            kind: "compare",
            repoId: props.scope.repoId,
            base: branch.name,
            head: "HEAD",
          }),
      },
      {
        id: "favorite",
        label: branch.isFavorite
          ? uiText("取消收藏", "Remove from favorites")
          : uiText("置顶收藏", "Pin as favorite"),
        icon: branch.isFavorite ? "starFilled" : "star",
        separatorBefore: true,
        onSelect: () => void props.scope.toggleBranchFavorite(branch.fullName, !branch.isFavorite),
      },
      {
        id: "copy-name",
        label: uiText("复制分支名", "Copy branch name"),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(branch.name);
          pushNotice("info", uiText("已复制分支名", "Copied branch name"), branch.name);
        },
      },
      ...(!isRemote
        ? [
            {
              id: "rename",
              label: uiText("重命名分支…", "Rename branch…"),
              icon: "edit" as const,
              disabled: Boolean(branch.worktreePath && !branch.isCurrent),
              onSelect: () =>
                openDialog({
                  kind: "renameBranch",
                  repoId: props.scope.repoId,
                  currentName: branch.name,
                }),
            },
            {
              id: "set-upstream",
              label: uiText("关联远端上游分支…", "Track remote upstream…"),
              icon: "cloud" as const,
              onSelect: async () => {
                try {
                  const remotes = await GitCrest.listRemotes(props.scope.repoId);
                  const remoteName = remotes.defaultRemote || remotes.remotes[0]?.name || "";
                  if (!remoteName) {
                    pushNotice("info", uiText("请先添加远程仓库", "Add a remote repository first"));
                    openDialog({ kind: "remotes", repoId: props.scope.repoId });
                    return;
                  }
                  const task = await GitCrest.setBranchUpstream(
                    props.scope.repoId,
                    branch.name,
                    remoteName,
                    branch.name,
                  );
                  upsertTask(task);
                  pushNotice(
                    "success",
                    uiText("已关联上游分支", "Upstream tracking updated"),
                    `${branch.name} -> ${remoteName}/${branch.name}`,
                  );
                  void props.scope.refreshBranches();
                } catch (err) {
                  pushNotice(
                    "error",
                    uiText("设置上游分支失败", "Set upstream failed"),
                    formatCoreError(err),
                  );
                }
              },
            },
          ]
        : []),
      ...(isRemote
        ? [
            {
              id: "delete-remote",
              label: uiText("删除远端分支…", "Delete remote branch…"),
              icon: "trash" as const,
              danger: true,
              separatorBefore: true,
              onSelect: async () => {
                const slash = branch.name.indexOf("/");
                if (slash <= 0) return;
                const remoteName = branch.name.slice(0, slash);
                const remoteBranch = branch.name.slice(slash + 1);
                try {
                  const preview = await GitCrest.previewRemoteBranchDelete(
                    props.scope.repoId,
                    remoteName,
                    remoteBranch,
                  );
                  openDialog({
                    kind: "confirmAction",
                    title: uiText(
                      `删除远端分支 ${preview.remoteName}/${preview.remoteBranch}`,
                      `Delete remote branch ${preview.remoteName}/${preview.remoteBranch}`,
                    ),
                    subtitle: uiText(
                      `此操作将在远程仓库永久删除该分支（仅存在于远端的提交数：${preview.commitsOnlyOnRemote}）。`,
                      `Permanently deletes this branch on the remote server (${preview.commitsOnlyOnRemote} commit(s) only on remote).`,
                    ),
                    detail: `${preview.targetRef} @ ${preview.expectedRemoteOid.slice(0, 8)}`,
                    confirmLabel: uiText("确认删除远端分支", "Delete Remote Branch"),
                    danger: true,
                    onConfirm: async () => {
                      const task = await GitCrest.deleteRemoteBranch(
                        props.scope.repoId,
                        preview.remoteName,
                        preview.remoteBranch,
                        preview.expectedRemoteOid,
                        preview.previewRevision,
                        true,
                      );
                      upsertTask(task);
                      const done = await waitForTaskCompletion(task.taskId);
                      void props.scope.refreshBranches();
                      if (done?.status === "succeeded") {
                        pushNotice(
                          "success",
                          uiText("已删除远端分支", "Remote branch deleted"),
                          `${preview.remoteName}/${preview.remoteBranch}`,
                        );
                      } else {
                        pushNotice(
                          "error",
                          uiText("删除远端分支失败", "Failed to delete remote branch"),
                          done?.message || undefined,
                        );
                      }
                    },
                  });
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              },
            },
          ]
        : [
            {
              id: "delete",
              label: uiText("删除本地分支…", "Delete local branch…"),
              icon: "close" as const,
              danger: true,
              disabled: branch.isCurrent || Boolean(branch.worktreePath),
              hint: branch.worktreePath ? t("br.removeWorktreeFirst") : undefined,
              separatorBefore: true,
              onSelect: () =>
                openDialog({
                  kind: "confirmAction",
                  title: uiText(`删除本地分支 ${branch.name}`, `Delete local branch ${branch.name}`),
                  subtitle: uiText(
                    "仅安全删除已合并的本地分支，不会影响远端分支。",
                    "Deletes the local branch safely without affecting remote tracking branches.",
                  ),
                  confirmLabel: uiText("确认删除", "Delete Branch"),
                  danger: true,
                  onConfirm: () => props.scope.deleteBranch(branch.name, false),
                }),
            },
          ]),
    ];
  }

  function worktreeMenuItems(wt: WorktreeDto): MenuActionItem[] {
    const removeBlocked = wt.isMain
      ? t("rw.isMain")
      : wt.isCurrent
        ? t("rw.isCurrent")
        : wt.locked
          ? t("rw.isLocked")
          : wt.prunable
            ? t("wt.missing")
            : undefined;
    return [
      {
        id: "open",
        label: t("wt.menuOpen"),
        icon: "folder",
        disabled: wt.isCurrent || wt.prunable,
        onSelect: () => void switchWorktree(wt.path, props.scope.repoId),
      },
      {
        id: "new-from",
        label: t("wt.menuNewFrom"),
        icon: "folderPlus",
        disabled: !wt.head,
        onSelect: () =>
          openDialog({
            kind: "addWorktree",
            repoId: props.scope.repoId,
            branch: wt.branch || wt.head.slice(0, 7),
            fromRemote: false,
          }),
      },
      {
        id: "reveal",
        label: t("ctx.revealExplorer"),
        icon: "external",
        separatorBefore: true,
        disabled: wt.prunable,
        onSelect: () => GitCrest.revealInFolder(wt.path),
      },
      {
        id: "copy-path",
        label: t("ctx.copyPath"),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(wt.path);
          pushNotice("info", uiText("已复制路径", "Copied path"), wt.path);
        },
      },
      {
        id: "remove",
        label: t("wt.menuRemove"),
        icon: "close",
        danger: true,
        separatorBefore: true,
        disabled: Boolean(removeBlocked),
        hint: removeBlocked,
        onSelect: () =>
          openDialog({
            kind: "removeWorktree",
            repoId: props.scope.repoId,
            path: wt.path,
            branch: wt.branch,
            isDirty: wt.isDirty,
          }),
      },
    ];
  }

  function openBranchContextMenu(branch: BranchDto, event?: PointerPositionEvent) {
    const pt = eventMenuPoint(event, 220, 220);
    openFloatingContextMenu({
      x: pt.x,
      y: pt.y,
      width: 236,
      items: branchMenuItems(branch),
    });
  }

  function openWorktreeContextMenu(wt: WorktreeDto, event?: PointerPositionEvent) {
    const pt = eventMenuPoint(event, 220, 420);
    openFloatingContextMenu({
      x: pt.x,
      y: pt.y,
      width: 236,
      items: worktreeMenuItems(wt),
    });
  }

  function openBranchesHeaderMenu(event?: PointerPositionEvent) {
    const pt = eventMenuPoint(event, 180, 110);
    openFloatingContextMenu({
      x: pt.x,
      y: pt.y,
      width: 204,
      items: [
        {
          id: "create-branch",
          label: uiText("新建分支…", "Create branch…"),
          icon: "branch",
          onSelect: () => openDialog({ kind: "createBranch", repoId: props.scope.repoId }),
        },
        {
          id: "refresh-branches",
          label: uiText("刷新分支列表", "Refresh branches"),
          icon: "refresh",
          onSelect: () => void props.scope.refreshBranches(),
        },
      ],
    });
  }

  return (
    <View
      class={`flex-1 min-h-0 min-w-0 ${palette().surface} flex-col`}
    >
      {/* 36px Side Panel Header (clean title + monospace count; right-click to create branch) */}
      <View
        onContextMenu={(event?: PointerPositionEvent) => openBranchesHeaderMenu(event)}
        class="h-[36px] flex-row items-center justify-between px-3 gap-1.5 min-w-0"
      >
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
          <Text class={`text-[13px] font-semibold truncate ${palette().text}`}>
            {() => t("nav.branches")}
          </Text>
          <Text class={`text-[12px] font-mono shrink-0 ${palette().textMuted}`}>
            {() => String(props.scope.branches().length)}
          </Text>
        </View>
      </View>

      {/* Compact Filter Field (`.sidePanelFilter`) */}
      <View class="px-2.5 pb-2">
        <SearchField
          size="xs"
          placeholder={() => t("bs.filterPlaceholder")}
          value={() => filter()}
          onChange={(value) => filter.set(value)}
        />
      </View>

      {/* Scrollable Sections */}
      <Scroll smoothWheel class="flex-1 min-h-0 px-2 pb-3">
        {/* All Branches Reset Row */}
        <View
          onPress={() => {
            props.scope.historyBranchFilter.set("");
            void props.scope.loadHistory(0, 100);
          }}
          class={`flex-row items-center justify-between min-h-[28px] px-2 ${palette().radiusControl} cursor-pointer mb-1.5 ${
            props.scope.historyBranchFilter() === ""
              ? palette().accentSoftBg
              : palette().hoverSoft
          }`}
        >
          <View class="flex-row items-center gap-1.5">
            <Icon
              name="history"
              size={13}
              tone={() => (props.scope.historyBranchFilter() === "" ? "accentStrong" : "muted")}
            />
            <Text
              class={`text-[13px] ${
                props.scope.historyBranchFilter() === ""
                  ? `font-semibold ${palette().text}`
                  : palette().textSecondary
              }`}
            >
              {() => uiText("全部分支", "All branches")}
            </Text>
          </View>
        </View>

        {/* Local Branches Group */}
        <View
          onPress={() => localOpen.set(!localOpen())}
          onContextMenu={(event?: PointerPositionEvent) => openBranchesHeaderMenu(event)}
          class={`flex-row items-center justify-between min-h-[26px] px-1.5 rounded-[4px] cursor-pointer ${palette().hoverSurface}`}
        >
          <View class="flex-row items-center gap-1.5">
            <Icon
              name={() => (localOpen() || filter().trim() ? "chevronDown" : "chevronRight")}
              size={12}
              tone="muted"
            />
            <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
              {() => t("bs.local")}
            </Text>
          </View>
          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
            {() => String(localBranches().length)}
          </Text>
        </View>

        {() =>
          localOpen() || filter().trim()
            ? localBranches().slice(0, 150).map((branch) => {
                const isSelected = () => props.scope.historyBranchFilter() === branch.name;
                return (
                  <View
                    onContextMenu={(event?: PointerPositionEvent) => openBranchContextMenu(branch, event)}
                    class={`flex-row items-center justify-between min-h-[28px] ml-2.5 pl-2 pr-1 ${palette().radiusControl} gap-1 cursor-pointer ${
                      isSelected()
                        ? palette().accentSoftBg
                        : branch.isCurrent
                          ? palette().surfaceSoft
                          : palette().hoverSoft
                    }`}
                  >
                    <View
                      onPress={() => {
                        props.scope.historyBranchFilter.set(branch.name);
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden"
                    >
                      <Icon
                        name="branch"
                        size={13}
                        tone={branch.isCurrent ? "accentStrong" : "muted"}
                      />
                      <Text
                        class={`text-[13px] flex-1 min-w-0 truncate ${
                          branch.isCurrent
                            ? `font-semibold ${palette().text}`
                            : isSelected()
                              ? palette().text
                              : palette().textSecondary
                        }`}
                      >
                        {branch.name}
                      </Text>
                    </View>

                    <View class="flex-row items-center gap-1 shrink-0">
                      {branch.isCurrent ? (
                        <View class={`px-1.5 py-[1px] rounded-[4px] ${palette().accentSoftBg}`}>
                          <Text class={`text-[12px] leading-tight font-semibold ${palette().accentStrongText}`}>
                            HEAD
                          </Text>
                        </View>
                      ) : null}
                      {branch.ahead > 0 ? (
                        <Text class={`text-[12px] font-mono ${palette().accentStrongText}`}>
                          ↑{branch.ahead}
                        </Text>
                      ) : null}
                      {branch.behind > 0 ? (
                        <Text class={`text-[12px] font-mono ${palette().warningText}`}>
                          ↓{branch.behind}
                        </Text>
                      ) : null}
                      <View
                        onPress={() =>
                          void props.scope.toggleBranchFavorite(branch.fullName, !branch.isFavorite)
                        }
                        class={`w-[20px] h-[20px] items-center justify-center rounded-[4px] ${
                          branch.isFavorite ? "opacity-100" : "opacity-35 hover:opacity-100"
                        } ${palette().hoverSurface}`}
                      >
                        <Icon
                          name={branch.isFavorite ? "starFilled" : "star"}
                          size={12}
                          tone={branch.isFavorite ? "warning" : "muted"}
                        />
                      </View>
                      <View
                        onPress={(event?: PointerPositionEvent) => openBranchContextMenu(branch, event)}
                        class={`w-[20px] h-[20px] items-center justify-center rounded-[4px] opacity-40 hover:opacity-100 ${palette().hoverSurface}`}
                      >
                        <Icon name="more" size={12} tone="muted" />
                      </View>
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Remote Branches Group */}
        <View
          onPress={() => remoteOpen.set(!remoteOpen())}
          class={`flex-row items-center justify-between min-h-[26px] px-1.5 mt-2.5 pt-2 border-t cursor-pointer ${palette().border} ${palette().hoverSurface}`}
        >
          <View class="flex-row items-center gap-1.5">
            <Icon
              name={() => (remoteOpen() || filter().trim() ? "chevronDown" : "chevronRight")}
              size={12}
              tone="muted"
            />
            <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
              {() => t("bs.remote")}
            </Text>
          </View>
          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
            {() => String(remoteBranches().length)}
          </Text>
        </View>

        {() =>
          remoteOpen() || filter().trim()
            ? remoteBranches().slice(0, 150).map((branch) => {
                const isSelected = () => props.scope.historyBranchFilter() === branch.name;
                const slash = branch.name.indexOf("/");
                return (
                  <View
                    onContextMenu={(event?: PointerPositionEvent) => openBranchContextMenu(branch, event)}
                    class={`flex-row items-center justify-between min-h-[28px] ml-2.5 pl-2 pr-1 ${palette().radiusControl} gap-1 cursor-pointer ${
                      isSelected()
                        ? palette().accentSoftBg
                        : palette().hoverSoft
                    }`}
                  >
                    <View
                      onPress={() => {
                        props.scope.historyBranchFilter.set(branch.name);
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden"
                    >
                      <Icon name="cloud" size={13} tone="muted" />
                      <View class="flex-row items-center flex-1 min-w-0 overflow-hidden">
                        {slash > 0 ? (
                          <Text class={`text-[13px] shrink-0 ${palette().textMuted}`}>
                            {branch.name.slice(0, slash + 1)}
                          </Text>
                        ) : null}
                        <Text class={`text-[13px] flex-1 min-w-0 truncate ${palette().textSecondary}`}>
                          {slash > 0 ? branch.name.slice(slash + 1) : branch.name}
                        </Text>
                      </View>
                    </View>
                    <View
                      onPress={(event?: PointerPositionEvent) => openBranchContextMenu(branch, event)}
                      class={`w-[20px] h-[20px] shrink-0 items-center justify-center rounded-[4px] opacity-40 hover:opacity-100 ${palette().hoverSurface}`}
                    >
                      <Icon name="more" size={12} tone="muted" />
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Tags Section */}
        <View
          onPress={() => tagsOpen.set(!tagsOpen())}
          class={`flex-row items-center justify-between min-h-[26px] mt-2.5 pt-2 px-1.5 border-t cursor-pointer ${palette().border} ${palette().hoverSurface}`}
        >
          <View class="flex-row items-center gap-1.5 flex-1">
            <Icon name={() => (tagsOpen() ? "chevronDown" : "chevronRight")} size={12} tone="muted" />
            <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
              {() => uiText("标签", "Tags")}
            </Text>
          </View>
          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
            {() => String(props.scope.tags().length)}
          </Text>
        </View>

        {() =>
          tagsOpen()
            ? props.scope.tags().slice(0, 80).map((tag: TagDto) => {
                const openTagMenu = (event?: PointerPositionEvent) => {
                  const pt = eventMenuPoint(event, 260, 320);
                  const items: MenuActionItem[] = [
                    {
                      id: "tag-inspect",
                      label: uiText("查看对应提交", "Inspect commit"),
                      icon: "commit",
                      onSelect: () => void props.scope.inspectCommit(tag.targetOid),
                    },
                    {
                      id: "tag-copy",
                      label: uiText("复制标签名", "Copy tag name"),
                      icon: "copy",
                      onSelect: () => {
                        GitCrest.copyToClipboard(tag.name);
                        pushNotice("info", uiText("已复制标签名", "Copied tag name"), tag.name);
                      },
                    },
                    {
                      id: "tag-push",
                      label: uiText("推送标签到远端", "Push tag to remote"),
                      icon: "upload",
                      separatorBefore: true,
                      onSelect: async () => {
                        try {
                          const remotes = await GitCrest.listRemotes(props.scope.repoId);
                          const remoteName = remotes.defaultRemote || remotes.remotes[0]?.name || "";
                          if (!remoteName) {
                            pushNotice("info", uiText("尚未配置远程仓库", "No remotes configured"));
                            openDialog({ kind: "remotes", repoId: props.scope.repoId });
                            return;
                          }
                          const task = await GitCrest.pushTag(props.scope.repoId, remoteName, tag.name);
                          upsertTask(task);
                          pushNotice(
                            "info",
                            uiText("正在推送标签", "Pushing tag"),
                            `${tag.name} -> ${remoteName}`,
                          );
                        } catch (err) {
                          pushNotice(
                            "error",
                            uiText("推送标签失败", "Push tag failed"),
                            formatCoreError(err),
                          );
                        }
                      },
                    },
                    {
                      id: "tag-delete-remote",
                      label: uiText("删除远端标签…", "Delete remote tag…"),
                      icon: "cloud",
                      danger: true,
                      onSelect: async () => {
                        try {
                          const remotes = await GitCrest.listRemotes(props.scope.repoId);
                          const remoteName = remotes.defaultRemote || remotes.remotes[0]?.name || "";
                          if (!remoteName) {
                            pushNotice("info", uiText("尚未配置远程仓库", "No remotes configured"));
                            openDialog({ kind: "remotes", repoId: props.scope.repoId });
                            return;
                          }
                          const preview = await GitCrest.previewRemoteTag(
                            props.scope.repoId,
                            remoteName,
                            tag.name,
                          );
                          if (!preview.remoteOid) {
                            pushNotice(
                              "info",
                              uiText(`远端 ${remoteName} 不存在标签 ${tag.name}`, `Tag ${tag.name} not found on ${remoteName}`),
                            );
                            return;
                          }
                          openDialog({
                            kind: "confirmAction",
                            title: uiText(
                              `删除远端标签「${remoteName}/${tag.name}」`,
                              `Delete remote tag "${remoteName}/${tag.name}"`,
                            ),
                            subtitle: uiText(
                              "此操作将永久删除远端服务器上的标签引用，不会删除本地标签。",
                              "Permanently removes this tag from the remote server without deleting the local tag.",
                            ),
                            detail: preview.remoteOid.slice(0, 12),
                            confirmLabel: uiText("确认删除远端标签", "Delete Remote Tag"),
                            danger: true,
                            onConfirm: async () => {
                              const task = await GitCrest.deleteRemoteTag(
                                props.scope.repoId,
                                remoteName,
                                tag.name,
                                preview.remoteOid,
                              );
                              upsertTask(task);
                              pushNotice(
                                "info",
                                uiText("已提交删除远端标签任务", "Delete remote tag queued"),
                                `${remoteName}/${tag.name}`,
                              );
                            },
                          });
                        } catch (err) {
                          pushNotice(
                            "error",
                            uiText("读取远端标签失败", "Failed to inspect remote tag"),
                            formatCoreError(err),
                          );
                        }
                      },
                    },
                    {
                      id: "tag-delete",
                      label: uiText("删除本地标签…", "Delete local tag…"),
                      icon: "trash",
                      danger: true,
                      separatorBefore: true,
                      onSelect: () =>
                        openDialog({
                          kind: "confirmAction",
                          title: uiText(`删除本地标签「${tag.name}」`, `Delete local tag "${tag.name}"`),
                          subtitle: uiText(
                            "仅移除本地标签，不会删除远端服务器上的同名标签。",
                            "Deletes the local tag only without affecting remote tags.",
                          ),
                          detail: tag.shortOid,
                          confirmLabel: uiText("确认删除", "Delete Tag"),
                          danger: true,
                          onConfirm: async () => {
                            try {
                              await GitCrest.deleteTag(props.scope.repoId, tag.name, tag.targetOid);
                              pushNotice("info", uiText("已删除本地标签", "Deleted local tag"), tag.name);
                              void props.scope.refreshTags();
                            } catch (err) {
                              pushNotice("error", uiText("删除标签失败", "Delete tag failed"), formatCoreError(err));
                            }
                          },
                        }),
                    },
                  ];
                  openFloatingContextMenu({ x: pt.x, y: pt.y, width: 220, items });
                };
                return (
                  <View
                    onPress={() => void props.scope.inspectCommit(tag.targetOid)}
                    onContextMenu={(event?: PointerPositionEvent) => openTagMenu(event)}
                    class={`flex-row items-center justify-between min-h-[28px] ml-2.5 pl-2 pr-1 ${palette().radiusControl} cursor-pointer ${palette().hoverSoft}`}
                  >
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                      <Icon name="tag" size={12} tone="warning" />
                      <Text class={`text-[13px] flex-1 min-w-0 truncate ${palette().text}`}>{tag.name}</Text>
                    </View>
                    <View class="flex-row items-center gap-1 shrink-0">
                      <Text class={`text-[12px] font-mono ${palette().textMuted}`}>{tag.shortOid}</Text>
                      <View class="opacity-45 hover:opacity-100">
                        <IconButton
                          svgIcon="more"
                          iconSize={12}
                          size="xs"
                          tooltip={() => uiText("更多标签操作", "More tag actions")}
                          onPress={(event?: PointerPositionEvent) => openTagMenu(event)}
                        />
                      </View>
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Worktrees Section */}
        <View
          class={`flex-row items-center justify-between min-h-[26px] mt-2.5 pt-2 px-1.5 border-t ${palette().border}`}
        >
          <View
            onPress={() => worktreesOpen.set(!worktreesOpen())}
            class="flex-row items-center gap-1.5 flex-1 cursor-pointer"
          >
            <Icon
              name={() => (worktreesOpen() ? "chevronDown" : "chevronRight")}
              size={12}
              tone="muted"
            />
            <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
              {() => uiText("工作树", "Worktrees")}
            </Text>
          </View>
          <View class="flex-row items-center gap-1">
            <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
              {() => String(props.scope.worktrees().length)}
            </Text>
            <IconButton
              svgIcon="refresh"
              iconSize={12}
              size="xs"
              tooltip={() => uiText("清理已失效工作树记录 (Prune)", "Prune stale worktrees")}
              onPress={async () => {
                try {
                  const task = await GitCrest.pruneWorktrees(props.scope.repoId);
                  upsertTask(task);
                  const done = await waitForTaskCompletion(task.taskId);
                  void props.scope.refreshWorktrees();
                  if (done?.status === "succeeded") {
                    pushNotice("success", uiText("已清理失效工作树元数据", "Pruned stale worktrees"));
                  } else {
                    pushNotice(
                      "error",
                      uiText("清理工作树元数据失败", "Prune worktrees failed"),
                      done?.message || undefined,
                    );
                  }
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
            <IconButton
              svgIcon="plus"
              iconSize={12}
              size="xs"
              tooltip={() => uiText("新建工作树", "Add worktree")}
              onPress={() => openDialog({ kind: "addWorktree", repoId: props.scope.repoId })}
            />
          </View>
        </View>

        {() =>
          worktreesOpen()
            ? props.scope.worktrees().map((wt) => {
                const wtName = wt.path.split(/[\\/]/).filter(Boolean).pop() || wt.path;
                const branchLabel = wt.prunable
                  ? t("wt.missing")
                  : wt.branch || (wt.detached ? t("wt.detached", { oid: wt.head.slice(0, 7) }) : wtName);
                return (
                  <View
                    onContextMenu={(event?: PointerPositionEvent) => openWorktreeContextMenu(wt, event)}
                    class={`flex-row items-center justify-between ml-2.5 pl-2 pr-1 py-1.5 ${palette().radiusControl} gap-1 ${
                      wt.isCurrent ? palette().accentSoftBg : palette().hoverSoft
                    }`}
                  >
                    <View
                      onPress={() => {
                        if (!wt.isCurrent && !wt.prunable) void switchWorktree(wt.path, props.scope.repoId);
                      }}
                      class={`flex-col flex-1 min-w-0 ${wt.prunable ? "opacity-55" : "cursor-pointer"}`}
                    >
                      <View class="flex-row items-center gap-1.5 min-w-0 overflow-hidden">
                        <Icon
                          name={wt.isCurrent ? "check" : "folder"}
                          size={12}
                          tone={wt.isCurrent ? "accentStrong" : "muted"}
                        />
                        <Text
                          class={`text-[13px] flex-1 min-w-0 truncate ${
                            wt.isCurrent ? `font-semibold ${palette().text}` : palette().textSecondary
                          }`}
                        >
                          {branchLabel}
                        </Text>
                        {wt.isCurrent ? (
                          <Badge label={() => t("wt.openLabel")} tone="accent" />
                        ) : null}
                        {wt.isDirty && !wt.isCurrent ? (
                          <Badge label={() => uiText("有改动", "dirty")} tone="warning" />
                        ) : null}
                        {wt.locked ? <Icon name="lock" size={11} tone="muted" /> : null}
                      </View>
                      <Text class={`text-[12px] truncate pl-4 ${palette().textMuted}`}>
                        {wtName}
                      </Text>
                    </View>
                    <View class="shrink-0 opacity-45 hover:opacity-100">
                      <IconButton
                        svgIcon="more"
                        iconSize={12}
                        size="xs"
                        tooltip={() => uiText("工作树操作", "Worktree actions")}
                        onPress={(event?: PointerPositionEvent) => openWorktreeContextMenu(wt, event)}
                      />
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Submodules & Remotes Section */}
        <View
          class={`flex-row items-center justify-between min-h-[26px] mt-2.5 pt-2 px-1.5 border-t ${palette().border}`}
        >
          <View
            onPress={() => submodulesOpen.set(!submodulesOpen())}
            class="flex-row items-center gap-1.5 flex-1 cursor-pointer"
          >
            <Icon
              name={() => (submodulesOpen() ? "chevronDown" : "chevronRight")}
              size={12}
              tone="muted"
            />
            <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
              {() => uiText("子模块", "Submodules")}
            </Text>
          </View>
          <View class="flex-row items-center gap-1">
            <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
              {() => String(props.scope.submodules().length)}
            </Text>
            <Button
              label={() => uiText("管理", "Manage")}
              size="xs"
              variant="ghost"
              onPress={() => openDialog({ kind: "submodules", repoId: props.scope.repoId })}
            />
          </View>
        </View>

        {() =>
          submodulesOpen()
            ? props.scope.submodules().map((sub) => (
                <View class="flex-row items-center justify-between gap-1.5 ml-2.5 pl-2 pr-1 py-1 rounded-[4px] min-w-0">
                  <Text class={`text-[12px] flex-1 min-w-0 truncate ${palette().text}`}>{sub.path}</Text>
                  <Badge
                    label={sub.state}
                    tone={
                      sub.state === "upToDate"
                        ? "success"
                        : sub.state === "conflicted"
                          ? "danger"
                          : "warning"
                    }
                  />
                </View>
              ))
            : null
        }

        {/* Remotes quick trigger */}
        <View class={`mt-2.5 pt-2 px-1.5 border-t ${palette().border} flex-row items-center justify-between`}>
          <Text class={`text-[12px] font-semibold uppercase tracking-wide ${palette().textMuted}`}>
            {() => uiText("远程仓库", "Remotes")}
          </Text>
          <Button
            label={() => uiText("管理…", "Manage…")}
            size="xs"
            variant="ghost"
            onPress={() => openDialog({ kind: "remotes", repoId: props.scope.repoId })}
          />
        </View>
      </Scroll>
    </View>
  );
}
