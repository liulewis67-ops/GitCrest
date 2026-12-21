// History Branches Sidebar: Local & Remote branches (favorites first, sync badges, switch/filter/delete),
// linked Worktrees, Tags, and Submodules overview.

import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type BranchDto } from "../../api/native";
import { Badge, Button, ContextMenu, IconButton, type MenuActionItem } from "../../components";
import {
  openDialog,
  openRepository,
  pushNotice,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface BranchesSidebarProps {
  scope: RepoWorkspaceScope;
}

export function BranchesSidebar(props: BranchesSidebarProps) {
  const filter = signal("");
  const localOpen = signal(true);
  const remoteOpen = signal(false);
  const worktreesOpen = signal(true);
  const tagsOpen = signal(false);
  const submodulesOpen = signal(false);
  const menuBranch = signal<BranchDto | null>(null);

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
        label: "Filter Graph to This Branch",
        onSelect: () => {
          props.scope.historyBranchFilter.set(branch.name);
          void props.scope.loadHistory(0, 250);
        },
      },
      {
        id: "switch",
        label: isRemote ? "Checkout Tracking Local Branch" : "Switch to Branch",
        disabled: branch.isCurrent,
        onSelect: () => void props.scope.switchBranch(branch.name, isRemote, false),
      },
      {
        id: "new-branch-from",
        label: "Create Branch From Here...",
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
        label: "Add Worktree for Branch...",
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
        label: "Merge into Current Branch",
        disabled: branch.isCurrent || !branch.oid,
        separatorBefore: true,
        onSelect: () => void props.scope.runCommitWorkflow("merge", branch.oid),
      },
      {
        id: "compare",
        label: "Compare with HEAD...",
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
        label: branch.isFavorite ? "Remove from Favorites" : "Pin as Favorite",
        separatorBefore: true,
        onSelect: () => void props.scope.toggleBranchFavorite(branch.fullName, !branch.isFavorite),
      },
      {
        id: "copy-name",
        label: "Copy Branch Name",
        onSelect: () => {
          GitCrest.copyToClipboard(branch.name);
          pushNotice("info", "Copied branch name", branch.name);
        },
      },
      {
        id: "delete",
        label: "Delete Local Branch",
        danger: true,
        disabled: isRemote || branch.isCurrent,
        separatorBefore: true,
        onSelect: () => void props.scope.deleteBranch(branch.name, false),
      },
    ];
  }

  return (
    <View
      class={() =>
        `w-64 border-r ${palette().border} ${palette().surface} flex-col min-h-0`
      }
    >
      {/* Header & Search */}
      <View
        class={() =>
          `flex-row items-center gap-1 px-2.5 py-2 border-b ${palette().border}`
        }
      >
        <Input
          class={() =>
            `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="Filter branches..."
          value={() => filter()}
          onChange={({ value }: { value: string }) => filter.set(value)}
        />
        <IconButton
          icon="+"
          onPress={() => openDialog({ kind: "createBranch", repoId: props.scope.repoId })}
        />
        <IconButton
          icon="↻"
          onPress={() => {
            void props.scope.refreshBranches();
            void props.scope.refreshWorktrees();
            void props.scope.refreshTags();
            void props.scope.refreshSubmodules();
          }}
        />
      </View>

      {/* Active Branch Action Context Menu */}
      {() => {
        const b = menuBranch();
        if (!b) return null;
        return (
          <View class="relative z-40">
            <View
              class={() =>
                `px-2.5 py-1 border-b ${palette().border} ${palette().accentSoftBg} flex-row items-center justify-between`
              }
            >
              <Text class={() => `text-[11px] font-medium ${palette().accentText}`}>{b.name}</Text>
              <Button label="✕" size="xs" variant="ghost" onPress={() => menuBranch.set(null)} />
            </View>
            <ContextMenu
              open={() => Boolean(menuBranch())}
              items={() => branchMenuItems(b)}
              onClose={() => menuBranch.set(null)}
            />
          </View>
        );
      }}

      <Scroll class="flex-1 min-h-0">
        {/* All Branches Reset Row */}
        <View
          onPress={() => {
            props.scope.historyBranchFilter.set("");
            void props.scope.loadHistory(0, 250);
          }}
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${
              props.scope.historyBranchFilter() === "" ? palette().accentSoftBg : ""
            }`
          }
        >
          <Text
            class={() =>
              `text-xs font-medium ${
                props.scope.historyBranchFilter() === "" ? palette().accentText : palette().text
              }`
            }
          >
            All Branches (DAG)
          </Text>
          <Badge label={() => String(props.scope.branches().length)} />
        </View>

        {/* Local Branches Section */}
        <View
          onPress={() => localOpen.set(!localOpen())}
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
          }
        >
          <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
            {() => `${localOpen() || filter().trim() ? "▾" : "▸"} Local Branches`}
          </Text>
          <Badge label={() => String(localBranches().length)} />
        </View>

        {() =>
          localOpen() || filter().trim()
            ? localBranches().slice(0, 150).map((branch) => {
                const isGraphSelected = () => props.scope.historyBranchFilter() === branch.name;
                return (
                  <View
                    key={branch.fullName}
                    onContextMenu={() => menuBranch.set(branch)}
                    class={() =>
                      `flex-row items-center justify-between px-2.5 py-1 border-b ${palette().border} gap-1 ${
                        isGraphSelected() ? palette().accentSoftBg : ""
                      }`
                    }
                  >
                    <View
                      onPress={() => {
                        props.scope.historyBranchFilter.set(branch.name);
                        void props.scope.loadHistory(0, 250);
                      }}
                      class="flex-row items-center gap-1 flex-1 min-w-0"
                    >
                      <Text
                        class={() =>
                          `text-xs ${
                            branch.isCurrent
                              ? `font-semibold ${palette().accentText}`
                              : palette().text
                          }`
                        }
                      >
                        {`${branch.isCurrent ? "● " : ""}${branch.isFavorite ? "★ " : ""}${branch.name}`}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      {branch.ahead > 0 || branch.behind > 0 ? (
                        <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                          {`${branch.ahead > 0 ? `↑${branch.ahead}` : ""}${branch.behind > 0 ? `↓${branch.behind}` : ""}`}
                        </Text>
                      ) : null}
                      <View onPress={() => menuBranch.set(branch)} class="px-1">
                        <Text class={() => `text-[11px] ${palette().textMuted}`}>⋯</Text>
                      </View>
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Remote Branches Section */}
        <View
          onPress={() => remoteOpen.set(!remoteOpen())}
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
          }
        >
          <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
            {() => `${remoteOpen() || filter().trim() ? "▾" : "▸"} Remote Branches`}
          </Text>
          <Badge label={() => String(remoteBranches().length)} />
        </View>

        {() =>
          remoteOpen() || filter().trim()
            ? remoteBranches().slice(0, 150).map((branch) => {
                const isGraphSelected = () => props.scope.historyBranchFilter() === branch.name;
                return (
                  <View
                    key={branch.fullName}
                    onContextMenu={() => menuBranch.set(branch)}
                    class={() =>
                      `flex-row items-center justify-between px-2.5 py-1 border-b ${palette().border} gap-1 ${
                        isGraphSelected() ? palette().accentSoftBg : ""
                      }`
                    }
                  >
                    <View
                      onPress={() => {
                        props.scope.historyBranchFilter.set(branch.name);
                        void props.scope.loadHistory(0, 250);
                      }}
                      class="flex-1 min-w-0"
                    >
                      <Text class={() => `text-xs ${palette().textSecondary}`}>{branch.name}</Text>
                    </View>
                    <View onPress={() => menuBranch.set(branch)} class="px-1">
                      <Text class={() => `text-[11px] ${palette().textMuted}`}>⋯</Text>
                    </View>
                  </View>
                );
              })
            : null
        }

        {/* Linked Worktrees Section */}
        <View
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
          }
        >
          <View onPress={() => worktreesOpen.set(!worktreesOpen())} class="flex-row items-center gap-1.5 flex-1">
            <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
              {() => `${worktreesOpen() ? "▾" : "▸"} Worktrees`}
            </Text>
            <Badge label={() => String(props.scope.worktrees().length)} />
          </View>
          <Button
            label="+"
            size="xs"
            variant="ghost"
            onPress={() => openDialog({ kind: "addWorktree", repoId: props.scope.repoId })}
          />
        </View>

        {() =>
          worktreesOpen()
            ? props.scope.worktrees().map((wt) => (
                <View
                  key={wt.path}
                  class={() =>
                    `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} gap-1`
                  }
                >
                  <View
                    onPress={() => {
                      if (!wt.isCurrent) void openRepository(wt.path);
                    }}
                    class="flex-col flex-1 min-w-0"
                  >
                    <View class="flex-row items-center gap-1">
                      <Text
                        class={() =>
                          `text-xs ${wt.isCurrent ? `font-semibold ${palette().accentText}` : palette().text}`
                        }
                      >
                        {wt.branch || (wt.detached ? "detached" : "worktree")}
                      </Text>
                      {wt.isDirty ? <Badge label="dirty" tone="warning" /> : null}
                    </View>
                    <Text class={() => `text-[10px] ${palette().textMuted}`}>
                      {wt.path.split(/[\\/]/).pop() || wt.path}
                    </Text>
                  </View>
                  {!wt.isMain && !wt.isCurrent ? (
                    <Button
                      label="✕"
                      size="xs"
                      variant="ghost"
                      onPress={() => void GitCrest.removeWorktree(props.scope.repoId, wt.path, false)}
                    />
                  ) : null}
                </View>
              ))
            : null
        }

        {/* Tags Section */}
        <View
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
          }
        >
          <View onPress={() => tagsOpen.set(!tagsOpen())} class="flex-row items-center gap-1.5 flex-1">
            <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
              {() => `${tagsOpen() ? "▾" : "▸"} Tags`}
            </Text>
            <Badge label={() => String(props.scope.tags().length)} />
          </View>
        </View>

        {() =>
          tagsOpen()
            ? props.scope.tags().slice(0, 80).map((tag) => (
                <View
                  key={tag.name}
                  onPress={() => void props.scope.inspectCommit(tag.targetOid)}
                  class={() =>
                    `flex-row items-center justify-between px-2.5 py-1 border-b ${palette().border}`
                  }
                >
                  <Text class={() => `text-xs ${palette().text}`}>{tag.name}</Text>
                  <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                    {tag.shortOid}
                  </Text>
                </View>
              ))
            : null
        }

        {/* Submodules Section */}
        <View
          class={() =>
            `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
          }
        >
          <View
            onPress={() => submodulesOpen.set(!submodulesOpen())}
            class="flex-row items-center gap-1.5 flex-1"
          >
            <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
              {() => `${submodulesOpen() ? "▾" : "▸"} Submodules`}
            </Text>
            <Badge label={() => String(props.scope.submodules().length)} />
          </View>
          <Button
            label="Manage"
            size="xs"
            variant="ghost"
            onPress={() => openDialog({ kind: "submodules", repoId: props.scope.repoId })}
          />
        </View>

        {() =>
          submodulesOpen()
            ? props.scope.submodules().map((sub) => (
                <View
                  key={sub.path}
                  class={() =>
                    `flex-row items-center justify-between px-2.5 py-1 border-b ${palette().border}`
                  }
                >
                  <Text class={() => `text-xs ${palette().text}`}>{sub.path}</Text>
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
      </Scroll>
    </View>
  );
}
