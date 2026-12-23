// History Workbench faithfully restored from v0.1.13 (`HistorySplit` + compact search bar +
// dismissible advanced filter popover + removable filter chips + 120Hz NativeCommitGraph +
// inline selected commit file diff + CommitInspector).

import { signal, Text, View } from "nsh";
import { Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { GitCrest, NativeCommitGraph, NativeDiffView } from "../../api/native";
import {
  Badge,
  Button,
  ContextMenu,
  Icon,
  IconButton,
  Popover,
  type MenuActionItem,
} from "../../components";
import {
  buildHeadIdentity,
  resolveCommitActionAvailability,
} from "../../domain/commit-action-policy";
import { t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  diffLayout,
  HISTORY_DIFF_HEIGHT,
  historyDiffHeight,
  INSPECTOR_WIDTH,
  inspectorVisible,
  inspectorWidth,
  leftRailWidth,
  openDialog,
  pushNotice,
  setDiffLayout,
  setHistoryDiffHeight,
  setInspectorWidth,
  setLeftRailWidth,
  SIDEBAR_WIDTH,
  sidebarVisible,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";
import { ImageDiffView } from "../diff/ImageDiffView";
import { BranchesSidebar } from "./BranchesSidebar";
import { CommitInspector } from "./CommitInspector";

export interface HistoryWorkbenchProps {
  scope: RepoWorkspaceScope;
}

export function HistoryWorkbench(props: HistoryWorkbenchProps) {
  const contextTarget = signal<{ oid: string; subject: string } | null>(null);
  const filtersOpen = signal(false);

  function runSearch() {
    filtersOpen.set(false);
    void props.scope.loadHistory(0, 100);
  }

  function clearFilters() {
    props.scope.historySearchQuery.set("");
    props.scope.historyAuthorFilter.set("");
    props.scope.historyPathFilter.set("");
    props.scope.historyBranchFilter.set("");
    void props.scope.loadHistory(0, 100);
  }

  function commitActionItems(target: { oid: string; subject: string }): MenuActionItem[] {
    const repo = activeRepository();
    const status = props.scope.statusSummary();
    const headIdentity = buildHeadIdentity({
      branch: repo?.branch || null,
      detached: repo?.detached ?? false,
      head: repo?.head || null,
    });
    const availability = resolveCommitActionAvailability({
      connected: true,
      repositoryAvailable: repo?.availability !== "missing",
      repositoryState: repo?.state ?? "normal",
      hasBlockingTask: false,
      hasWorktreeChanges: status.totalFiles > 0,
      headOid: repo?.head || undefined,
      headIdentity,
      target: {
        oid: target.oid,
        subject: target.subject,
        isHead: Boolean(repo?.head && repo.head === target.oid),
      },
    });

    return [
      {
        id: "copy-sha",
        label: uiText(`复制提交 SHA (${target.oid.slice(0, 7)})`, `Copy commit SHA (${target.oid.slice(0, 7)})`),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(target.oid);
          pushNotice("info", uiText("已复制提交 SHA", "Copied commit SHA"), target.oid.slice(0, 7));
        },
      },
      {
        id: "copy-subject",
        label: uiText("复制提交信息", "Copy commit subject"),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(target.subject);
          pushNotice("info", uiText("已复制提交信息", "Copied commit message"));
        },
      },
      {
        id: "create-branch",
        label: uiText("在此处新建分支…", "Create branch here…"),
        icon: "branch",
        separatorBefore: true,
        onSelect: () =>
          openDialog({
            kind: "createBranch",
            repoId: props.scope.repoId,
            startPoint: target.oid,
          }),
      },
      {
        id: "create-tag",
        label: uiText("在此处新建标签…", "Create tag here…"),
        icon: "tag",
        onSelect: () =>
          openDialog({
            kind: "createTag",
            repoId: props.scope.repoId,
            oid: target.oid,
          }),
      },
      {
        id: "checkout-commit",
        label: uiText("检出此提交（分离 HEAD）", "Checkout commit (detached HEAD)"),
        icon: "cornerDownRight",
        disabled: !availability.checkoutCommit.enabled,
        onSelect: () => void props.scope.switchBranch(target.oid, false, true),
      },
      {
        id: "cherry-pick",
        label: uiText("遴选此提交 (Cherry-pick)…", "Cherry-pick commit…"),
        icon: "commit",
        separatorBefore: true,
        disabled: !availability.cherryPick.enabled,
        onSelect: () =>
          openDialog({
            kind: "workflow",
            repoId: props.scope.repoId,
            action: "cherryPick",
            targetOid: target.oid,
          }),
      },
      {
        id: "revert",
        label: uiText("还原此提交 (Revert)…", "Revert commit…"),
        icon: "undo",
        disabled: !availability.revert.enabled,
        onSelect: () =>
          openDialog({
            kind: "workflow",
            repoId: props.scope.repoId,
            action: "revert",
            targetOid: target.oid,
          }),
      },
      {
        id: "merge",
        label: uiText("合并此提交到 HEAD…", "Merge commit into HEAD…"),
        icon: "merge",
        disabled: !availability.merge.enabled,
        onSelect: () =>
          openDialog({
            kind: "workflow",
            repoId: props.scope.repoId,
            action: "merge",
            targetOid: target.oid,
          }),
      },
      {
        id: "interactive-rebase",
        label: uiText("交互式变基到此处…", "Interactive rebase onto here…"),
        icon: "branch",
        disabled: !availability.reset.enabled,
        onSelect: () =>
          openDialog({
            kind: "interactiveRebase",
            repoId: props.scope.repoId,
            ontoOid: target.oid,
          }),
      },
      {
        id: "compare-head",
        label: uiText("与 HEAD 对比…", "Compare with HEAD…"),
        icon: "changes",
        separatorBefore: true,
        onSelect: () =>
          openDialog({
            kind: "compare",
            repoId: props.scope.repoId,
            base: target.oid,
            head: "HEAD",
          }),
      },
      {
        id: "create-patch",
        label: uiText("导出补丁 (.patch)…", "Export patch (.patch)…"),
        icon: "download",
        onSelect: () => void props.scope.exportCommitPatch(target.oid),
      },
      {
        id: "reset-soft",
        label: uiText("重置当前分支到此处 (Soft)…", "Reset current branch here (Soft)…"),
        separatorBefore: true,
        disabled: !availability.reset.enabled,
        onSelect: () =>
          openDialog({
            kind: "reset",
            repoId: props.scope.repoId,
            targetOid: target.oid,
            initialMode: "soft",
          }),
      },
      {
        id: "reset-mixed",
        label: uiText("重置当前分支到此处 (Mixed)…", "Reset current branch here (Mixed)…"),
        disabled: !availability.reset.enabled,
        onSelect: () =>
          openDialog({
            kind: "reset",
            repoId: props.scope.repoId,
            targetOid: target.oid,
            initialMode: "mixed",
          }),
      },
      {
        id: "reset-hard",
        label: uiText("重置当前分支到此处 (Hard)…", "Reset current branch here (Hard)…"),
        danger: true,
        disabled: !availability.reset.enabled,
        onSelect: () =>
          openDialog({
            kind: "reset",
            repoId: props.scope.repoId,
            targetOid: target.oid,
            initialMode: "hard",
          }),
      },
    ];
  }

  return (
    <View class="flex-1 min-h-0 min-w-0">
      <ResizablePanelGroup
        axis="horizontal"
        handleClass={palette().resizeHandleClass}
        handleThumbClass={palette().resizeThumbClass}
      >
        {/* Left Rail: Branches, Tags, Worktrees, Submodules */}
        <ResizablePanel
          size={leftRailWidth()}
          minSize={SIDEBAR_WIDTH.min}
          maxSize={SIDEBAR_WIDTH.max}
          fixed={true}
          visible={sidebarVisible()}
          onResize={({ size }: { size: number }) => setLeftRailWidth(size)}
          class={`flex-col min-h-0 ${palette().surface}`}
        >
          <BranchesSidebar scope={props.scope} />
        </ResizablePanel>

        {/* Center Column: Compact Search/Filter Bar + 120Hz Commit Graph + Selected Commit Diff */}
        <ResizablePanel minSize={320} class={`flex-col min-h-0 ${palette().canvas}`}>
        {/* Compact Single-Row Search Bar + Advanced Filter Popover (DESIGN.md) */}
        <View
          class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface} gap-2`}
        >
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <View class="flex-row items-center gap-1.5 flex-1 max-w-[360px]">
              <Icon name="search" size={14} tone="muted" />
              <Input
                class={`flex-1 h-[28px] px-2 ${palette().inputClass}`}
                placeholder={uiText("搜索提交信息、SHA…", "Search commits, SHA, or message…")}
                value={props.scope.historySearchQuery()}
                onChange={({ value }: { value: string }) =>
                  props.scope.historySearchQuery.set(value)
                }
                onSubmit={runSearch}
              />
            </View>
            <Button label={() => uiText("搜索", "Search")} size="xs" variant="secondary" onPress={runSearch} />

            {/* Dismissible Advanced Filter Popover (Author / Path) */}
            <View class="relative">
              <Button
                label={() => uiText("筛选", "Filters")}
                icon="sliders"
                size="xs"
                variant="ghost"
                active={() =>
                  filtersOpen() ||
                  Boolean(props.scope.historyAuthorFilter() || props.scope.historyPathFilter())
                }
                onPress={() => filtersOpen.set(!filtersOpen())}
              />
              <Popover
                open={() => filtersOpen()}
                onClose={() => filtersOpen.set(false)}
                align="left"
                widthClass="w-[300px]"
              >
                <View class="flex-col gap-2.5 p-2">
                  <View class="flex-col gap-1">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => uiText("作者", "Author")}
                    </Text>
                    <Input
                      class={`w-full h-[28px] px-2 ${palette().inputClass}`}
                      placeholder={uiText("按作者名或邮箱筛选…", "Filter by author name or email…")}
                      value={props.scope.historyAuthorFilter()}
                      onChange={({ value }: { value: string }) =>
                        props.scope.historyAuthorFilter.set(value)
                      }
                      onSubmit={runSearch}
                    />
                  </View>
                  <View class="flex-col gap-1">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => uiText("文件路径", "File path")}
                    </Text>
                    <Input
                      class={`w-full h-[28px] px-2 ${palette().inputClass}`}
                      placeholder={uiText("按路径筛选（如 src/app/）…", "Filter by path (e.g. src/app/)…")}
                      value={props.scope.historyPathFilter()}
                      onChange={({ value }: { value: string }) =>
                        props.scope.historyPathFilter.set(value)
                      }
                      onSubmit={runSearch}
                    />
                  </View>
                  <View class="flex-row items-center justify-end gap-1.5 pt-1">
                    <Button
                      label={() => uiText("清除", "Clear")}
                      size="xs"
                      variant="ghost"
                      onPress={() => {
                        props.scope.historyAuthorFilter.set("");
                        props.scope.historyPathFilter.set("");
                        runSearch();
                      }}
                    />
                    <Button label={() => uiText("应用", "Apply")} size="xs" variant="primary" onPress={runSearch} />
                  </View>
                </View>
              </Popover>
            </View>

            {() =>
              props.scope.historySearchPending() ? (
                <Badge label={() => uiText("索引中…", "Indexing…")} tone="warning" />
              ) : null
            }
          </View>

          <View class="flex-row items-center gap-1">
            <Button
              label={() => uiText("对比", "Compare")}
              size="xs"
              variant="ghost"
              onPress={() =>
                openDialog({
                  kind: "compare",
                  repoId: props.scope.repoId,
                  base: activeRepository()?.branch || "HEAD",
                  head: "HEAD",
                })
              }
            />
            <Button
              label={() => uiText("引用日志", "Reflog")}
              size="xs"
              variant="ghost"
              onPress={() => openDialog({ kind: "reflog", repoId: props.scope.repoId })}
            />
            {() =>
              props.scope.historyNextOffset() >= 0 ? (
                <Button
                  label={() => uiText("加载更多", "Load more")}
                  size="xs"
                  variant="secondary"
                  onPress={() =>
                    void props.scope.loadHistory(props.scope.historyNextOffset(), 100)
                  }
                />
              ) : null
            }
          </View>
        </View>

        {/* Active Filter Chips Bar (v0.1.13 `.historyBranchScope` & removable chips) */}
        {() => {
          const branch = props.scope.historyBranchFilter();
          const author = props.scope.historyAuthorFilter();
          const path = props.scope.historyPathFilter();
          const q = props.scope.historySearchQuery();
          if (!branch && !author && !path && !q) return null;
          return (
            <View
              class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().accentSoftBg} gap-2`}
            >
              <View class="flex-row items-center gap-2 flex-wrap flex-1 min-w-0">
                {branch ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 rounded-[4px] border ${palette().borderStrong} ${palette().surfaceRaised}`}
                  >
                    <Icon name="branch" size={11} tone="accentStrong" />
                    <Text class={`text-[12px] font-medium ${palette().accentStrongText}`}>
                      {branch}
                    </Text>
                    <View
                      onPress={() => {
                        props.scope.historyBranchFilter.set("");
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="cursor-pointer"
                    >
                      <Icon name="close" size={11} tone="muted" />
                    </View>
                  </View>
                ) : null}
                {author ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 rounded-[4px] border ${palette().borderStrong} ${palette().surfaceRaised}`}
                  >
                    <Text class={`text-[12px] ${palette().textSecondary}`}>
                      {() => uiText(`作者：${author}`, `Author: ${author}`)}
                    </Text>
                    <View
                      onPress={() => {
                        props.scope.historyAuthorFilter.set("");
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="cursor-pointer"
                    >
                      <Icon name="close" size={11} tone="muted" />
                    </View>
                  </View>
                ) : null}
                {path ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 rounded-[4px] border ${palette().borderStrong} ${palette().surfaceRaised}`}
                  >
                    <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                      {() => uiText(`路径：${path}`, `Path: ${path}`)}
                    </Text>
                    <View
                      onPress={() => {
                        props.scope.historyPathFilter.set("");
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="cursor-pointer"
                    >
                      <Icon name="close" size={11} tone="muted" />
                    </View>
                  </View>
                ) : null}
              </View>
              <View onPress={clearFilters} class="cursor-pointer">
                <Text class={`text-[12px] ${palette().accentStrongText}`}>
                  {() => uiText("全部清除", "Clear all")}
                </Text>
              </View>
            </View>
          );
        }}

        {/* Right-Click Commit Actions Context Menu Bar */}
        {() => {
          const target = contextTarget();
          if (!target) return null;
          return (
            <View class="relative z-40">
              <View
                class={`px-3 py-1 border-b ${palette().border} ${palette().accentSoftBg} flex-row items-center justify-between`}
              >
                <Text class={`text-[12px] font-medium truncate ${palette().accentStrongText}`}>
                  {`${target.oid.slice(0, 7)} — ${target.subject}`}
                </Text>
                <IconButton
                  svgIcon="close"
                  iconSize={12}
                  size="xs"
                  onPress={() => contextTarget.set(null)}
                />
              </View>
              <ContextMenu
                open={() => Boolean(contextTarget())}
                items={() => commitActionItems(target)}
                onClose={() => contextTarget.set(null)}
              />
            </View>
          );
        }}

        {/* Top: 120Hz Native Commit Graph + Resizable Bottom Selected Commit File Diff */}
        <View class="flex-1 min-h-0 min-w-0">
          <ResizablePanelGroup
            axis="vertical"
            handleClass={palette().resizeHandleClass}
            handleThumbClass={palette().resizeThumbClass}
          >
            <ResizablePanel minSize={140} class="flex-col min-w-0">
              <NativeCommitGraph
                class="flex-1 min-h-0"
                graphId={props.scope.graphId()}
                selectedOid={props.scope.selectedCommitOid()}
                onSelectCommit={(e: { oid: string; subject: string }) => {
                  contextTarget.set(null);
                  void props.scope.inspectCommit(e.oid);
                }}
                onContextCommit={(e: { oid: string; subject: string }) => {
                  void props.scope.inspectCommit(e.oid);
                  contextTarget.set({ oid: e.oid, subject: e.subject });
                }}
              />
            </ResizablePanel>

            {/* Bottom Split: Selected Commit File Diff */}
            <ResizablePanel
              size={historyDiffHeight()}
              minSize={HISTORY_DIFF_HEIGHT.min}
              maxSize={HISTORY_DIFF_HEIGHT.max}
              fixed={true}
              visible={Boolean(props.scope.selectedCommitFilePath() && props.scope.selectedCommitOid())}
              onResize={({ size }: { size: number }) => setHistoryDiffHeight(size)}
              class={`flex-col min-w-0 ${palette().canvas}`}
            >
              {() => {
                const filePath = props.scope.selectedCommitFilePath();
                const oid = props.scope.selectedCommitOid();
                if (!filePath || !oid) return null;
                return (
                  <View class={`flex-1 flex-col min-h-0 ${palette().canvas}`}>
                    <View
                      class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border} ${palette().surface}`}
                    >
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <Badge label={oid.slice(0, 7)} tone="accent" />
                        <Text class={`text-[13px] font-mono truncate ${palette().text}`}>{filePath}</Text>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <View
                          class={`flex-row items-stretch rounded-[5px] border overflow-hidden ${palette().border}`}
                        >
                          <View
                            onPress={() => setDiffLayout("split")}
                            class={`px-2 py-0.5 cursor-pointer ${
                              diffLayout() === "split" ? palette().accentSoftBg : palette().hoverSoft
                            }`}
                          >
                            <Text
                              class={`text-[12px] ${
                                diffLayout() === "split"
                                  ? `font-medium ${palette().accentStrongText}`
                                  : palette().textMuted
                              }`}
                            >
                              {() => t("dw.split")}
                            </Text>
                          </View>
                          <View
                            onPress={() => setDiffLayout("unified")}
                            class={`px-2 py-0.5 border-l cursor-pointer ${palette().border} ${
                              diffLayout() === "unified" ? palette().accentSoftBg : palette().hoverSoft
                            }`}
                          >
                            <Text
                              class={`text-[12px] ${
                                diffLayout() === "unified"
                                  ? `font-medium ${palette().accentStrongText}`
                                  : palette().textMuted
                              }`}
                            >
                              {() => t("dw.unified")}
                            </Text>
                          </View>
                        </View>

                        <IconButton
                          svgIcon="external"
                          iconSize={14}
                          size="xs"
                          tooltip={() => t("ctx.openDiffWindow")}
                          onPress={() => {
                            GitCrest.openDiffWindow(props.scope.repoId, filePath, "commit", oid, "", "");
                          }}
                        />
                        <IconButton
                          svgIcon="close"
                          iconSize={13}
                          size="xs"
                          tooltip={() => t("common.close")}
                          onPress={() => {
                            props.scope.selectedCommitFilePath.set("");
                            props.scope.commitDiffSessionId.set("");
                            props.scope.commitImageDiff.set(null);
                          }}
                        />
                      </View>
                    </View>
                    <View class="flex-1 min-h-0 flex-col">
                      {() =>
                        props.scope.commitImageDiff() ? (
                          <ImageDiffView diff={() => props.scope.commitImageDiff()} />
                        ) : (
                          <NativeDiffView
                            class="flex-1 min-h-0"
                            sessionId={props.scope.commitDiffSessionId()}
                            layout={diffLayout()}
                            interactiveStaging={false}
                          />
                        )
                      }
                    </View>
                  </View>
                );
              }}
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
        </ResizablePanel>

        {/* Right Rail: Commit Inspector */}
        <ResizablePanel
          size={inspectorWidth()}
          minSize={INSPECTOR_WIDTH.min}
          maxSize={INSPECTOR_WIDTH.max}
          fixed={true}
          visible={inspectorVisible()}
          onResize={({ size }: { size: number }) => setInspectorWidth(size)}
          class={`flex-col min-h-0 ${palette().surface}`}
        >
          <CommitInspector scope={props.scope} />
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
