// 44px Repository Workspace Toolbar faithfully restored from v0.1.13 (`src/pages/workspace/WorkspacePage.tsx`):
// Left: Worktree/Branch context picker + Fetch/Pull/Push segmented sync group + Fetch all
// Center: Segmented Changes / History view switcher (strictly two repository views per DESIGN.md)
// Right: Panel toggles (Sidebar & Inspector)

import { host, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Icon, IconButton, makeTooltip } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  dismissNotice,
  focusMode,
  inspectorVisible,
  openDialog,
  pushNotice,
  toggleBranchPicker,
  toggleInspector,
  toggleWorktreePicker,
  toolbarPicker,
  updateNotice,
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
  const trace = (host.params as Record<string, unknown> | undefined)?.traceWorkspace === true;
  return (
    <>
      {() => {
        if (focusMode()) return null;
        const repo = activeRepository();
        const scope = props.scope;
        if (!repo || !scope) return null;

        const currentBranch = scope.branches().find((b) => b.isCurrent);
        const isDetached = currentBranch ? false : repo.detached;
        const displayedBranch = currentBranch?.name || repo.branch;
        const displayedHead = currentBranch?.oid || repo.head;
        const ahead = currentBranch?.ahead ?? 0;
        const behind = currentBranch?.behind ?? 0;
        const status = scope.statusSummary();
        const changedCount = status.totalFiles;
        const conflictCount = status.conflictedCount;
        if (trace) {
          console.log(`workspace-render ${Date.now()} ${JSON.stringify({
            branch: isDetached ? null : displayedBranch,
            ahead, behind, changedCount, staged: status.stagedCount, conflictCount,
          })}`);
        }
        const worktrees = scope.worktrees();
        const currentWt = worktrees.find((w) => w.isCurrent);
        const wtPath = currentWt?.path || repo.path;
        const wtName = wtPath.split(/[\\/]/).filter(Boolean).pop() || repo.name || wtPath;
        const mode = props.activeMode();
        const activePicker = toolbarPicker();
        const wtPickerOpen = activePicker?.kind === "worktree" && activePicker.repoId === repo.repoId;
        const branchPickerOpen = activePicker?.kind === "branch" && activePicker.repoId === repo.repoId;

        const runQuietPull = async () => {
          const id = pushNotice("info", uiText("正在检查拉取条件…", "Checking pull…"), displayedBranch, 0);
          try {
            const remotes = await GitCrest.listRemotes(repo.repoId);
            if (remotes.remotes.length === 0) {
              updateNotice(id,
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
                updateNotice(id, "info", uiText("当前分支已是最新", "Branch is already up to date"));
                return;
              }
              const detail = `${pre.remoteName}/${pre.remoteBranch}`;
              updateNotice(id, "info", uiText("正在快进拉取…", "Fast-forward pulling…"), detail, 0);
              const task = await GitCrest.pullWithStrategy(
                repo.repoId,
                "merge",
                pre.localOid,
                pre.trackingOid,
                false,
              );
              upsertTask(task, { id, success: uiText("拉取完成", "Pull completed"), detail });
              return;
            }
            dismissNotice(id);
            openDialog({ kind: "pull", repoId: repo.repoId });
          } catch {
            dismissNotice(id);
            openDialog({ kind: "pull", repoId: repo.repoId });
          }
        };

        const runQuietPush = async () => {
          const id = pushNotice("info", uiText("正在检查推送目标…", "Checking push target…"), displayedBranch, 0);
          try {
            const remotes = await GitCrest.listRemotes(repo.repoId);
            if (remotes.remotes.length === 0) {
              updateNotice(id,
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
                updateNotice(id, "info", uiText("没有待推送的提交", "Nothing to push"));
                return;
              }
              const detail = `${pre.remoteName}/${pre.remoteBranch}`;
              updateNotice(id, "info", pre.setUpstream
                ? uiText("正在发布分支…", "Publishing branch…")
                : uiText("正在推送…", "Pushing…"), detail, 0);
              const task = await GitCrest.pushWithOptions(
                repo.repoId,
                pre.remoteName,
                pre.remoteBranch,
                pre.localOid,
                pre.expectedRemoteOid,
                false,
                "none",
              );
              upsertTask(task, { id, success: uiText("推送完成", "Push completed"), detail });
              return;
            }
            dismissNotice(id);
            openDialog({ kind: "push", repoId: repo.repoId });
          } catch (err) {
            const msg = formatCoreError(err);
            if (msg) updateNotice(id, "info", uiText("请确认推送目标", "Review push target"), msg);
            else dismissNotice(id);
            openDialog({ kind: "push", repoId: repo.repoId });
          }
        };

        return (
          <View
            class={`h-[44px] flex-row items-center justify-between px-3 border-b ${palette().border} ${palette().surface} gap-3`}
          >
            {/* Left: Borderless Context Breadcrumb (Worktree / Branch) · Hairline · Borderless Sync Actions */}
            <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
              {/* Context group: quiet borderless breadcrumb instead of nested boxes */}
              <View class="flex-row items-center gap-0.5 min-w-0 overflow-hidden">
                {wtName ? (
                  <>
                    <View
                      tooltip={makeTooltip(() => t("wts.title", { path: wtPath }))}
                      onPress={() => toggleWorktreePicker(repo.repoId)}
                      class={`flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer min-w-0 ${
                        windowBounds().width < 1100 ? "max-w-[116px]" : "max-w-[156px]"
                      } ${
                        wtPickerOpen ? palette().accentSoftBg : palette().hoverSoft
                      }`}
                    >
                      <Icon
                        name="folder"
                        size={14}
                        tone={wtPickerOpen ? "accentStrong" : "muted"}
                      />
                      <Text
                        class={`text-[13px] flex-1 min-w-0 truncate ${
                          wtPickerOpen ? `font-medium ${palette().text}` : palette().textSecondary
                        }`}
                      >
                        {wtName}
                      </Text>
                      <Icon name="chevronDown" size={11} tone="muted" />
                    </View>
                    <Text class={`text-[13px] shrink-0 px-0.5 opacity-45 ${palette().textMuted}`}>/</Text>
                  </>
                ) : null}

                {/* Branch Selector: borderless quiet trigger (tint only when active or detached) */}
                <View
                  tooltip={makeTooltip(() =>
                    isDetached
                      ? t("page.detached", { oid: displayedHead ? displayedHead.slice(0, 7) : "" })
                      : `${t("picker.branch")}: ${displayedBranch || t("page.unbornBranch")}`,
                  )}
                  onPress={() => toggleBranchPicker(repo.repoId)}
                  class={`flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer min-w-0 ${
                    windowBounds().width < 1100 ? "max-w-[164px]" : "max-w-[230px]"
                  } ${
                    isDetached
                      ? palette().warningBg
                      : branchPickerOpen
                        ? palette().accentSoftBg
                        : palette().hoverSoft
                  }`}
                >
                  <Icon
                    name="branch"
                    size={14}
                    tone={isDetached ? "warning" : "accentStrong"}
                  />
                  <Text
                    class={`text-[13px] font-semibold flex-1 min-w-0 truncate ${
                      isDetached ? palette().warningText : palette().text
                    }`}
                  >
                    {isDetached
                      ? t("page.detached", { oid: displayedHead ? displayedHead.slice(0, 7) : "" })
                      : displayedBranch || t("page.unbornBranch")}
                  </Text>
                  {!isDetached && displayedHead ? (
                    <View class={`shrink-0 px-1.5 py-[2px] rounded-[4px] ${palette().surfaceSoft}`}>
                      <Text class={`text-[12px] leading-tight font-medium ${palette().textMuted}`}>
                        HEAD
                      </Text>
                    </View>
                  ) : null}
                  <Icon name="chevronDown" size={11} tone="muted" />
                </View>
              </View>

              {/* Delicate 16px vertical hairline divider */}
              <View class={`shrink-0 h-[16px] w-[1px] mx-1 ${palette().mode === "dark" ? "bg-[#ffffff]/10" : "bg-[#000000]/10"}`} />

              {/* Flat Icon + Label Sync Actions (no heavy bordered rectangle; highlights only when ahead/behind > 0) */}
              <View class="shrink-0 flex-row items-center gap-0.5">
                <View
                  onPress={() => void scope.fetchRepo(false)}
                  class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer ${palette().hoverSoft}`}
                >
                  <Icon name="download" size={13} tone="secondary" />
                  <Text class={`text-[13px] font-medium whitespace-nowrap ${palette().textSecondary}`}>
                    {() => t("page.fetch")}
                  </Text>
                </View>

                <View
                  onPress={() => void runQuietPull()}
                  class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer ${
                    behind > 0 ? palette().warningBg : palette().hoverSoft
                  }`}
                >
                  <Icon
                    name="arrowDown"
                    size={13}
                    tone={behind > 0 ? "warning" : "secondary"}
                  />
                  <Text
                    class={`text-[13px] whitespace-nowrap ${
                      behind > 0
                        ? `font-semibold ${palette().warningText}`
                        : `font-medium ${palette().textSecondary}`
                    }`}
                  >
                    {() => t("page.pull")}
                  </Text>
                  {behind > 0 ? (
                    <Text class={`text-[12px] font-mono font-semibold whitespace-nowrap ${palette().warningText}`}>
                      {String(behind)}
                    </Text>
                  ) : null}
                </View>

                <View
                  onPress={() => void runQuietPush()}
                  class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer ${
                    ahead > 0 ? palette().accentSoftBg : palette().hoverSoft
                  }`}
                >
                  <Icon
                    name="arrowUp"
                    size={13}
                    tone={ahead > 0 ? "accentStrong" : "secondary"}
                  />
                  <Text
                    class={`text-[13px] whitespace-nowrap ${
                      ahead > 0
                        ? `font-semibold ${palette().accentStrongText}`
                        : `font-medium ${palette().textSecondary}`
                    }`}
                  >
                    {() => t("page.push")}
                  </Text>
                  {ahead > 0 ? (
                    <Text class={`text-[12px] font-mono font-semibold whitespace-nowrap ${palette().accentStrongText}`}>
                      {String(ahead)}
                    </Text>
                  ) : null}
                </View>

                <View
                  tooltip={makeTooltip(() => uiText("从所有远程仓库获取更新", "Fetch updates from all remotes"))}
                  onPress={() => void scope.fetchRepo(true)}
                  class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2 rounded-[6px] cursor-pointer ${palette().hoverSoft}`}
                >
                  <Icon name="refresh" size={13} tone="muted" />
                  <Text class={`text-[13px] whitespace-nowrap ${palette().textMuted}`}>
                    {() => t("page.fetchAllShort")}
                  </Text>
                </View>
              </View>
            </View>

            {/* Center: Borderless Soft Pill Switcher (Changes | History) — eliminates triple nested boxes */}
            <View
              class={`shrink-0 flex-row items-center gap-0.5 p-[3px] rounded-full ${
                palette().mode === "dark" ? palette().canvas : palette().surfaceSoft
              }`}
            >
              <View
                onPress={() => props.onChangeMode("changes")}
                class={`flex-row items-center gap-1.5 h-[24px] px-3 rounded-full cursor-pointer ${
                  mode === "changes"
                    ? `${palette().surfaceRaised} shadow-sm`
                    : palette().hoverSurface
                }`}
              >
                <Icon
                  name="changes"
                  size={13}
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
                  <Text
                    class={`text-[12px] font-mono font-semibold ${
                      conflictCount > 0
                        ? palette().conflictedText
                        : mode === "changes"
                          ? palette().accentStrongText
                          : palette().textMuted
                    }`}
                  >
                    {String(changedCount)}
                  </Text>
                ) : null}
              </View>

              <View
                onPress={() => props.onChangeMode("history")}
                class={`flex-row items-center gap-1.5 h-[24px] px-3 rounded-full cursor-pointer ${
                  mode === "history"
                    ? `${palette().surfaceRaised} shadow-sm`
                    : palette().hoverSurface
                }`}
              >
                <Icon
                  name="history"
                  size={13}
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

            {/* Right: Quiet Borderless Inspector Toggle (History view) */}
            <View
              class={`${
                windowBounds().width >= 1400 ? "flex-1 min-w-[72px]" : "shrink-0"
              } flex-row items-center justify-end gap-1`}
            >
              {mode === "history" ? (
                <>
                  {windowBounds().width < 1400 ? (
                    <View class={`h-[16px] w-[1px] mr-1 ${palette().mode === "dark" ? "bg-[#ffffff]/10" : "bg-[#000000]/10"}`} />
                  ) : null}
                  <IconButton
                    svgIcon={() => (inspectorVisible() ? "inspectorActive" : "inspector")}
                    tone={() => (inspectorVisible() ? "accentStrong" : "muted")}
                    iconSize={16}
                    size="sm"
                    tooltip={() => t("sc.toggleInspector")}
                    onPress={toggleInspector}
                  />
                </>
              ) : null}
            </View>
          </View>
        );
      }}
    </>
  );
}
