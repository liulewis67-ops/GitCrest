// Anchored Branch Switcher & Worktree Switcher dropdown panels faithfully restored from v0.1.13
// (`src/features/branches/ui/BranchSwitcherDialog.tsx` & `WorktreeSwitcher.tsx`),
// rendered at window root (`z-50`) so they float cleanly above native GPUI views.

import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type BranchDto, type WorktreeDto } from "../../api/native";
import { Badge, Button, Icon, IconButton, type MenuActionItem } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  closeToolbarPicker,
  eventMenuPoint,
  getOrCreateRepoScope,
  openDialog,
  openFloatingContextMenu,
  pushNotice,
  refreshCatalog,
  switchWorktree,
  toolbarPicker,
  upsertTask,
  waitForTaskCompletion,
  windowBounds,
  type PointerPositionEvent,
} from "../../stores";
import { palette } from "../../theme/tokens";

function leafName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

function worktreeRemoveReason(wt: WorktreeDto): string | undefined {
  if (wt.isMain) return t("rw.isMain");
  if (wt.isCurrent) return t("rw.isCurrent");
  if (wt.locked) return t("rw.isLocked");
  if (wt.prunable) return t("wt.missing");
  return undefined;
}

function BranchPickerPanel(props: { repoId: string }) {
  const scope = getOrCreateRepoScope(props.repoId);
  const filter = scope.branchPickerFilter;
  const selected = signal<Record<string, boolean>>({});
  const busy = signal(false);

  const allBranches = computed(() =>
    scope
      .branches()
      .filter((b: BranchDto) => !(b.kind === "remote" && b.fullName.endsWith("/HEAD")))
      .sort((a: BranchDto, b: BranchDto) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
  );

  const trackedBy = computed(() => {
    const map = new Map<string, string>();
    for (const b of allBranches()) {
      if (b.kind === "local" && b.upstream) {
        map.set(b.upstream, b.name);
      }
    }
    return map;
  });

  const filtered = computed(() => {
    const qLower = filter().trim().toLowerCase();
    const list = allBranches();
    if (!qLower) return list;
    return list.filter(
      (b: BranchDto) =>
        b.name.toLowerCase().includes(qLower) || b.fullName.toLowerCase().includes(qLower),
    );
  });

  const localBranches = computed(() =>
    filtered().filter((b: BranchDto) => b.kind === "local"),
  );
  const remoteBranches = computed(() =>
    filtered().filter((b: BranchDto) => b.kind === "remote"),
  );
  const exactLocalExists = computed(() => {
    const q = filter().trim();
    return q.length > 0 && allBranches().some((b: BranchDto) => b.kind === "local" && b.name === q);
  });

  const selectedList = computed(() => {
    const map = selected();
    return allBranches().filter((b: BranchDto) => map[b.fullName]);
  });

  const currentLabel = computed(() => {
    const current = scope.branches().find((b: BranchDto) => b.isCurrent);
    if (current) return current.name;
    const repo = activeRepository();
    return repo?.detached
      ? t("bs.detached", { oid: repo.head ? repo.head.slice(0, 7) : "" })
      : repo?.branch || t("bs.unborn");
  });

  const toggleSelect = (fullName: string) => {
    const cur = selected();
    selected.set({ ...cur, [fullName]: !cur[fullName] });
  };

  const selectAllVisible = () => {
    const next: Record<string, boolean> = {};
    for (const b of filtered()) next[b.fullName] = true;
    selected.set(next);
  };

  async function quickCreateBranch(checkout: boolean) {
    const q = filter().trim();
    if (!q || busy()) return;
    busy.set(true);
    try {
      const task = await GitCrest.createBranch(props.repoId, q, checkout, "");
      upsertTask(task);
      closeToolbarPicker();
      const finished = await waitForTaskCompletion(task.taskId);
      if (finished && finished.status !== "succeeded") {
        pushNotice(
          "error",
          uiText("创建分支失败", "Create branch failed"),
          finished.message || undefined,
        );
        return;
      }
      pushNotice(
        "success",
        checkout
          ? uiText(`已创建并切换到分支 ${q}`, `Created and switched to ${q}`)
          : uiText(`已创建分支 ${q}`, `Created branch ${q}`),
      );
      void scope.refreshBranches();
      void refreshCatalog();
      void scope.refreshWorktrees();
      if (checkout) {
        void scope.refreshStatus(true);
        if (scope.mode() === "history") {
          void scope.loadHistory(0, 100);
        }
      }
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    } finally {
      busy.set(false);
    }
  }

  function batchDeleteSelected() {
    const deletable = selectedList().filter(
      (b: BranchDto) => b.kind === "local" && !b.isCurrent && !b.worktreePath,
    );
    if (deletable.length === 0) {
      pushNotice(
        "warning",
        uiText("所选分支中无可删除的本地分支", "No deletable local branches selected"),
      );
      return;
    }
    openDialog({
      kind: "confirmAction",
      title: uiText(`删除 ${deletable.length} 个本地分支`, `Delete ${deletable.length} local branch(es)`),
      subtitle: uiText(
        "请确认要删除的本地分支列表（受保护、当前或已被工作树占用的分支已自动排除）。",
        "Review the exact local branches to delete (current or occupied branches are excluded).",
      ),
      targets: deletable.map((b: BranchDto) => b.name),
      confirmLabel: uiText("确认删除", "Delete Branches"),
      danger: true,
      onConfirm: async () => {
        busy.set(true);
        try {
          for (const b of deletable) {
            await scope.deleteBranch(b.name, false);
          }
          selected.set({});
          pushNotice(
            "success",
            uiText(
              `已删除 ${deletable.length} 个本地分支`,
              `Deleted ${deletable.length} local branch(es)`,
            ),
          );
        } finally {
          busy.set(false);
        }
      },
    });
  }

  async function batchToggleFavorite(targets: readonly BranchDto[], favorite: boolean) {
    const locals = targets.filter((b: BranchDto) => b.kind === "local");
    if (locals.length === 0 || busy()) return;
    busy.set(true);
    try {
      for (const b of locals) {
        if (b.isFavorite !== favorite) {
          await scope.toggleBranchFavorite(b.fullName, favorite);
        }
      }
      pushNotice(
        "info",
        favorite
          ? uiText(`已置顶收藏 ${locals.length} 个分支`, `Pinned ${locals.length} branch(es)`)
          : uiText(`已取消收藏 ${locals.length} 个分支`, `Unpinned ${locals.length} branch(es)`),
      );
    } finally {
      busy.set(false);
    }
  }

  function batchBranchMenuItems(targets: readonly BranchDto[]): MenuActionItem[] {
    const localTargets = targets.filter((b: BranchDto) => b.kind === "local");
    const deletable = localTargets.filter((b: BranchDto) => !b.isCurrent && !b.worktreePath);
    const shouldPin = localTargets.some((b: BranchDto) => !b.isFavorite);
    const items: MenuActionItem[] = [
      {
        id: "batch-copy",
        label: `${t("picker.copy")} (${targets.length})`,
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(targets.map((b: BranchDto) => b.name).join("\n"));
          pushNotice("info", uiText("已复制所选分支名", "Copied branch names"));
        },
      },
    ];
    if (localTargets.length > 0) {
      items.push({
        id: "batch-favorite",
        label: shouldPin
          ? uiText(`置顶收藏所选分支 (${localTargets.length})`, `Pin selected branches (${localTargets.length})`)
          : uiText(`取消收藏所选分支 (${localTargets.length})`, `Unpin selected branches (${localTargets.length})`),
        icon: shouldPin ? "star" : "starFilled",
        disabled: busy(),
        onSelect: () => void batchToggleFavorite(localTargets, shouldPin),
      });
    }
    items.push(
      {
        id: "batch-delete",
        label:
          deletable.length > 0
            ? `${t("picker.delete")} (${deletable.length})`
            : t("picker.delete"),
        icon: "close",
        danger: true,
        separatorBefore: true,
        disabled: busy() || deletable.length === 0,
        hint:
          deletable.length === 0
            ? uiText(
                "当前分支、远程分支或被工作树占用的分支无法批量删除",
                "Current, remote, or worktree-occupied branches cannot be batch deleted",
              )
            : undefined,
        onSelect: () => void batchDeleteSelected(),
      },
      {
        id: "batch-clear",
        label: t("picker.clear"),
        separatorBefore: true,
        onSelect: () => selected.set({}),
      },
    );
    return items;
  }

  function branchMenuItems(branch: BranchDto): MenuActionItem[] {
    const isRemote = branch.kind === "remote";
    const items: MenuActionItem[] = [
      {
        id: "switch",
        label: isRemote
          ? uiText("检出为本地跟踪分支", "Checkout tracking local branch")
          : uiText("切换到此分支", "Switch to branch"),
        icon: "branch",
        disabled: branch.isCurrent || Boolean(branch.worktreePath),
        onSelect: () => {
          closeToolbarPicker();
          void scope.switchBranch(branch.name, isRemote, false);
        },
      },
      {
        id: "create-from",
        label: uiText("基于此分支新建分支…", "Create branch from here…"),
        icon: "plus",
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "createBranch",
            repoId: props.repoId,
            startPoint: branch.name,
          });
        },
      },
      {
        id: "worktree",
        label: uiText("为此分支创建工作树…", "Add worktree for branch…"),
        icon: "folderPlus",
        disabled: Boolean(branch.worktreePath),
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "addWorktree",
            repoId: props.repoId,
            branch: branch.name,
            fromRemote: isRemote,
          });
        },
      },
      {
        id: "merge",
        label: uiText("合并到当前分支", "Merge into current branch"),
        icon: "merge",
        separatorBefore: true,
        disabled: branch.isCurrent || !branch.oid,
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "workflow",
            repoId: props.repoId,
            action: "merge",
            targetOid: branch.oid,
          });
        },
      },
      {
        id: "compare",
        label: uiText("与 HEAD 对比…", "Compare with HEAD…"),
        icon: "changes",
        disabled: branch.isCurrent,
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "compare",
            repoId: props.repoId,
            base: branch.name,
            head: "HEAD",
          });
        },
      },
      {
        id: "history",
        label: uiText("在历史中查看此分支", "Show branch history"),
        icon: "history",
        onSelect: () => {
          closeToolbarPicker();
          scope.historyBranchFilter.set(branch.name);
          scope.mode.set("history");
          void scope.loadHistory(0, 100);
        },
      },
      {
        id: "favorite",
        label: branch.isFavorite
          ? uiText("取消收藏", "Remove from favorites")
          : uiText("置顶收藏", "Pin as favorite"),
        icon: branch.isFavorite ? "starFilled" : "star",
        separatorBefore: true,
        onSelect: () => void scope.toggleBranchFavorite(branch.fullName, !branch.isFavorite),
      },
      {
        id: "copy",
        label: uiText("复制分支名", "Copy branch name"),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(branch.name);
          pushNotice("info", uiText("已复制分支名", "Copied branch name"), branch.name);
        },
      },
    ];
    if (!isRemote) {
      items.push(
        {
          id: "rename",
          label: uiText("重命名分支…", "Rename branch…"),
          icon: "edit",
          disabled: Boolean(branch.worktreePath && !branch.isCurrent),
          onSelect: () => {
            closeToolbarPicker();
            openDialog({
              kind: "renameBranch",
              repoId: props.repoId,
              currentName: branch.name,
            });
          },
        },
        {
          id: "delete",
          label: uiText("删除本地分支…", "Delete local branch…"),
          icon: "close",
          danger: true,
          separatorBefore: true,
          disabled: branch.isCurrent || Boolean(branch.worktreePath),
          hint: branch.worktreePath ? t("br.removeWorktreeFirst") : undefined,
          onSelect: () => {
            closeToolbarPicker();
            openDialog({
              kind: "confirmAction",
              title: uiText(`删除本地分支 ${branch.name}`, `Delete local branch ${branch.name}`),
              subtitle: uiText(
                "仅安全删除已合并的本地分支，不会影响远端分支。",
                "Deletes the local branch safely without affecting remote tracking branches.",
              ),
              confirmLabel: uiText("确认删除", "Delete Branch"),
              danger: true,
              onConfirm: () => scope.deleteBranch(branch.name, false),
            });
          },
        },
      );
    } else {
      items.push({
        id: "delete-remote",
        label: uiText("删除远端分支…", "Delete remote branch…"),
        icon: "trash",
        danger: true,
        separatorBefore: true,
        onSelect: async () => {
          closeToolbarPicker();
          const slash = branch.name.indexOf("/");
          if (slash <= 0) return;
          const remoteName = branch.name.slice(0, slash);
          const remoteBranch = branch.name.slice(slash + 1);
          try {
            const preview = await GitCrest.previewRemoteBranchDelete(
              props.repoId,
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
                  props.repoId,
                  preview.remoteName,
                  preview.remoteBranch,
                  preview.expectedRemoteOid,
                  preview.previewRevision,
                  true,
                );
                upsertTask(task);
                pushNotice(
                  "info",
                  uiText("正在删除远端分支…", "Deleting remote branch…"),
                  `${preview.remoteName}/${preview.remoteBranch}`,
                );
              },
            });
          } catch (err) {
            pushNotice("error", formatCoreError(err));
          }
        },
      });
    }
    return items;
  }

  function renderBranchRow(branch: BranchDto) {
    const p = palette();
    const isRemote = branch.kind === "remote";
    const localTracked = isRemote ? trackedBy().get(branch.name) : undefined;
    const checked = Boolean(selected()[branch.fullName]);
    const occupiedPath = branch.worktreePath;

    const openMenuAt = (event?: PointerPositionEvent) => {
      const pt = eventMenuPoint(event, 380, 220);
      const sel = selectedList();
      const items = checked && sel.length > 0 ? batchBranchMenuItems(sel) : branchMenuItems(branch);
      openFloatingContextMenu({
        x: pt.x,
        y: pt.y,
        width: 248,
        items,
      });
    };

    return (
      <View
        onContextMenu={(event?: PointerPositionEvent) => openMenuAt(event)}
        class={`flex-row items-center justify-between gap-1.5 px-2 py-1.5 rounded-[5px] min-w-0 ${
          checked ? p.accentSoftBg : branch.isCurrent ? p.surfaceSoft : p.hoverAccentSoft
        }`}
      >
        <View
          onPress={() => toggleSelect(branch.fullName)}
          class="w-[20px] h-[20px] items-center justify-center cursor-pointer shrink-0"
        >
          <View
            class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
              checked ? `${p.accentBg} ${p.accentBorder}` : `${p.borderStrong} ${p.canvas}`
            }`}
          >
            {checked ? <Icon name="check" size={10} tone="onAccent" /> : null}
          </View>
        </View>

        <View
          onPress={() => {
            if (branch.isCurrent) {
              closeToolbarPicker();
              return;
            }
            if (occupiedPath) {
              closeToolbarPicker();
              void switchWorktree(occupiedPath, props.repoId);
              return;
            }
            closeToolbarPicker();
            void scope.switchBranch(branch.name, isRemote, false);
          }}
          class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden cursor-pointer"
        >
          <Icon
            name={isRemote ? "cloud" : branch.isCurrent ? "check" : "branch"}
            size={13}
            tone={branch.isCurrent ? "accentStrong" : "muted"}
          />
          <Text
            class={`text-[13px] truncate flex-1 min-w-0 ${
              branch.isCurrent ? `font-semibold ${p.text}` : p.textSecondary
            }`}
          >
            {branch.name}
          </Text>
          {branch.isCurrent ? (
            <View class={`shrink-0 px-1.5 py-[1px] rounded-[4px] border ${p.border} ${p.surfaceSoft}`}>
              <Text class={`text-[12px] leading-tight font-semibold ${p.textSecondary}`}>HEAD</Text>
            </View>
          ) : null}
          {!branch.isCurrent && (branch.ahead > 0 || branch.behind > 0) ? (
            <View class="flex-row items-center gap-1 shrink-0">
              {branch.ahead > 0 ? (
                <Text class={`text-[12px] font-mono ${p.accentStrongText}`}>
                  {`↑${branch.ahead}`}
                </Text>
              ) : null}
              {branch.behind > 0 ? (
                <Text class={`text-[12px] font-mono ${p.warningText}`}>
                  {`↓${branch.behind}`}
                </Text>
              ) : null}
            </View>
          ) : null}
          {isRemote ? (
            <View class={`shrink-0 max-w-[150px] px-1.5 py-0.5 rounded-[4px] ${p.surfaceSoft} overflow-hidden`}>
              <Text class={`text-[12px] truncate ${p.textMuted}`}>
                {localTracked ? t("bs.remoteTracked", { name: localTracked }) : t("bs.remoteNew")}
              </Text>
            </View>
          ) : null}
        </View>

        <View class="flex-row items-center gap-1 shrink-0">
          {occupiedPath && !branch.isCurrent ? (
            <Button
              label={() => t("bs.openWorktree")}
              size="xs"
              variant="secondary"
              onPress={() => {
                closeToolbarPicker();
                void switchWorktree(occupiedPath, props.repoId);
              }}
            />
          ) : null}
          {!isRemote ? (
            <IconButton
              svgIcon={branch.isFavorite ? "starFilled" : "star"}
              iconSize={12}
              size="xs"
              tone={branch.isFavorite ? "warning" : "muted"}
              tooltip={() =>
                branch.isFavorite
                  ? uiText("取消收藏", "Remove favorite")
                  : uiText("置顶收藏", "Pin favorite")
              }
              onPress={() => void scope.toggleBranchFavorite(branch.fullName, !branch.isFavorite)}
            />
          ) : null}
          <IconButton
            svgIcon="more"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("更多分支操作", "More branch actions")}
            onPress={(event?: PointerPositionEvent) => openMenuAt(event)}
          />
        </View>
      </View>
    );
  }

  return (
    <View
      onContextMenu={() => {}}
      style={{
        left: Math.min(120, Math.max(8, windowBounds().width - 528)),
        top: 86,
        width: Math.min(520, Math.max(300, windowBounds().width - 16)),
      }}
      class={`absolute z-50 ${palette().radiusDialog} border ${palette().borderStrong} ${palette().surfaceRaised} ${palette().shadowOverlay} flex-col overflow-hidden`}
    >
      {/* Header */}
      <View
        class={`px-3.5 py-2.5 border-b ${palette().border} ${palette().surface} flex-row items-center justify-between gap-2`}
      >
        <View class="flex-col gap-0.5 min-w-0 flex-1">
          <Text class={`text-[14px] font-semibold ${palette().text}`}>
            {() => t("bs.title")}
          </Text>
          <View class="flex-row items-center gap-1.5 min-w-0 overflow-hidden">
            <Text class={`text-[12px] shrink-0 ${palette().textMuted}`}>{() => t("bs.current")}</Text>
            <Text class={`text-[12px] font-mono font-medium flex-1 min-w-0 truncate ${palette().textSecondary}`}>
              {() => currentLabel()}
            </Text>
          </View>
        </View>
        <View class="flex-row items-center gap-1.5 shrink-0">
          <Button
            label={() => t("page.fetchAll")}
            icon="refresh"
            size="xs"
            variant="ghost"
            onPress={() => void scope.fetchRepo(true)}
          />
          <IconButton svgIcon="close" iconSize={13} size="xs" onPress={closeToolbarPicker} />
        </View>
      </View>

      {/* Search + Quick Actions / Batch Toolbar */}
      <View class={`px-3 py-2 border-b ${palette().border} flex-col gap-2`}>
        <View class="relative flex-row items-center">
          <View class="absolute left-2.5 z-10 pointer-events-none items-center justify-center">
            <Icon name="search" size={13} tone="muted" />
          </View>
          <Input
            autoFocus={true}
            class={`flex-1 h-[30px] pl-7 pr-6 ${palette().softInputClass}`}
            placeholder={t("bs.filterPlaceholder")}
            value={filter()}
            onChange={({ value }: { value: string }) => filter.set(value)}
            onSubmit={() => {
              const locals = localBranches();
              const remotes = remoteBranches();
              const q = filter().trim();
              if (locals.length > 0 && !locals[0].isCurrent) {
                const target = locals[0];
                closeToolbarPicker();
                if (target.worktreePath) {
                  void switchWorktree(target.worktreePath, props.repoId);
                } else {
                  void scope.switchBranch(target.name, false, false);
                }
              } else if (remotes.length > 0) {
                const target = remotes[0];
                closeToolbarPicker();
                void scope.switchBranch(target.name, true, false);
              } else if (q && !exactLocalExists()) {
                void quickCreateBranch(true);
              }
            }}
          />
          {() =>
            filter().length > 0 ? (
              <View
                onPress={() => filter.set("")}
                class={`absolute right-1.5 z-10 w-[18px] h-[18px] items-center justify-center rounded-full cursor-pointer ${palette().hoverSurface}`}
              >
                <Icon name="close" size={11} tone="muted" />
              </View>
            ) : null
          }
        </View>

        {() => {
          const p = palette();
          const sel = selectedList();
          const isBusy = busy();
          const locals = localBranches();
          const remotes = remoteBranches();
          const deletableCount = sel.filter(
            (b: BranchDto) => b.kind === "local" && !b.isCurrent && !b.worktreePath,
          ).length;
          return sel.length > 0 ? (
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Text class={`text-[12px] font-medium ${p.accentStrongText}`}>
                  {() => t("picker.selected", { count: sel.length })}
                </Text>
                <Button label={() => t("picker.selectAll")} size="xs" variant="ghost" onPress={selectAllVisible} />
                <Button
                  label={() => t("picker.clear")}
                  size="xs"
                  variant="ghost"
                  onPress={() => selected.set({})}
                />
              </View>
              <View class="flex-row items-center gap-1.5">
                <Button
                  label={() => uiText("复制名称", "Copy")}
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    GitCrest.copyToClipboard(sel.map((b: BranchDto) => b.name).join("\n"));
                    pushNotice("info", uiText("已复制所选分支名", "Copied branch names"));
                  }}
                />
                <Button
                  label={() => t("br.delete")}
                  size="xs"
                  variant="danger"
                  disabled={() => isBusy || deletableCount === 0}
                  onPress={() => void batchDeleteSelected()}
                />
              </View>
            </View>
          ) : (
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-1.5">
                <Button
                  label={() => t("picker.newBranch")}
                  icon="plus"
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    closeToolbarPicker();
                    openDialog({
                      kind: "createBranch",
                      repoId: props.repoId,
                      startPoint: activeRepository()?.head || "",
                    });
                  }}
                />
                <Button
                  label={() => t("picker.selectAll")}
                  size="xs"
                  variant="ghost"
                  disabled={() => filtered().length === 0}
                  onPress={selectAllVisible}
                />
              </View>
              <Text class={`text-[12px] ${p.textMuted}`}>
                {`${locals.length} / ${remotes.length}`}
              </Text>
            </View>
          );
        }}
      </View>

      {/* Scrollable Choices */}
      <Scroll smoothWheel style={{ maxHeight: 360 }} class="p-1.5">
        {() => {
          const p = palette();
          const q = filter().trim();
          const locals = localBranches();
          const remotes = remoteBranches();
          const showCreate = q.length > 0 && !exactLocalExists();

          return (
            <View class="flex-col gap-0.5">
              {/* Quick-create options when filter text doesn't match an existing local branch (v0.1.13) */}
              {showCreate ? (
                <View class={`mb-1.5 pb-1.5 border-b ${p.border} flex-col gap-1`}>
                  <View
                    onPress={() => void quickCreateBranch(true)}
                    class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[5px] cursor-pointer ${p.accentSoftBg}`}
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                      <Icon name="plus" size={13} tone="accentStrong" />
                      <Text class={`text-[12.5px] font-medium flex-1 min-w-0 truncate ${p.accentStrongText}`}>
                        {() => t("bs.createSwitch", { name: q })}
                      </Text>
                    </View>
                    <Badge label="Enter" tone="accent" />
                  </View>
                  <View
                    onPress={() => void quickCreateBranch(false)}
                    class={`flex-row items-center gap-2 px-2.5 py-1.5 rounded-[5px] min-w-0 overflow-hidden cursor-pointer ${p.hoverSoft}`}
                  >
                    <Icon name="plus" size={13} tone="muted" />
                    <Text class={`text-[12.5px] flex-1 min-w-0 truncate ${p.textSecondary}`}>
                      {() => t("bs.createStay", { name: q })}
                    </Text>
                  </View>
                  <View
                    onPress={() => {
                      closeToolbarPicker();
                      openDialog({
                        kind: "addWorktree",
                        repoId: props.repoId,
                        branch: q,
                        fromRemote: false,
                      });
                    }}
                    class={`flex-row items-center gap-2 px-2.5 py-1.5 rounded-[5px] min-w-0 overflow-hidden cursor-pointer ${p.hoverSoft}`}
                  >
                    <Icon name="folderPlus" size={13} tone="muted" />
                    <Text class={`text-[12.5px] flex-1 min-w-0 truncate ${p.textSecondary}`}>
                      {() => t("bs.createWorktree", { name: q })}
                    </Text>
                  </View>
                </View>
              ) : null}

              {locals.length > 0 ? (
                <>
                  <Text class={`text-[12px] font-semibold px-2 pt-1 pb-0.5 ${p.textMuted}`}>
                    {() => `${t("bs.localBranches")} (${locals.length})`}
                  </Text>
                  {locals.slice(0, 120).map(renderBranchRow)}
                </>
              ) : null}

              {remotes.length > 0 ? (
                <>
                  <Text class={`text-[12px] font-semibold px-2 pt-2.5 pb-0.5 ${p.textMuted}`}>
                    {() => `${t("bs.remoteBranches")} (${remotes.length})`}
                  </Text>
                  {remotes.slice(0, 120).map(renderBranchRow)}
                </>
              ) : null}

              {locals.length === 0 && remotes.length === 0 ? (
                <View class="py-6 items-center">
                  <Text class={`text-[12.5px] ${p.textMuted}`}>
                    {() => (q ? t("bs.noMatch", { name: q, query: q }) : t("bs.noOthers"))}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </Scroll>

      {/* Footer Hint */}
      <View class={`px-3 py-1.5 border-t ${palette().border} ${palette().surfaceSoft}`}>
        <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("picker.switchSingle")}</Text>
      </View>
    </View>
  );
}

