// Changes Workbench faithfully restored from v0.1.13 (`CommitPanel.tsx` + `WorkspaceDiffPanel.tsx`):
// Left Commit panel with TOP Commit|Shelves|Stash tabs (2px bottom accent indicator), compact icon toolbar,
// borderless change tree with 18x18 soft status chips + filename/directory hierarchy, and CommitWorkbench below;
// Right Diff stage with 36px header, segmented Unstaged/Staged & Split/Unified switches, grouped Diff Options
// popover, Focus toggle, Blame strip, 120Hz NativeDiffView / ImageDiffView, and AST StructureOutline.

import { computed, effect, host, Scroll, reduceMotion, signal, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { GitCrest, NativeDiffView, type VirtualStatusRow } from "../../api/native";
import {
  Button,
  ContextMenu,
  Icon,
  IconButton,
  makeTooltip,
  Popover,
  SearchField,
  type MenuActionItem,
} from "../../components";
import { t, uiText } from "../../domain/i18n";
import {
  activeRepository,
  collapseUnchanged,
  COMMIT_COMPOSER_HEIGHT,
  commitComposerCollapsedHeight,
  commitComposerExpandedHeight,
  commitDescriptionOpen,
  diffLayout,
  eventMenuPoint,
  focusMode,
  fullFileDiffMode,
  ignoreWhitespace,
  leftRailWidth,
  openDialog,
  openFloatingContextMenu,
  openPathInExternalEditor,
  openPathInExternalTerminal,
  pushNotice,
  rowDiffScope,
  setCommitComposerCollapsedHeight,
  setCommitComposerExpandedHeight,
  setDiffLayout,
  setLeftRailWidth,
  SIDEBAR_WIDTH,
  sidebarVisible,
  toggleCollapseUnchanged,
  toggleFocusMode,
  toggleFullFileDiffMode,
  toggleIgnoreWhitespace,
  type PointerPositionEvent,
  type RepoWorkspaceScope,
} from "../../stores";
import { gitStatusTextColor, palette } from "../../theme/tokens";
import { DiffPlaceholder } from "../diff/DiffPlaceholder";
import { ImageDiffView } from "../diff/ImageDiffView";
import { StructureOutline } from "../diff/StructureOutline";
import { ShelfCenter, StashList } from "../shelves/ShelvesStashPanel";
import { CommitWorkbench } from "./CommitWorkbench";

function joinRepoPath(repoPath: string, relPath: string): string {
  const root = repoPath.replace(/[\\/]+$/, "");
  const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(root);
  return isWin ? `${root}\\${relPath.replace(/\//g, "\\")}` : `${root}/${relPath}`;
}

function splitPathParts(relPath: string): { name: string; dir: string } {
  const slash = relPath.lastIndexOf("/");
  if (slash < 0) return { name: relPath, dir: "" };
  return { name: relPath.slice(slash + 1), dir: relPath.slice(0, slash) };
}

export interface ChangesWorkbenchProps {
  scope: RepoWorkspaceScope;
}

export function ChangesWorkbench(props: ChangesWorkbenchProps) {
  const traceFileScroll = (host.params as Record<string, unknown> | undefined)?.traceWorkspace === true
    ? (event: { offset: { y: number } }) => console.log(`files-scroll y=${event.offset.y}`)
    : undefined;
  const moreMenuOpen = signal(false);
  const diffOptionsOpen = signal(false);
  const outlineVisible = signal(false);
  const hasSelectedFile = computed(() => Boolean(props.scope.selectedFilePath()));

  const hasBothScopes = computed(() => {
    const path = props.scope.selectedFilePath();
    if (!path) return false;
    // The active file may be filtered out or on a different page.
    props.scope.statusSummary().rowsRevision;
    const other = props.scope.diffScope() === "index" ? "workingTree" : "index";
    return GitCrest.statusDiffScope(props.scope.repoId, path, other) === other;
  });

  function openFirstMatch() {
    if (!props.scope.statusSummary().filterQuery.trim()) return;
    const match = props.scope.visibleStatusRows().find((row) => row.kind === "file");
    if (match) void props.scope.openFileDiff(match.path, rowDiffScope(match));
  }

  // Self-heal active diff if Rust evicted the working-tree LRU session while in History or after fs/git events.
  if (props.scope.selectedFilePath()) {
    queueMicrotask(() => {
      const path = props.scope.selectedFilePath();
      if (path) void props.scope.openFileDiff(path, undefined, true);
    });
  }

  // Load Tree-sitter AST structure outline lazily off-thread only when the outline rail is open.
  effect(() => {
    const sid = props.scope.diffSessionId();
    props.scope.diffRevision();
    if (outlineVisible() && sid) {
      void props.scope.loadDiffOutline();
    } else if (!sid) {
      props.scope.diffOutline.set([]);
    }
  });
  const panelTab = signal<"commit" | "shelves" | "stash">("commit");
  const commitAiOpen = signal(false);
  const commitAiHeight = signal<number>(COMMIT_COMPOSER_HEIGHT.aiMin);

  const advisoryExtraHeight = () =>
    (props.scope.statusSummary().hasSensitiveSelected ? 36 : 0) +
    (props.scope.identityMissing() ? 38 : 0) +
    (props.scope.amend() ? 30 : 0) +
    20;

  const effectiveCommitComposerHeight = () => {
    const extra = advisoryExtraHeight();
    if (commitAiOpen()) {
      return Math.max(commitAiHeight(), COMMIT_COMPOSER_HEIGHT.aiMin + extra);
    }
    if (commitDescriptionOpen()) {
      return Math.max(
        commitComposerExpandedHeight() + extra,
        COMMIT_COMPOSER_HEIGHT.autoExpandThreshold + extra + 34,
      );
    }
    return commitComposerCollapsedHeight() + extra;
  };

  const commitComposerMinHeight = () => {
    const extra = advisoryExtraHeight();
    if (commitAiOpen()) return 260 + extra;
    return COMMIT_COMPOSER_HEIGHT.min + extra;
  };

  function handleCommitComposerResize(size: number) {
    const extra = advisoryExtraHeight();
    const normalized = Math.round(size - extra);
    if (commitAiOpen()) {
      commitAiHeight.set(
        Math.min(COMMIT_COMPOSER_HEIGHT.max, Math.max(260, Math.round(size))),
      );
      return;
    }
    if (commitDescriptionOpen()) {
      if (normalized < COMMIT_COMPOSER_HEIGHT.autoCollapseThreshold) {
        commitDescriptionOpen.set(false);
        setCommitComposerCollapsedHeight(COMMIT_COMPOSER_HEIGHT.collapsed);
      } else {
        setCommitComposerExpandedHeight(normalized);
      }
      return;
    }
    if (normalized >= COMMIT_COMPOSER_HEIGHT.autoExpandThreshold) {
      commitDescriptionOpen.set(true);
      setCommitComposerExpandedHeight(normalized);
    } else {
      setCommitComposerCollapsedHeight(normalized);
    }
  }

  function fileMenuItems(row: VirtualStatusRow): MenuActionItem[] {
    const repo = activeRepository();
    const fullPath = repo ? joinRepoPath(repo.path, row.path) : row.path;
    const scopeName = rowDiffScope(row);
    return [
      {
        id: "open-diff",
        label: t("ctx.showDiff"),
        icon: "changes",
        onSelect: () => void props.scope.openFileDiff(row.path, scopeName),
      },
      {
        id: "open-diff-window",
        label: t("ctx.openDiffWindow"),
        icon: "external",
        onSelect: () => {
          GitCrest.openDiffWindow(props.scope.repoId, row.path, scopeName, "", "", "");
        },
      },
      {
        id: "stage-toggle",
        label: row.staged && !row.unstaged ? t("ctx.unstage") : t("ctx.stage"),
        icon: row.staged && !row.unstaged ? "minus" : "plus",
        separatorBefore: true,
        onSelect: () => {
          if (row.staged && !row.unstaged) {
            void props.scope.unstagePaths([row.path]);
          } else {
            void props.scope.stagePaths([row.path]);
          }
        },
      },
      {
        id: "shelve",
        label: t("ctx.shelve"),
        icon: "shelve",
        disabled: row.untracked && !row.staged && !row.unstaged,
        onSelect: () =>
          openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [row.path] }),
      },
      {
        id: "stash",
        label: (() => {
          const selected = GitCrest.selectedCommitPaths(props.scope.repoId);
          const targets =
            selected.includes(row.path) && selected.length > 1 ? selected : [row.path];
          return targets.length > 1
            ? uiText(
                `将选中的 ${targets.length} 个文件加入储藏…`,
                `Stash ${targets.length} selected files…`,
              )
            : uiText("加入储藏 (Stash)…", "Stash file…");
        })(),
        icon: "shelve",
        disabled: row.conflicted,
        onSelect: () => {
          const selected = GitCrest.selectedCommitPaths(props.scope.repoId);
          const targets =
            selected.includes(row.path) && selected.length > 1 ? selected : [row.path];
          openDialog({
            kind: "createStash",
            repoId: props.scope.repoId,
            paths: targets,
            onCreated: () => void props.scope.refreshStatus(true),
          });
        },
      },
      {
        id: "ignore",
        label: t("ctx.ignoreFile"),
        icon: "minus",
        onSelect: () =>
          openDialog({ kind: "ignoreRule", repoId: props.scope.repoId, path: row.path }),
      },
      {
        id: "discard",
        label: row.untracked ? uiText("删除未跟踪文件…", "Delete untracked file…") : t("ctx.rollback"),
        icon: "undo",
        danger: true,
        separatorBefore: true,
        onSelect: () =>
          openDialog({ kind: "discardFile", repoId: props.scope.repoId, path: row.path }),
      },
      {
        id: "copy-rel",
        label: t("ctx.copyRelativePath"),
        icon: "copy",
        separatorBefore: true,
        onSelect: () => {
          GitCrest.copyToClipboard(row.path);
          pushNotice("info", uiText("已复制相对路径", "Copied relative path"), row.path);
        },
      },
      {
        id: "copy-full",
        label: t("ctx.copyPath"),
        icon: "copy",
        onSelect: () => {
          GitCrest.copyToClipboard(fullPath);
          pushNotice("info", uiText("已复制完整路径", "Copied full path"), fullPath);
        },
      },
      {
        id: "open-editor",
        label: uiText("在外部编辑器中打开", "Open in External Editor"),
        icon: "external",
        separatorBefore: true,
        onSelect: () => {
          try {
            openPathInExternalEditor(fullPath);
          } catch (err) {
            pushNotice("error", String(err));
          }
        },
      },
      {
        id: "open-terminal",
        label: uiText("在外部终端中打开", "Open in External Terminal"),
        icon: "terminal",
        onSelect: () => {
          try {
            openPathInExternalTerminal(repo?.path || fullPath);
          } catch (err) {
            pushNotice("error", String(err));
          }
        },
      },
      {
        id: "reveal",
        label: t("ctx.revealExplorer"),
        icon: "folder",
        onSelect: () => {
          GitCrest.revealInFolder(fullPath);
        },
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
        {/* Left Commit Panel (resizable horizontally, v0.1.13 `.commitPanel`) */}
        <ResizablePanel
          size={leftRailWidth()}
          minSize={SIDEBAR_WIDTH.min}
          maxSize={SIDEBAR_WIDTH.max}
          fixed={true}
          visible={sidebarVisible()}
          onResize={({ size }: { size: number }) => setLeftRailWidth(size)}
          class={`${palette().surface} flex-col min-h-0`}
        >
          {/* Top Tool-Window Tabs: Commit | Shelves | Stash (v0.1.13 `.commitPanelTabs`) */}
          <View
            class={`shrink-0 h-[36px] flex-row items-stretch gap-1 px-2 border-b ${palette().border}`}
          >
            {(
              [
                { id: "commit", label: () => t("cp.commitTab") },
                { id: "shelves", label: () => t("nav.shelves") },
                { id: "stash", label: () => uiText("储藏", "Stash") },
              ] as const
            ).map((tab) => (
              <View
                onPress={() => panelTab.set(tab.id)}
                class={`relative flex-row items-center px-2.5 cursor-pointer rounded-t-[4px] ${
                  panelTab() === tab.id ? "" : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] font-semibold ${
                    panelTab() === tab.id ? palette().text : palette().textMuted
                  }`}
                >
                  {() => tab.label()}
                </Text>
                {panelTab() === tab.id ? (
                  <View
                    class={`absolute left-2 right-2 bottom-0 h-[2px] rounded-t-[2px] ${palette().accentBg}`}
                  />
                ) : null}
              </View>
            ))}
          </View>

          {/* Tab Panel Body */}
          {() => {
            const tab = panelTab();
            if (tab === "shelves") {
              return <ShelfCenter scope={props.scope} />;
            }
            if (tab === "stash") {
              return <StashList scope={props.scope} />;
            }

            return (
              <View class="flex-1 min-h-0 min-w-0">
                <ResizablePanelGroup
                  axis="vertical"
                  handleClass={palette().resizeHandleClass}
                  handleThumbClass={palette().resizeThumbClass}
                >
                  {/* Top: Toolbar + Filter + Borderless Change Tree + Optional Pager */}
                  <ResizablePanel minSize={120} class="flex-col min-w-0">
                  {/* Compact Commit Panel Icon Toolbar (v0.1.13 `.commitPanelToolbar`) */}
                  <View
                    class={`relative z-20 flex-row items-center justify-between px-2 py-1 border-b ${palette().border} ${palette().surfaceSoft} gap-1 min-w-0`}
                  >
                    <View class="flex-row items-center gap-0.5 min-w-0">
                      <IconButton
                        svgIcon="refresh"
                        iconSize={14}
                        size="xs"
                        tooltip={() => t("sc.refreshStatus")}
                        onPress={() => void props.scope.refreshStatus(true)}
                      />
                      <IconButton
                        svgIcon="shelve"
                        iconSize={14}
                        size="xs"
                        tooltip={() => t("sc.shelve")}
                        onPress={() =>
                          openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [] })
                        }
                      />
                      <View class={`shrink-0 h-3.5 mx-0.5 border-l ${palette().border}`} />
                      <IconButton
                        svgIcon="undo"
                        iconSize={14}
                        size="xs"
                        tooltip={() => t("sc.undoRecentOperation")}
                        onPress={() => void props.scope.undoRecent()}
                      />
                      {() =>
                        leftRailWidth() >= 270 ? (
                          <Button
                            label={() =>
                              props.scope.statusSummary().treeMode
                                ? uiText("树形", "Tree")
                                : uiText("列表", "Flat")
                            }
                            tooltip={() => uiText("切换树形 / 列表视图", "Toggle Tree / Flat view")}
                            size="xs"
                            variant="ghost"
                            onPress={() =>
                              props.scope.setFilter(
                                props.scope.statusSummary().filterQuery,
                                !props.scope.statusSummary().treeMode,
                              )
                            }
                          />
                        ) : (
                          <IconButton
                            svgIcon={() => (props.scope.statusSummary().treeMode ? "folder" : "tasks")}
                            iconSize={13}
                            size="xs"
                            tooltip={() =>
                              props.scope.statusSummary().treeMode
                                ? uiText("树形视图（点击切换列表）", "Tree view (click for Flat)")
                                : uiText("列表视图（点击切换树形）", "Flat view (click for Tree)")
                            }
                            onPress={() =>
                              props.scope.setFilter(
                                props.scope.statusSummary().filterQuery,
                                !props.scope.statusSummary().treeMode,
                              )
                            }
                          />
                        )
                      }
                    </View>

                    <View class="relative shrink-0 flex-row items-center gap-1">
                      <View
                        class="flex-row items-center gap-1"
                        tooltip={makeTooltip(() => uiText("勾选用于提交的文件数 / 全部变更", "Files selected for commit / all changes"))}
                      >
                        {() => leftRailWidth() >= 270 && props.scope.statusSummary().totalFiles < 1000 ? (
                          <Text class={`text-[12px] ${palette().textSecondary}`}>{() => uiText("已选", "Selected")}</Text>
                        ) : null}
                        <Text class={`text-[12px] font-mono font-semibold ${palette().accentStrongText}`}>
                          {() => `${props.scope.statusSummary().selectedCount}/${props.scope.statusSummary().totalFiles}`}
                        </Text>
                      </View>
                      <IconButton
                        svgIcon="more"
                        iconSize={14}
                        size="xs"
                        tooltip={() => uiText("更多变更操作", "More change actions")}
                        active={() => moreMenuOpen()}
                        onPress={() => moreMenuOpen.set(!moreMenuOpen())}
                      />
                      <ContextMenu
                        open={() => moreMenuOpen()}
                        onClose={() => moreMenuOpen.set(false)}
                        widthClass="w-52"
                        items={() => [
                          {
                            id: "select-all",
                            label: uiText("全选用于提交", "Select all for commit"),
                            icon: "check",
                            onSelect: () => props.scope.selectAllForCommit(true),
                          },
                          {
                            id: "select-none",
                            label: uiText("取消全选", "Unselect all"),
                            icon: "minus",
                            onSelect: () => props.scope.selectAllForCommit(false),
                          },
                          {
                            id: "stage-all",
                            label: t("nav.stageAll"),
                            icon: "plus",
                            separatorBefore: true,
                            onSelect: () => void props.scope.stageAll(),
                          },
                          {
                            id: "unstage-all",
                            label: t("nav.unstageAll"),
                            icon: "minus",
                            onSelect: () => void props.scope.unstageAll(),
                          },
                          {
                            id: "create-stash",
                            label: (() => {
                              const count = props.scope.statusSummary().selectedCount;
                              return count > 0
                                ? uiText(
                                    `创建储藏（已选 ${count} 个文件）…`,
                                    `Create stash (${count} selected)…`,
                                  )
                                : t("stash.create");
                            })(),
                            icon: "shelve",
                            separatorBefore: true,
                            onSelect: () => {
                              const selected = GitCrest.selectedCommitPaths(props.scope.repoId);
                              openDialog({
                                kind: "createStash",
                                repoId: props.scope.repoId,
                                paths: selected.length > 0 ? selected : undefined,
                                onCreated: () => void props.scope.refreshStatus(true),
                              });
                            },
                          },
                        ]}
                      />
                    </View>
                  </View>

                  {/* Integrated Search Filter Row */}
                  <View class="px-2.5 pt-2 pb-1.5">
                    <SearchField
                      size="xs"
                      placeholder={() => uiText("筛选变更文件…", "Filter changed files…")}
                      value={() => props.scope.statusSummary().filterQuery}
                      onChange={(value) => props.scope.setFilter(value)}
                      onSubmit={openFirstMatch}
                    />
                  </View>

                  {/* Borderless Change Tree (v0.1.13 `.changeTree`) */}
                  <Scroll smoothWheel onScroll={traceFileScroll} class="flex-1 min-h-0 px-1.5 pb-2">
                    {() => {
                      const rows = props.scope.visibleStatusRows();
                      if (rows.length === 0) {
                        const summary = props.scope.statusSummary();
                        if (summary.filterQuery && summary.totalFiles > 0) {
                          return (
                            <View class="px-3 py-6 items-center gap-2">
                              <Icon name="search" size={18} tone="muted" />
                              <Text class={`text-[13px] font-semibold ${palette().text}`}>
                                {() => uiText("没有匹配的文件", "No matching files")}
                              </Text>
                              <Button
                                label={() => uiText("清除筛选", "Clear filter")}
                                size="xs"
                                onPress={() => props.scope.setFilter("")}
                              />
                            </View>
                          );
                        }
                        return (
                          <View class="px-3 py-6 flex-col gap-1">
                            <Text class={`text-[12px] ${palette().textMuted}`}>
                              {() => t("cp.noChanges")}
                            </Text>
                          </View>
                        );
                      }
                      return rows.map((row) => {
                        const indentPx = Math.min(row.depth, 6) * 12 + 6;

                        if (row.kind === "group") {
                          const isConflict = row.group === "conflicted";
                          const groupLabel =
                            row.group === "conflicted"
                              ? t("cp.conflicts")
                              : row.group === "staged"
                                ? t("grp.staged")
                                : row.group === "unstaged"
                                  ? t("cp.changes")
                                  : t("cp.unversioned");
                          return (
                            <View class="flex-row items-center justify-between min-h-[30px] px-1.5 mt-1 rounded-[5px] min-w-0">
                              <View
                                onPress={() => props.scope.toggleRowExpanded(row.rowId)}
                                class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden cursor-pointer"
                              >
                                <Icon
                                  name={row.expanded ? "chevronDown" : "chevronRight"}
                                  size={12}
                                  tone="muted"
                                />
                                <Text
                                  class={`text-[13px] font-semibold flex-1 min-w-0 truncate ${
                                    isConflict ? palette().conflictedText : palette().text
                                  }`}
                                >
                                  {groupLabel}
                                </Text>
                                <View
                                  class={`shrink-0 px-1.5 py-0.5 rounded-full ${
                                    isConflict
                                      ? palette().conflictedBg
                                      : row.group === "untracked"
                                        ? palette().mutedChipBg
                                        : palette().accentSoftBg
                                  }`}
                                >
                                  <Text
                                    class={`text-[12px] leading-tight font-mono font-semibold ${
                                      isConflict
                                        ? palette().conflictedText
                                        : row.group === "untracked"
                                          ? palette().textSecondary
                                          : palette().accentStrongText
                                    }`}
                                  >
                                    {String(row.fileCount)}
                                  </Text>
                                </View>
                              </View>
                              {!isConflict ? (
                                <View class="flex-row items-center gap-0.5 ml-1 shrink-0 opacity-60 hover:opacity-100">
                                  <IconButton
                                    svgIcon="check"
                                    iconSize={12}
                                    size="xs"
                                    tooltip={() => uiText("全选该分组文件", "Select all in group")}
                                    onPress={() =>
                                      props.scope.toggleGroupSelection(row.group, "", true)
                                    }
                                  />
                                  <IconButton
                                    svgIcon="minus"
                                    iconSize={12}
                                    size="xs"
                                    tooltip={() => uiText("取消全选该分组文件", "Clear selection in group")}
                                    onPress={() =>
                                      props.scope.toggleGroupSelection(row.group, "", false)
                                    }
                                  />
                                </View>
                              ) : null}
                            </View>
                          );
                        }

                        if (row.kind === "dir") {
                          return (
                            <View
                              style={{ paddingLeft: indentPx }}
                              class={`flex-row items-center justify-between gap-1 pr-1.5 min-h-[25px] mt-1 rounded-[5px] min-w-0 ${palette().hoverSoft}`}
                            >
                              <View
                                onPress={() => props.scope.toggleRowExpanded(row.rowId)}
                                class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden cursor-pointer"
                              >
                                <Icon
                                  name={row.expanded ? "chevronDown" : "chevronRight"}
                                  size={11}
                                  tone="muted"
                                />
                                <Icon name="folder" size={12} tone="muted" />
                                <Text class={`text-[12px] flex-1 min-w-0 truncate ${palette().textMuted}`}>
                                  {row.label}
                                </Text>
                                <Text class={`text-[12px] font-mono shrink-0 opacity-75 ${palette().textMuted}`}>
                                  {String(row.fileCount)}
                                </Text>
                              </View>
                              {row.group !== "conflicted" ? (
                                <View class="shrink-0 opacity-50 hover:opacity-100">
                                  <IconButton
                                    svgIcon="check"
                                    iconSize={11}
                                    size="xs"
                                    tooltip={() => uiText("勾选该目录", "Select directory")}
                                    onPress={() =>
                                      props.scope.toggleGroupSelection(row.group, row.path, true)
                                    }
                                  />
                                </View>
                              ) : null}
                            </View>
                          );
                        }

                        const isSelectedFile = () => props.scope.selectedFilePath() === row.path;
                        const openScope = rowDiffScope(row);
                        const parts = splitPathParts(row.path);
                        const showDir = !props.scope.statusSummary().treeMode && parts.dir;

                        const openFileMenuAt = (event?: PointerPositionEvent) => {
                          const pt = eventMenuPoint(event, 220, 260);
                          openFloatingContextMenu({
                            x: pt.x,
                            y: pt.y,
                            width: 236,
                            items: fileMenuItems(row),
                          });
                        };

                        return (
                          <View
                            style={{ paddingLeft: indentPx }}
                            onContextMenu={(event?: PointerPositionEvent) => openFileMenuAt(event)}
                            class={`relative flex-row items-center gap-0.5 pr-1 min-h-[28px] my-[1px] rounded-[6px] min-w-0 ${
                              isSelectedFile()
                                ? palette().accentSoftBg
                                : palette().hoverSoft
                            }`}
                          >
                            {() => isSelectedFile() ? (
                              <View class={`absolute left-0 top-1 bottom-1 w-[3px] rounded-full pointer-events-none ${palette().accentBg}`} />
                            ) : null}
                            {!row.conflicted ? (
                              <View
                                onPress={() => props.scope.toggleCommitSelection(row.path)}
                                class={`w-[26px] h-[28px] shrink-0 items-center justify-center rounded-[4px] cursor-pointer ${palette().hoverAccentSoft}`}
                              >
                                <View
                                  class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
                                    row.selectedForCommit
                                      ? `${palette().accentBg} ${palette().accentBorder}`
                                      : `${palette().borderStrong} ${palette().canvas}`
                                  }`}
                                >
                                  {row.selectedForCommit ? (
                                    <Icon name="check" size={10} tone="onAccent" />
                                  ) : null}
                                </View>
                              </View>
                            ) : (
                              <View class="w-[26px] h-[28px] shrink-0" />
                            )}

                            {/* Clickable File Identity Area (isolated from checkbox & more button) */}
                            <View
                              tooltip={makeTooltip(row.path)}
                              onPress={() => void props.scope.openFileDiff(row.path, openScope)}
                              class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden min-h-[28px] cursor-pointer"
                            >
                              {/* Clean Monospace Semantic Status Letter (avoids double-box tension beside checkbox) */}
                              <View class="w-[15px] items-center justify-center shrink-0">
                                <Text
                                  class={`text-[12px] leading-tight font-mono font-semibold ${gitStatusTextColor(row.statusCode)}`}
                                >
                                  {row.statusCode}
                                </Text>
                              </View>

                              {/* Filename + optional muted directory */}
                              <View class="flex-row items-baseline gap-1.5 flex-1 min-w-0 overflow-hidden">
                                <Text
                                  class={`text-[13px] ${showDir ? "shrink-0 max-w-[65%]" : "flex-1 min-w-0"} truncate ${
                                    isSelectedFile() ? "font-semibold" : "font-medium"
                                  } ${
                                    row.statusCode === "D"
                                      ? `line-through ${palette().dangerText}`
                                      : palette().text
                                  }`}
                                >
                                  {row.label}
                                </Text>
                                {showDir ? (
                                  <Text class={`text-[12px] flex-1 min-w-0 truncate ${palette().textMuted}`}>
                                    {parts.dir}
                                  </Text>
                                ) : null}
                              </View>

                              {row.staged && row.unstaged ? (
                                <View class={`shrink-0 px-1.5 py-0.5 rounded-full ${palette().surfaceSoft}`}>
                                  <Text class={`text-[12px] leading-tight ${palette().textMuted}`}>
                                    {() => uiText("部分暂存", "Partial")}
                                  </Text>
                                </View>
                              ) : row.staged ? (
                                <View class={`shrink-0 px-1.5 py-0.5 rounded-full ${palette().surfaceSoft}`}>
                                  <Text class={`text-[12px] leading-tight ${palette().textMuted}`}>
                                    {() => t("cp.stagedTag")}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            <View
                              onPress={(event?: PointerPositionEvent) => openFileMenuAt(event)}
                              class={`w-[26px] h-[26px] shrink-0 items-center justify-center rounded-[4px] cursor-pointer opacity-75 hover:opacity-100 ${palette().hoverSurface}`}
                            >
                              <Icon name="more" size={12} tone="muted" />
                            </View>
                          </View>
                        );
                      });
                    }}
                  </Scroll>

                  {/* Zero-Copy Viewport Pager for massive >100-row repos */}
                  {() => {
                    const total = props.scope.statusSummary().visibleRows;
                    if (total <= 100) return null;
                    const off = props.scope.viewportOffset();
                    const end = Math.min(total, off + 100);
                    return (
                      <View
                        class={`flex-row items-center justify-between px-2.5 py-1 border-t ${palette().border} ${palette().surfaceSoft}`}
                      >
                        <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                          {`${off + 1}–${end} / ${total}`}
                        </Text>
                        <View class="flex-row items-center gap-1">
                          <Button
                            label={() => uiText("上一页", "Prev")}
                            size="xs"
                            variant="ghost"
                            disabled={() => off === 0}
                            onPress={() => props.scope.setViewportOffset(off - 100)}
                          />
                          <Button
                            label={() => uiText("下一页", "Next")}
                            size="xs"
                            variant="ghost"
                            disabled={() => end >= total}
                            onPress={() => props.scope.setViewportOffset(off + 100)}
                          />
                        </View>
                      </View>
                    );
                  }}

                  {/* Commit Composer anchored inside left panel (resizable vertically) */}
                  </ResizablePanel>

                  <ResizablePanel
                    size={effectiveCommitComposerHeight()}
                    minSize={commitComposerMinHeight()}
                    maxSize={COMMIT_COMPOSER_HEIGHT.max}
                    fixed={true}
                    onResize={({ size }: { size: number }) => handleCommitComposerResize(size)}
                    class={`flex-col min-w-0 ${palette().surface}`}
                  >
                    <CommitWorkbench
                      scope={props.scope}
                      showDescription={() => commitDescriptionOpen()}
                      onShowDescriptionChange={(open) => {
                        commitDescriptionOpen.set(open);
                        if (open && commitComposerExpandedHeight() < COMMIT_COMPOSER_HEIGHT.expanded) {
                          setCommitComposerExpandedHeight(COMMIT_COMPOSER_HEIGHT.expanded);
                        }
                      }}
                      aiOpen={() => commitAiOpen()}
                      onAiOpenChange={(open) => commitAiOpen.set(open)}
                    />
                  </ResizablePanel>
                </ResizablePanelGroup>
              </View>
            );
          }}
        </ResizablePanel>

        {/* Main Diff Panel (`flex-1`, v0.1.13 `.diffPanel`) */}
        <ResizablePanel minSize={320} class={`flex-col min-h-0 ${palette().canvas}`}>
        {() => {
          if (!hasSelectedFile()) {
            const clean = props.scope.statusSummary().totalFiles === 0;
            return (
              <View class="flex-1 items-center justify-center p-8 flex-col gap-2">
                <View
                  class={`w-[38px] h-[38px] rounded-full items-center justify-center mb-1 ${
                    clean ? palette().successBg : palette().accentSoftBg
                  }`}
                >
                  <Icon
                    name={clean ? "circleCheck" : "changes"}
                    size={18}
                    tone={clean ? "success" : "accentStrong"}
                  />
                </View>
                <Text class={`text-[14px] font-semibold ${palette().text}`}>
                  {clean
                    ? t("cp.noChanges")
                    : uiText("选择一个文件以查看差异", "Select a file to review")}
                </Text>
                <Text class={`text-[13px] ${palette().textMuted}`}>
                  {clean
                    ? uiText(
                        "工作区当前没有未提交的变更。",
                        "Your working tree has no uncommitted changes.",
                      )
                    : uiText(
                        "在左侧提交面板中选择任意变更文件查看差异。",
                        "Choose any changed file in the Commit panel to inspect its diff.",
                      )}
                </Text>
              </View>
            );
          }

          return (
            <View class="flex-1 flex-col min-w-0 min-h-0">
              {/* 36px Diff Panel Header (fine-grained bindings keep <NativeDiffView> mounted in-place) */}
              <View
                class={`relative z-20 h-[36px] flex-row items-center justify-between pl-3 pr-2 border-b ${palette().border} ${palette().surface} gap-2`}
              >
                {/* File Identity + Scope Switch + +/- Stats */}
                <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                  <View
                    tooltip={makeTooltip(() => props.scope.selectedFilePath())}
                    class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden"
                  >
                    <Icon name="changes" size={14} tone="accentStrong" />
                    <Text class={`text-[13px] font-semibold shrink-0 max-w-[65%] truncate ${palette().text}`}>
                      {() => splitPathParts(props.scope.selectedFilePath()).name}
                    </Text>
                    {() => {
                      const dir = splitPathParts(props.scope.selectedFilePath()).dir;
                      return dir ? (
                        <Text class={`text-[12px] font-mono flex-1 min-w-0 truncate ${palette().textMuted}`}>
                          {dir}
                        </Text>
                      ) : null;
                    }}
                  </View>

                  {() => hasBothScopes() ? (
                    <View class={`shrink-0 flex-row items-center p-[2px] rounded-[6px] ${palette().surfaceSoft}`}>
                      {(["workingTree", "index"] as const).map((target) => (
                        <View
                          onPress={() => void props.scope.openFileDiff(props.scope.selectedFilePath(), target)}
                          class={`px-2 h-[24px] items-center justify-center rounded-[4px] cursor-pointer ${
                            props.scope.diffScope() === target ? palette().accentSoftBg : palette().hoverSurface
                          }`}
                        >
                          <Text class={`text-[12px] whitespace-nowrap ${props.scope.diffScope() === target
                            ? `font-semibold ${palette().accentStrongText}` : palette().textSecondary}`}>
                            {() => target === "index" ? t("grp.staged") : t("grp.unstaged")}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text class={`text-[12px] whitespace-nowrap shrink-0 ${palette().textSecondary}`}>
                      {() => props.scope.diffScope() === "index" ? t("grp.staged") : t("grp.unstaged")}
                    </Text>
                  )}

                  {() =>
                    props.scope.diffSessionId() ? (
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <Text class={`text-[12px] font-mono whitespace-nowrap ${palette().successText}`}>
                          {() => `+${props.scope.diffStats().added}`}
                        </Text>
                        <Text class={`text-[12px] font-mono whitespace-nowrap ${palette().dangerText}`}>
                          {() => `-${props.scope.diffStats().removed}`}
                        </Text>
                      </View>
                    ) : null
                  }
                </View>

                {/* Right Controls: Line Staging + Split/Unified + Grouped Diff Options + Pop-out + Focus */}
                <View class="shrink-0 flex-row items-center gap-1.5">
                  {() =>
                    props.scope.diffStaging() ? (
                      <Text class={`text-[12px] whitespace-nowrap font-medium ${palette().accentStrongText}`}>
                        {() => props.scope.diffStaging() === "unstage"
                          ? uiText("正在取消暂存…", "Unstaging…")
                          : uiText("正在暂存…", "Staging…")}
                      </Text>
                    ) : props.scope.selectedDiffLineCount() > 0 ? (
                      <Button
                        label={() =>
                          props.scope.diffScope() === "index"
                            ? uiText(
                                `取消暂存 ${props.scope.selectedDiffLineCount()} 行`,
                                `Unstage ${props.scope.selectedDiffLineCount()}`,
                              )
                            : uiText(
                                `暂存 ${props.scope.selectedDiffLineCount()} 行`,
                                `Stage ${props.scope.selectedDiffLineCount()}`,
                              )
                        }
                        variant="primary"
                        size="xs"
                        onPress={() =>
                          void props.scope.stageSelectedLines(props.scope.diffScope() === "index")
                        }
                      />
                    ) : null
                  }

                  {/* Borderless Soft Pill Toggle: Split | Unified */}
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

                  {/* Grouped Secondary Diff Options Popover (DESIGN.md: Diff options group secondary settings) */}
                  <View class="relative">
                    <Button
                      label={() => t("select.options")}
                      icon="sliders"
                      size="xs"
                      variant="ghost"
                      active={() => diffOptionsOpen()}
                      onPress={() => diffOptionsOpen.set(!diffOptionsOpen())}
                    />
                    <Popover
                      open={() => diffOptionsOpen()}
                      onClose={() => diffOptionsOpen.set(false)}
                      widthClass="w-56"
                    >
                      <View class="flex-col gap-0.5 p-1">
                        <View
                          onPress={() => {
                            toggleFullFileDiffMode();
                            void props.scope.openFileDiff(
                              props.scope.selectedFilePath(),
                              undefined,
                              true,
                            );
                          }}
                          class={`flex-row items-center justify-between px-2.5 py-1.5 rounded-[4px] cursor-pointer ${palette().hoverAccentSoft}`}
                        >
                          <Text class={`text-[13px] ${palette().text}`}>
                            {() => uiText("完整文件视图", "Full-file view")}
                          </Text>
                          <Text
                            class={`text-[12px] font-medium ${
                              fullFileDiffMode() ? palette().accentStrongText : palette().textMuted
                            }`}
                          >
                            {() => (fullFileDiffMode() ? uiText("开", "On") : uiText("关", "Off"))}
                          </Text>
                        </View>
                        <View class={`my-1 border-b ${palette().border}`} />
                        <View
                          onPress={() => {
                            diffOptionsOpen.set(false);
                            void props.scope.toggleBlame();
                          }}
                          class={`flex-row items-center justify-between px-2.5 py-1.5 rounded-[4px] cursor-pointer ${palette().hoverAccentSoft}`}
                        >
                          <Text class={`text-[13px] ${palette().text}`}>
                            {() => uiText("追溯注释 (Blame)", "Blame annotations")}
                          </Text>
                          <Text
                            class={`text-[12px] font-medium ${
                              props.scope.blameEnabled()
                                ? palette().accentStrongText
                                : palette().textMuted
                            }`}
                          >
                            {() =>
                              props.scope.blameEnabled() ? uiText("开", "On") : uiText("关", "Off")
                            }
                          </Text>
                        </View>
                        <View
                          onPress={() => {
                            outlineVisible.set(!outlineVisible());
                            diffOptionsOpen.set(false);
                          }}
                          class={`flex-row items-center justify-between px-2.5 py-1.5 rounded-[4px] cursor-pointer ${palette().hoverAccentSoft}`}
                        >
                          <Text class={`text-[13px] ${palette().text}`}>
                            {() => uiText("代码结构大纲", "Code structure")}
                          </Text>
                          <Text
                            class={`text-[12px] font-medium ${
                              outlineVisible() ? palette().accentStrongText : palette().textMuted
                            }`}
                          >
                            {() => (outlineVisible() ? uiText("开", "On") : uiText("关", "Off"))}
                          </Text>
                        </View>
                      </View>
                    </Popover>
                  </View>

                  <IconButton
                    svgIcon="external"
                    iconSize={14}
                    size="xs"
                    tooltip={() => t("ctx.openDiffWindow")}
                    onPress={() => {
                      const path = props.scope.selectedFilePath();
                      if (!path) return;
                      GitCrest.openDiffWindow(
                        props.scope.repoId,
                        path,
                        props.scope.diffScope(),
                        "",
                        "",
                        "",
                      );
                    }}
                  />

                  <Button
                    label={() => (focusMode() ? t("panel.exitFocus") : t("panel.focus"))}
                    icon={() => (focusMode() ? "minimize" : "maximize")}
                    size="xs"
                    variant="ghost"
                    active={() => focusMode()}
                    onPress={toggleFocusMode}
                  />
                </View>
              </View>

              {/* Optional Blame Summary Strip */}
              {() => {
                if (!props.scope.blameEnabled()) return null;
                const lines = props.scope.blameLines();
                const latest = lines[0];
                return (
                  <View
                    class={`px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between`}
                  >
                    <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                      {latest
                        ? `Blame (${lines.length}): L${latest.lineNumber} ${latest.shortOid} · ${latest.authorName} — ${latest.summary}`
                        : uiText("该文件暂无已提交的追溯记录。", "No committed blame history for this file yet.")}
                    </Text>
                    <IconButton
                      svgIcon="close"
                      iconSize={12}
                      size="xs"
                      onPress={() => void props.scope.toggleBlame()}
                    />
                  </View>
                );
              }}

              {/* Primary Diff Surface */}
              <View class="flex-1 flex-row min-h-0 min-w-0">
                {/* Optional Code Structure Rail (in flow on left of diff like v0.1.13 `.structureOutline`) */}
                {() =>
                  outlineVisible() && props.scope.diffOutline().length > 0 ? (
                    <StructureOutline
                      items={() => props.scope.diffOutline()}
                      onClose={() => outlineVisible.set(false)}
                      onSelectLine={(line) => props.scope.jumpToDiffLine(line)}
                    />
                  ) : null
                }

                <View class="flex-1 min-w-0 min-h-0 flex-col">
                  {() =>
                    props.scope.imageDiff() ? (
                      <ImageDiffView diff={() => props.scope.imageDiff()} />
                    ) : !props.scope.diffSessionId() ? (
                      <DiffPlaceholder
                        error={props.scope.diffError()}
                        retry={() => void props.scope.openFileDiff(props.scope.selectedFilePath(), undefined, true)}
                      />
                    ) : (
                      <NativeDiffView
                        reduceMotion={reduceMotion()}
                        class="flex-1 min-h-0"
                        sessionId={props.scope.diffSessionId()}
                        revision={props.scope.diffRevision()}
                        layout={diffLayout()}
                        interactiveStaging={!props.scope.diffStaging()}
                        scrollToLine={props.scope.diffScrollLine()}
                        hunkActionLabel={
                          props.scope.diffScope() === "index"
                            ? uiText("取消暂存此块", "Unstage hunk")
                            : uiText("暂存此块", "Stage hunk")
                        }
                        onSelectLine={(e: { selectedCount: number }) => {
                          props.scope.selectedDiffLineCount.set(e.selectedCount);
                        }}
                        onStageHunk={(e: { hunkIndex: number }) => {
                          void props.scope.stageHunk(
                            e.hunkIndex,
                            props.scope.diffScope() === "index",
                          );
                        }}
                      />
                    )
                  }
                </View>
              </View>
            </View>
          );
        }}
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
