// History Workbench faithfully restored from v0.1.13 (`HistorySplit` + compact search bar +
// dismissible advanced filter popover + removable filter chips + 120Hz NativeCommitGraph +
// inline selected commit file diff + CommitInspector).

import { computed, reduceMotion, signal, Text, View } from "nsh";
import { Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { GitCrest, NativeCommitGraph, NativeDiffView } from "../../api/native";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  Popover,
  SearchField,
} from "../../components";
import { t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  closeFloatingCommitMenu,
  diffLayout,
  HISTORY_DIFF_HEIGHT,
  historyDiffHeight,
  INSPECTOR_WIDTH,
  inspectorVisible,
  inspectorWidth,
  leftRailWidth,
  openDialog,
  openFloatingCommitMenu,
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
import { DiffPlaceholder } from "../diff/DiffPlaceholder";
import { BranchesSidebar } from "./BranchesSidebar";
import { CommitInspector } from "./CommitInspector";

export interface HistoryWorkbenchProps {
  scope: RepoWorkspaceScope;
}

export function HistoryWorkbench(props: HistoryWorkbenchProps) {
  const filtersOpen = signal(false);
  const waitingForFile = computed(
    () => props.scope.commitDetailLoading() && !props.scope.selectedCommitFilePath(),
  );
  const hasCommitDiff = computed(() =>
    Boolean(
      props.scope.selectedCommitOid() && (props.scope.selectedCommitFilePath() || waitingForFile()),
    ),
  );

  function runSearch() {
    filtersOpen.set(false);
    closeFloatingCommitMenu();
    void props.scope.loadHistory(0, 100);
  }

  function clearFilters() {
    closeFloatingCommitMenu();
    props.scope.historySearchQuery.set("");
    props.scope.historyAuthorFilter.set("");
    props.scope.historyPathFilter.set("");
    props.scope.historyBranchFilter.set("");
    void props.scope.loadHistory(0, 100);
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
        {/* Compact Single-Row Search Bar + Advanced Filter Popover (aligned to 36px sidebar/inspector headers) */}
        <View
          class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border} ${palette().surface} gap-2`}
        >
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <SearchField
              size="xs"
              class="flex-1 min-w-[110px] max-w-[340px]"
              placeholder={() => uiText("搜索提交信息、SHA…（回车搜索）", "Search commits, SHA, or message…")}
              value={() => props.scope.historySearchQuery()}
              onChange={(value) => props.scope.historySearchQuery.set(value)}
              onSubmit={runSearch}
            />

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

          <View class="shrink-0 flex-row items-center gap-1">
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
                  variant="ghost"
                  class={palette().surfaceSoft}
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
              class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft} gap-2`}
            >
              <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
                {q ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 ${palette().radiusSm} ${palette().surfaceRaised}`}
                  >
                    <Icon name="search" size={11} tone="muted" />
                    <Text class={`text-[12px] ${palette().textSecondary}`}>
                      {() => uiText(`搜索：${q}`, `Search: ${q}`)}
                    </Text>
                    <View
                      onPress={() => {
                        props.scope.historySearchQuery.set("");
                        void props.scope.loadHistory(0, 100);
                      }}
                      class="cursor-pointer"
                    >
                      <Icon name="close" size={11} tone="muted" />
                    </View>
                  </View>
                ) : null}
                {branch ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 ${palette().radiusSm} ${palette().accentSoftBg}`}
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
                      <Icon name="close" size={11} tone="accentStrong" />
                    </View>
                  </View>
                ) : null}
                {author ? (
                  <View
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 ${palette().radiusSm} ${palette().surfaceRaised}`}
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
                    class={`flex-row items-center gap-1.5 px-2 py-0.5 ${palette().radiusSm} ${palette().surfaceRaised}`}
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

        {/* Top: 120Hz Native Commit Graph + Resizable Bottom Selected Commit File Diff */}
        <View class="relative flex-1 min-h-0 min-w-0">
          <ResizablePanelGroup
            axis="vertical"
            handleClass={palette().resizeHandleClass}
            handleThumbClass={palette().resizeThumbClass}
          >
            <ResizablePanel minSize={140} class="relative flex-col min-w-0">
              <NativeCommitGraph
                reduceMotion={reduceMotion()}
                class="flex-1 min-h-0"
                graphId={props.scope.graphId()}
                revision={props.scope.graphRevision()}
                selectedOid={props.scope.selectedCommitOid()}
                onSelectCommit={(e: { oid: string; subject: string }) => {
                  closeFloatingCommitMenu();
                  void props.scope.inspectCommit(e.oid);
                }}
                onContextCommit={(e: {
                  oid: string;
                  subject: string;
                  x?: number;
                  y?: number;
                  viewportWidth?: number;
                  viewportHeight?: number;
                  windowX?: number;
                  windowY?: number;
                  windowWidth?: number;
                  windowHeight?: number;
                  parentOids?: string[];
                  childOids?: string[];
                  firstParentParentOids?: string[];
                }) => {
                  if (props.scope.selectedCommitOid() !== e.oid) {
                    void props.scope.inspectCommit(e.oid);
                  }
                  openFloatingCommitMenu({
                    repoId: props.scope.repoId,
                    oid: e.oid,
                    subject: e.subject,
                    x: e.windowX ?? e.x ?? 280,
                    y: e.windowY ?? e.y ?? 160,
                    windowWidth: e.windowWidth ?? 1240,
                    windowHeight: e.windowHeight ?? 760,
                    parentOids: e.parentOids,
                    childOids: e.childOids,
                    firstParentParentOids: e.firstParentParentOids,
                  });
                }}
              />
            </ResizablePanel>

            {/* Bottom Split: Selected Commit File Diff (keeps <NativeDiffView> mounted across file switches) */}
            <ResizablePanel
              size={historyDiffHeight()}
              minSize={HISTORY_DIFF_HEIGHT.min}
              maxSize={HISTORY_DIFF_HEIGHT.max}
              fixed={true}
              visible={hasCommitDiff()}
              onResize={({ size }: { size: number }) => setHistoryDiffHeight(size)}
              class={`flex-col min-w-0 ${palette().canvas}`}
            >
              {() => {
                if (!hasCommitDiff()) return null;
                if (waitingForFile()) {
                  return (
                    <View class={`flex-1 items-center justify-center ${palette().canvas}`}>
                      <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("cd.loading")}</Text>
                    </View>
                  );
                }
                return (
                  <View class={`flex-1 flex-col min-h-0 ${palette().canvas}`}>
                    <View
                      class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border} ${palette().surface}`}
                    >
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <Badge
                          label={() => props.scope.selectedCommitOid().slice(0, 7)}
                          tone="accent"
                        />
                        <Text class={`text-[13px] font-mono truncate ${palette().text}`}>
                          {() => props.scope.selectedCommitFilePath()}
                        </Text>
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <View
                          class={`flex-row items-center gap-0.5 p-[2px] rounded-full ${
                            palette().mode === "dark" ? palette().canvas : palette().surfaceSoft
                          }`}
                        >
                          <View
                            onPress={() => setDiffLayout("split")}
                            class={`px-2.5 h-[24px] items-center justify-center rounded-full cursor-pointer ${
                              diffLayout() === "split"
                                ? `${palette().surfaceRaised} shadow-sm`
                                : palette().hoverSurface
                            }`}
                          >
                            <Text
                              class={`text-[12px] leading-tight whitespace-nowrap ${
                                diffLayout() === "split"
                                  ? `font-medium ${palette().text}`
                                  : palette().textMuted
                              }`}
                            >
                              {() => t("dw.split")}
                            </Text>
                          </View>
                          <View
                            onPress={() => setDiffLayout("unified")}
                            class={`px-2.5 h-[24px] items-center justify-center rounded-full cursor-pointer ${
                              diffLayout() === "unified"
                                ? `${palette().surfaceRaised} shadow-sm`
                                : palette().hoverSurface
                            }`}
                          >
                            <Text
                              class={`text-[12px] leading-tight whitespace-nowrap ${
                                diffLayout() === "unified"
                                  ? `font-medium ${palette().text}`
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
                            const fp = props.scope.selectedCommitFilePath();
                            const o = props.scope.selectedCommitOid();
                            if (fp && o) {
                              GitCrest.openDiffWindow(props.scope.repoId, fp, "commit", o, "", "");
                            }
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
                        ) : !props.scope.commitDiffSessionId() ? (
                          <DiffPlaceholder
                            error={props.scope.commitDiffError()}
                            retry={() => void props.scope.openCommitFileDiff(
                              props.scope.selectedCommitOid(), props.scope.selectedCommitFilePath(), true,
                            )}
                          />
                        ) : (
                          <NativeDiffView
                            reduceMotion={reduceMotion()}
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