function WorktreePickerPanel(props: { repoId: string }) {
  const scope = getOrCreateRepoScope(props.repoId);
  const filter = scope.worktreePickerFilter;
  const selected = signal<Record<string, boolean>>({});

  const allWorktrees = computed(() => scope.worktrees());

  const matches = computed(() => {
    const q = filter().trim().toLowerCase();
    const list = allWorktrees();
    if (!q) return list;
    return list.filter(
      (w: WorktreeDto) =>
        leafName(w.path).toLowerCase().includes(q) ||
        (w.branch || "").toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q),
    );
  });

  const mainTrees = computed(() => matches().filter((w: WorktreeDto) => w.isMain));
  const linkedTrees = computed(() => matches().filter((w: WorktreeDto) => !w.isMain));

  const selectedList = computed(() => {
    const map = selected();
    return allWorktrees().filter((w: WorktreeDto) => map[w.path]);
  });

  const toggleSelect = (path: string) => {
    const cur = selected();
    selected.set({ ...cur, [path]: !cur[path] });
  };

  const selectAllVisible = () => {
    const next: Record<string, boolean> = {};
    for (const w of matches()) next[w.path] = true;
    selected.set(next);
  };

  function batchRemoveWorktrees() {
    const removable = selectedList().filter(
      (w: WorktreeDto) => !worktreeRemoveReason(w) && !w.isDirty,
    );
    if (removable.length === 0) {
      pushNotice(
        "warning",
        uiText(
          "所选工作树中无可安全批量移除的项（主工作树、当前、锁定或有改动项需单独处理）",
          "No clean linked worktrees selected for batch removal",
        ),
      );
      return;
    }
    openDialog({
      kind: "confirmAction",
      title: uiText(`移除 ${removable.length} 个工作树`, `Remove ${removable.length} worktree(s)`),
      subtitle: uiText(
        "将移除下列干净的关联工作树目录（主工作树、当前、锁定或含未提交改动的工作树已自动保护）。",
        "The following clean linked worktrees will be removed (main, current, locked, or dirty worktrees remain protected).",
      ),
      targets: removable.map((w: WorktreeDto) => w.path),
      confirmLabel: uiText("确认移除", "Remove Worktrees"),
      danger: true,
      onConfirm: async () => {
        for (const w of removable) {
          try {
            const task = await GitCrest.removeWorktree(props.repoId, w.path, false);
            upsertTask(task);
          } catch (err) {
            pushNotice("error", formatCoreError(err));
          }
        }
        selected.set({});
        void scope.refreshWorktrees();
        pushNotice(
          "success",
          uiText(
            `已提交移除 ${removable.length} 个工作树`,
            `Removing ${removable.length} worktree(s)`,
          ),
        );
      },
    });
  }

  function batchWorktreeMenuItems(targets: readonly WorktreeDto[]): MenuActionItem[] {
    const removable = targets.filter((w: WorktreeDto) => !worktreeRemoveReason(w) && !w.isDirty);
    return [
      {
        id: "batch-copy-paths",
        label: `${t("picker.copyPaths")} (${targets.length})`,
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(targets.map((w: WorktreeDto) => w.path).join("\n"));
          pushNotice("info", uiText("已复制工作树路径", "Copied worktree paths"));
        },
      },
      {
        id: "batch-remove-worktrees",
        label:
          removable.length > 0
            ? `${t("picker.remove")} (${removable.length})`
            : t("picker.remove"),
        icon: "close",
        danger: true,
        separatorBefore: true,
        disabled: removable.length === 0,
        hint:
          removable.length === 0
            ? uiText(
                "主工作树、当前、锁定或有改动的工作树受到保护",
                "Main, current, locked, or dirty worktrees are protected",
              )
            : undefined,
        onSelect: () => void batchRemoveWorktrees(),
      },
      {
        id: "batch-clear",
        label: t("picker.clear"),
        separatorBefore: true,
        onSelect: () => selected.set({}),
      },
    ];
  }

  function wtMenuItems(wt: WorktreeDto): MenuActionItem[] {
    const blockedReason = worktreeRemoveReason(wt);
    return [
      {
        id: "open",
        label: t("wt.menuOpen"),
        icon: "folder",
        disabled: wt.isCurrent || wt.prunable,
        onSelect: () => {
          closeToolbarPicker();
          void switchWorktree(wt.path, props.repoId);
        },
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
        id: "reveal",
        label: t("ctx.revealExplorer"),
        icon: "external",
        disabled: wt.prunable,
        onSelect: () => {
          GitCrest.revealInFolder(wt.path);
        },
      },
      {
        id: "new-from",
        label: t("wt.menuNewFrom"),
        icon: "folderPlus",
        disabled: !wt.head,
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "addWorktree",
            repoId: props.repoId,
            branch: wt.branch || wt.head.slice(0, 7),
            fromRemote: false,
          });
        },
      },
      {
        id: "remove",
        label: t("wt.menuRemove"),
        icon: "close",
        danger: true,
        disabled: Boolean(blockedReason),
        hint: blockedReason,
        onSelect: () => {
          closeToolbarPicker();
          openDialog({
            kind: "removeWorktree",
            repoId: props.repoId,
            path: wt.path,
            branch: wt.branch,
            isDirty: wt.isDirty,
          });
        },
      },
    ];
  }

  function renderWorktreeRow(wt: WorktreeDto) {
    const p = palette();
    const name = leafName(wt.path);
    const branchLabel = wt.prunable
      ? t("wt.missing")
      : wt.branch || (wt.detached ? t("wt.detached", { oid: wt.head.slice(0, 7) }) : "");
    const checked = Boolean(selected()[wt.path]);

    const openMenuAt = (event?: PointerPositionEvent) => {
      const pt = eventMenuPoint(event, 340, 220);
      const sel = selectedList();
      const items = checked && sel.length > 0 ? batchWorktreeMenuItems(sel) : wtMenuItems(wt);
      openFloatingContextMenu({
        x: pt.x,
        y: pt.y,
        width: 248,
        items,
      });
    };

    return (
      <View
        onContextMenu={(event?: PointerPositionEvent) => openMenuAt(event)}
        class={`flex-row items-center justify-between gap-1.5 px-2 py-1.5 rounded-[5px] min-w-0 ${
          checked ? p.accentSoftBg : wt.isCurrent ? p.surfaceSoft : p.hoverAccentSoft
        }`}
      >
        <View
          onPress={() => toggleSelect(wt.path)}
          class="w-[20px] h-[20px] items-center justify-center cursor-pointer shrink-0"
        >
          <View
            class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
              checked ? `${p.accentBg} ${p.accentBorder}` : `${p.borderStrong} ${p.canvas}`
            }`}
          >
            {checked ? <Icon name="check" size={10} tone="onAccent" /> : null}
          </View>
        </View>

        <View
          onPress={() => {
            if (wt.prunable) return;
            closeToolbarPicker();
            if (!wt.isCurrent) void switchWorktree(wt.path, props.repoId);
          }}
          class={`flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden ${wt.prunable ? "opacity-55" : "cursor-pointer"}`}
        >
          <Icon
            name={wt.isCurrent ? "check" : "folder"}
            size={14}
            tone={wt.isCurrent ? "accentStrong" : "muted"}
          />
          <View class="flex-col flex-1 min-w-0 overflow-hidden">
            <View class="flex-row items-center gap-1.5 min-w-0 overflow-hidden">
              <Text
                class={`text-[13px] shrink min-w-0 truncate ${
                  wt.isCurrent ? `font-semibold ${p.text}` : p.textSecondary
                }`}
              >
                {name}
              </Text>
              {wt.isDirty && !wt.isCurrent ? (
                <Badge label={() => uiText("有改动", "dirty")} tone="warning" />
              ) : null}
              {wt.locked ? <Icon name="lock" size={11} tone="muted" /> : null}
            </View>
            <Text class={`text-[12px] min-w-0 truncate ${p.textMuted}`}>{wt.path}</Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1.5 shrink-0">
          {branchLabel ? (
            <View
              class={`shrink-0 max-w-[160px] px-1.5 py-0.5 rounded-[4px] border ${p.border} overflow-hidden ${
                wt.prunable ? p.dangerBg : p.surfaceSoft
              }`}
            >
              <Text
                class={`text-[12px] font-mono truncate ${
                  wt.prunable ? p.dangerText : p.textSecondary
                }`}
              >
                {branchLabel}
              </Text>
            </View>
          ) : null}
          <IconButton
            svgIcon="more"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("工作树操作", "Worktree actions")}
            onPress={(event?: PointerPositionEvent) => openMenuAt(event)}
          />
        </View>
      </View>
    );
  }

  return (
    <View
      onContextMenu={() => {}}
      style={{
        left: 12,
        top: 86,
        width: Math.min(480, Math.max(300, windowBounds().width - 24)),
      }}
      class={`absolute z-50 ${palette().radiusDialog} border ${palette().borderStrong} ${palette().surfaceRaised} ${palette().shadowOverlay} flex-col overflow-hidden`}
    >
      {/* Header */}
      <View
        class={`px-3.5 py-2.5 border-b ${palette().border} ${palette().surface} flex-row items-center justify-between gap-2`}
      >
        <View class="flex-row items-center gap-2">
          <Text class={`text-[14px] font-semibold ${palette().text}`}>
            {() => t("wt.title")}
          </Text>
          <Badge label={() => String(allWorktrees().length)} />
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            label={() => t("picker.newWorktree")}
            icon="folderPlus"
            size="xs"
            variant="secondary"
            onPress={() => {
              closeToolbarPicker();
              openDialog({ kind: "addWorktree", repoId: props.repoId });
            }}
          />
          <IconButton svgIcon="close" iconSize={13} size="xs" onPress={closeToolbarPicker} />
        </View>
      </View>

      {/* Filter + Selection Bar */}
      <View class={`px-3 py-2 border-b ${palette().border} flex-col gap-2`}>
        <View class="relative flex-row items-center">
          <View class="absolute left-2.5 z-10 pointer-events-none items-center justify-center">
            <Icon name="search" size={13} tone="muted" />
          </View>
          <Input
            autoFocus={true}
            class={`flex-1 h-[30px] pl-7 pr-6 ${palette().softInputClass}`}
            placeholder={t("wts.filter")}
            value={filter()}
            onChange={({ value }: { value: string }) => filter.set(value)}
          />
          {() =>
            filter().length > 0 ? (
              <View
                onPress={() => filter.set("")}
                class={`absolute right-1.5 z-10 w-[18px] h-[18px] items-center justify-center rounded-full cursor-pointer ${palette().hoverSurface}`}
              >
                <Icon name="close" size={11} tone="muted" />
              </View>
            ) : null
          }
        </View>

        {() => {
          const p = palette();
          const sel = selectedList();
          const removableCount = sel.filter(
            (w: WorktreeDto) => !worktreeRemoveReason(w) && !w.isDirty,
          ).length;
          return sel.length > 0 ? (
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Text class={`text-[12px] font-medium ${p.accentStrongText}`}>
                  {() => t("picker.selected", { count: sel.length })}
                </Text>
                <Button label={() => t("picker.selectAll")} size="xs" variant="ghost" onPress={selectAllVisible} />
                <Button
                  label={() => t("picker.clear")}
                  size="xs"
                  variant="ghost"
                  onPress={() => selected.set({})}
                />
              </View>
              <View class="flex-row items-center gap-1.5">
                <Button
                  label={() => t("picker.copyPaths")}
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    GitCrest.copyToClipboard(sel.map((w: WorktreeDto) => w.path).join("\n"));
                    pushNotice("info", uiText("已复制工作树路径", "Copied worktree paths"));
                  }}
                />
                <Button
                  label={() => t("wt.menuRemove")}
                  size="xs"
                  variant="danger"
                  disabled={() => removableCount === 0}
                  onPress={() => void batchRemoveWorktrees()}
                />
              </View>
            </View>
          ) : (
            <View class="flex-row items-center justify-between gap-2">
              <Button
                label={() => t("picker.selectAll")}
                size="xs"
                variant="ghost"
                disabled={() => matches().length === 0}
                onPress={selectAllVisible}
              />
              <Text class={`text-[12px] ${p.textMuted}`}>
                {`${mainTrees().length} / ${linkedTrees().length}`}
              </Text>
            </View>
          );
        }}
      </View>

      {/* Scrollable Worktree List */}
      <Scroll smoothWheel style={{ maxHeight: 360 }} class="p-1.5">
        {() => {
          const p = palette();
          const mains = mainTrees();
          const linked = linkedTrees();
          const total = matches().length;
          const q = filter().trim();

          return (
            <View class="flex-col gap-0.5">
              {mains.length > 0 ? (
                <>
                  <Text class={`text-[12px] font-semibold px-2 pt-1 pb-0.5 ${p.textMuted}`}>
                    {() => t("wts.main")}
                  </Text>
                  {mains.map(renderWorktreeRow)}
                </>
              ) : null}

              {linked.length > 0 ? (
                <>
                  <Text class={`text-[12px] font-semibold px-2 pt-2.5 pb-0.5 ${p.textMuted}`}>
                    {() => `${t("wts.linked")} (${linked.length})`}
                  </Text>
                  {linked.map(renderWorktreeRow)}
                </>
              ) : null}

              {total === 0 ? (
                <View class="py-6 items-center">
                  <Text class={`text-[12.5px] ${p.textMuted}`}>
                    {() =>
                      q
                        ? t("wts.noMatch", { query: q })
                        : uiText("暂无工作树", "No worktrees")
                    }
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </Scroll>

      {/* Footer Hint */}
      <View class={`px-3 py-1.5 border-t ${palette().border} ${palette().surfaceSoft}`}>
        <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("picker.switchSingle")}</Text>
      </View>
    </View>
  );
}

export function ToolbarPickers() {
  effect(() => {
    const picker = toolbarPicker();
    if (!picker) return;
    const scope = getOrCreateRepoScope(picker.repoId);
    if (picker.kind === "branch") {
      void scope.refreshBranches();
      void scope.refreshWorktrees();
    } else {
      void scope.refreshWorktrees();
    }
  });

  return (
    <>
      {() => {
        const picker = toolbarPicker();
        if (!picker) return null;
        return (
          <View class="absolute inset-0 z-50">
            <View
              onPress={closeToolbarPicker}
              onContextMenu={closeToolbarPicker}
              class="absolute inset-0"
            />
            {picker.kind === "branch" ? (
              <BranchPickerPanel repoId={picker.repoId} />
            ) : (
              <WorktreePickerPanel repoId={picker.repoId} />
            )}
          </View>
        );
      }}
    </>
  );
}
