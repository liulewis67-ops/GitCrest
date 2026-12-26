// 44px Repository Workspace Toolbar faithfully restored from v0.1.13 (`src/pages/workspace/WorkspacePage.tsx`):
// Left: Worktree/Branch context picker + Fetch/Pull/Push segmented sync group + Fetch all
// Center: Segmented Changes / History view switcher (strictly two repository views per DESIGN.md)
// Right: Panel toggles (Sidebar & Inspector)

import { Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Icon, IconButton, makeTooltip } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  focusMode,
  inspectorVisible,
  openDialog,
  pushNotice,
  sidebarVisible,
  toggleBranchPicker,
  toggleInspector,
  toggleSidebar,
  toggleWorktreePicker,
  toolbarPicker,
  upsertTask,
  windowBounds,
  type RepoWorkspaceScope,
  type WorkspaceMode,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface WorkspaceToolbarProps {
  scope: RepoWorkspaceScope | null;
  activeMode: () => WorkspaceMode;
  onChangeMode: (mode: WorkspaceMode) => void;
}

export function WorkspaceToolbar(props: WorkspaceToolbarProps) {
  return (
    <>
      {() => {
        if (focusMode()) return null;
        const repo = activeRepository();
        const scope = props.scope;
        if (!repo || !scope) return null;

        const currentBranch = scope.branches().find((b) => b.isCurrent);
        const ahead = currentBranch?.ahead ?? 0;
        const behind = currentBranch?.behind ?? 0;
        const status = scope.statusSummary();
        const changedCount = status.totalFiles;
        const conflictCount = status.conflictedCount;
        const worktrees = scope.worktrees();
        const currentWt = worktrees.find((w) => w.isCurrent);
        const wtPath = currentWt?.path || repo.path;
        const wtName = wtPath.split(/[\\/]/).filter(Boolean).pop() || repo.name || wtPath;
        const mode = props.activeMode();
        const activePicker = toolbarPicker();
        const wtPickerOpen = activePicker?.kind === "worktree" && activePicker.repoId === repo.repoId;
        const branchPickerOpen = activePicker?.kind === "branch" && activePicker.repoId === repo.repoId;

        const runQuietPull = async () => {
          try {
            const remotes = await GitCrest.listRemotes(repo.repoId);
            if (remotes.remotes.length === 0) {
              pushNotice(
                "info",
                uiText("尚未配置远程仓库，请先添加远端", "No remotes configured — add a remote first"),
              );
              openDialog({ kind: "remotes", repoId: repo.repoId });
              return;
            }
            const pre = await GitCrest.preflightPull(repo.repoId);
            if (
              pre.canPullMerge &&
              pre.ahead === 0 &&
              !pre.hasConflicts &&
              !pre.operationInProgress &&
              !pre.mergeRequiresPreservation
            ) {
              if (pre.behind === 0) {
                pushNotice("info", uiText("当前分支已是最新", "Branch is already up to date"));
                return;
              }
              const task = await GitCrest.pullWithStrategy(
                repo.repoId,
                "merge",
                pre.localOid,
                pre.trackingOid,
                false,
              );
              upsertTask(task);
              pushNotice(
                "info",
                uiText("正在快进拉取", "Fast-forward pulling"),
                `${pre.remoteName}/${pre.remoteBranch}`,
              );
              return;
            }
            openDialog({ kind: "pull", repoId: repo.repoId });
          } catch {
            openDialog({ kind: "pull", repoId: repo.repoId });
          }
        };

        const runQuietPush = async () => {
          try {
            const remotes = await GitCrest.listRemotes(repo.repoId);
            if (remotes.remotes.length === 0) {
              pushNotice(
                "info",
                uiText("尚未配置远程仓库，请先添加远端", "No remotes configured — add a remote first"),
              );
              openDialog({ kind: "remotes", repoId: repo.repoId });
              return;
            }
            const pre = await GitCrest.preflightPush(repo.repoId, "", "");
            if (
              pre.remoteName &&
              pre.remoteBranch &&
              pre.behind === 0 &&
              pre.overwrittenCommitCount === 0
            ) {
              if (pre.ahead === 0 && !pre.setUpstream) {
                pushNotice("info", uiText("没有待推送的提交", "Nothing to push"));
                return;
              }
              const task = await GitCrest.pushWithOptions(
                repo.repoId,
                pre.remoteName,
                pre.remoteBranch,
                pre.localOid,
                pre.expectedRemoteOid,
                false,
                "none",
              );
              upsertTask(task);
              pushNotice(
                "info",
                pre.setUpstream
                  ? uiText("正在发布分支", "Publishing branch")
                  : uiText("正在推送", "Pushing"),
                `${pre.remoteName}/${pre.remoteBranch}`,
              );
              return;
            }
            openDialog({ kind: "push", repoId: repo.repoId });
          } catch (err) {
            const msg = formatCoreError(err);
            if (msg) pushNotice("info", uiText("请确认推送目标", "Review push target"), msg);
            openDialog({ kind: "push", repoId: repo.repoId });
          }
        };

        return (
          <View
            class={`h-[44px] flex-row items-center justify-between px-3 border-b ${palette().border} ${palette().surface} gap-3`}
          >
            {/* Left: Repository Context (Worktree Switcher + Branch Switcher) | Sync Group (Fetch / Pull / Push) + Fetch All */}
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              {/* Context group matching v0.1.13 (`WorktreeSwitcher` + `BranchSelector`) */}
              <View class={`flex-row items-center gap-1 pr-2 border-r ${palette().border} min-w-0`}>
                {/* Worktree Switcher Trigger (always shown like v0.1.13) */}
                {wtName ? (
                  <View
                    tooltip={makeTooltip(() => t("wts.title", { path: wtPath }))}
                    onPress={() => toggleWorktreePicker(repo.repoId)}
                    class={`flex-row items-center gap-1.5 h-[30px] px-2 rounded-[5px] border cursor-pointer max-w-[160px] ${
                      wtPickerOpen
                        ? `${palette().accentSoftBg} ${palette().accentBorder}`
                        : `border-transparent ${palette().hoverSurface}`
                    }`}
                  >
                    <Icon
                      name="folder"
                      size={14}
                      tone={wtPickerOpen ? "accentStrong" : "muted"}
                    />
                    <Text
                      class={`text-[13px] truncate ${
                        wtPickerOpen ? `font-medium ${palette().text}` : palette().textSecondary
                      }`}
                    >
                      {wtName}
                    </Text>
                    <Icon name="chevronDown" size={11} tone="muted" />
                  </View>
                ) : null}

                {/* Branch Selector Dropdown Trigger */}
                <View
                  tooltip={makeTooltip(() =>
                    repo.detached
                      ? t("page.detached", { oid: repo.head ? repo.head.slice(0, 7) : "" })
                      : `${t("picker.branch")}: ${repo.branch || t("page.unbornBranch")}`,
                  )}
                  onPress={() => toggleBranchPicker(repo.repoId)}
                  class={`flex-row items-center gap-1.5 h-[30px] px-2.5 rounded-[5px] border cursor-pointer max-w-[230px] ${
                    repo.detached
                      ? `${palette().warningBorder} ${palette().warningBg}`
                      : branchPickerOpen
                        ? `${palette().accentSoftBg} ${palette().accentBorder}`
                        : `${palette().surfaceRaised} ${palette().border} ${palette().hoverSurface}`
                  }`}
                >
                  <Icon
                    name="branch"
                    size={14}
                    tone={repo.detached ? "warning" : "accentStrong"}
                  />
                  <Text
                    class={`text-[13px] font-semibold truncate ${
                      repo.detached ? palette().warningText : palette().text
                    }`}
                  >
                    {repo.detached
                      ? t("page.detached", { oid: repo.head ? repo.head.slice(0, 7) : "" })
                      : repo.branch || t("page.unbornBranch")}
                  </Text>
                  {!repo.detached && repo.head ? (
                    <View class={`px-1.5 py-[1px] rounded-[4px] border ${palette().border} ${palette().surfaceSoft}`}>
                      <Text class={`text-[12px] leading-tight font-semibold ${palette().textSecondary}`}>
                        HEAD
                      </Text>
                    </View>
                  ) : null}
                  <Icon name="chevronDown" size={12} tone="muted" />
                </View>
              </View>

              {/* Segmented Sync Group: Fetch | Pull | Push */}
              <View
                class={`flex-row items-stretch h-[30px] rounded-[5px] border overflow-hidden ${palette().borderStrong} ${palette().surfaceRaised}`}
              >
                <View
                  onPress={() => void scope.fetchRepo(false)}
                  class={`flex-row items-center px-2.5 cursor-pointer ${palette().hoverSurface}`}
                >
                  <Text class={`text-[13px] font-medium ${palette().text}`}>
                    {() => t("page.fetch")}
                  </Text>
                </View>

                <View
                  onPress={() => void runQuietPull()}
                  class={`flex-row items-center gap-1 px-2.5 border-l cursor-pointer ${palette().border} ${palette().hoverSurface}`}
                >
                  <Text class={`text-[13px] font-medium ${palette().text}`}>
                    {() => t("page.pull")}
                  </Text>
                  {behind > 0 ? (
                    <View class="flex-row items-center gap-0.5">
                      <Icon name="arrowDown" size={11} tone="warning" />
                      <Text class={`text-[12px] font-semibold ${palette().warningText}`}>
                        {String(behind)}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View
                  onPress={() => void runQuietPush()}
                  class={`flex-row items-center gap-1 px-2.5 border-l cursor-pointer ${palette().border} ${
                    ahead > 0 ? palette().accentSoftBg : palette().hoverSurface
                  }`}
                >
                  <Text
                    class={`text-[13px] ${
                      ahead > 0
                        ? `font-semibold ${palette().accentStrongText}`
                        : `font-medium ${palette().text}`
                    }`}
                  >
                    {() => t("page.push")}
                  </Text>
                  {ahead > 0 ? (
                    <View class="flex-row items-center gap-0.5">
                      <Icon name="arrowUp" size={11} tone="accentStrong" />
                      <Text class={`text-[12px] font-semibold ${palette().accentStrongText}`}>
                        {String(ahead)}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Fetch All compact button right after Push */}
              <View
                tooltip={makeTooltip(() => uiText("从所有远程仓库获取更新", "Fetch updates from all remotes"))}
                onPress={() => void scope.fetchRepo(true)}
                class={`flex-row items-center gap-1.5 h-[30px] px-2 rounded-[5px] cursor-pointer ${palette().hoverSurface}`}
              >
                <Icon name="refresh" size={14} tone="secondary" />
                <Text class={`text-[13px] ${palette().textSecondary}`}>
                  {() => t("page.fetchAllShort")}
                </Text>
              </View>
            </View>

            {/* Center: Segmented Two-View Switcher (Changes | History) */}
            <View
              class={`shrink-0 flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
            >
              <View
                onPress={() => props.onChangeMode("changes")}
                class={`flex-row items-center gap-1.5 h-[26px] px-3 rounded-[4px] cursor-pointer ${
                  mode === "changes"
                    ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                    : palette().hoverSoft
                }`}
              >
                <Icon
                  name="changes"
                  size={14}
                  tone={() => (mode === "changes" ? "accentStrong" : "muted")}
                />
                <Text
                  class={`text-[13px] ${
                    mode === "changes"
                      ? `font-semibold ${palette().text}`
                      : `font-medium ${palette().textMuted}`
                  }`}
                >
                  {() => t("view.changes")}
                </Text>
                {changedCount > 0 ? (
                  <View
                    class={`px-1.5 py-0.5 rounded-full ${
                      conflictCount > 0 ? palette().conflictedBg : palette().accentSoftBg
                    }`}
                  >
                    <Text
                      class={`text-[12px] leading-none font-semibold ${
                        conflictCount > 0
                          ? palette().conflictedText
                          : palette().accentStrongText
                      }`}
                    >
                      {String(changedCount)}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View
                onPress={() => props.onChangeMode("history")}
                class={`flex-row items-center gap-1.5 h-[26px] px-3 rounded-[4px] cursor-pointer ${
                  mode === "history"
                    ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                    : palette().hoverSoft
                }`}
              >
                <Icon
                  name="history"
                  size={14}
                  tone={() => (mode === "history" ? "accentStrong" : "muted")}
                />
                <Text
                  class={`text-[13px] ${
                    mode === "history"
                      ? `font-semibold ${palette().text}`
                      : `font-medium ${palette().textMuted}`
                  }`}
                >
                  {() => t("view.history")}
                </Text>
              </View>
            </View>

            {/* Right: Panel Toggles (Sidebar in both views, Inspector in History view) */}
            <View
              class={`${
                windowBounds().width >= 1400 ? "flex-1 min-w-[72px]" : "shrink-0"
              } flex-row items-center justify-end gap-1`}
            >
              <IconButton
                svgIcon={() => (sidebarVisible() ? "sidebarActive" : "sidebar")}
                iconSize={16}
                size="sm"
                tooltip={() => t("sc.toggleSidebar")}
                active={() => sidebarVisible()}
                onPress={toggleSidebar}
              />
              {mode === "history" ? (
                <IconButton
                  svgIcon={() => (inspectorVisible() ? "inspectorActive" : "inspector")}
                  iconSize={16}
                  size="sm"
                  tooltip={() => t("sc.toggleInspector")}
                  active={() => inspectorVisible()}
                  onPress={toggleInspector}
                />
              ) : null}
            </View>
          </View>
        );
      }}
    </>
  );
}
