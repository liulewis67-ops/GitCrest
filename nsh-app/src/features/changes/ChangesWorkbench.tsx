// Changes Workbench: Zero-copy viewport-sliced status file tree (O(1) pure-memory commit selection,
// group/folder selection, file context menu), CommitWorkbench, 120Hz NativeDiffView / ImageDiffView,
// interactive line staging, Blame strip, standalone DiffWindow pop-out, and AST StructureOutline.

import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, NativeDiffView, type VirtualStatusRow } from "../../api/native";
import { Badge, Button, ContextMenu, IconButton, type MenuActionItem } from "../../components";
import {
  activeRepository,
  collapseUnchanged,
  diffLayout,
  fullFileDiffMode,
  ignoreWhitespace,
  inspectorVisible,
  openDialog,
  pushNotice,
  sidebarVisible,
  toggleCollapseUnchanged,
  toggleDiffLayout,
  toggleFullFileDiffMode,
  toggleIgnoreWhitespace,
  type RepoWorkspaceScope,
} from "../../stores";
import { gitStatusTextColor, palette } from "../../theme/tokens";
import { ImageDiffView } from "../diff/ImageDiffView";
import { StructureOutline } from "../diff/StructureOutline";
import { ShelfCenter, StashList } from "../shelves/ShelvesStashPanel";
import { CommitWorkbench } from "./CommitWorkbench";

function joinRepoPath(repoPath: string, relPath: string): string {
  const root = repoPath.replace(/[\\/]+$/, "");
  const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(root);
  return isWin ? `${root}\\${relPath.replace(/\//g, "\\")}` : `${root}/${relPath}`;
}

export interface ChangesWorkbenchProps {
  scope: RepoWorkspaceScope;
}

export function ChangesWorkbench(props: ChangesWorkbenchProps) {
  const contextRow = signal<VirtualStatusRow | null>(null);
  const railFooterTab = signal<"commit" | "shelves" | "stash">("commit");

  function fileMenuItems(row: VirtualStatusRow): MenuActionItem[] {
    const repo = activeRepository();
    const fullPath = repo ? joinRepoPath(repo.path, row.path) : row.path;
    const scopeName = row.staged && !row.unstaged ? "index" : "workingTree";
    return [
      {
        id: "open-diff",
        label: "Open Diff",
        onSelect: () => void props.scope.openFileDiff(row.path, scopeName),
      },
      {
        id: "open-diff-window",
        label: "Open in Standalone Diff Window ↗",
        onSelect: () => {
          GitCrest.openDiffWindow(props.scope.repoId, row.path, scopeName, "", "", "");
        },
      },
      {
        id: "stage-toggle",
        label: row.staged && !row.unstaged ? "Unstage File" : "Stage File",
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
        label: "Shelve File Changes...",
        disabled: row.untracked && !row.staged && !row.unstaged,
        onSelect: () =>
          openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [row.path] }),
      },
      {
        id: "ignore",
        label: "Add to Ignore Rules (.gitignore)...",
        onSelect: () =>
          openDialog({ kind: "ignoreRule", repoId: props.scope.repoId, path: row.path }),
      },
      {
        id: "discard",
        label: row.untracked ? "Delete Untracked File..." : "Discard Changes...",
        danger: true,
        separatorBefore: true,
        onSelect: () =>
          openDialog({ kind: "discardFile", repoId: props.scope.repoId, path: row.path }),
      },
      {
        id: "copy-rel",
        label: "Copy Relative Path",
        separatorBefore: true,
        onSelect: () => {
          GitCrest.copyToClipboard(row.path);
          pushNotice("info", "Copied path", row.path);
        },
      },
      {
        id: "copy-full",
        label: "Copy Full Path",
        onSelect: () => {
          GitCrest.copyToClipboard(fullPath);
          pushNotice("info", "Copied full path", fullPath);
        },
      },
      {
        id: "reveal",
        label: "Reveal in File Explorer",
        onSelect: () => {
          GitCrest.revealInFolder(fullPath);
        },
      },
    ];
  }

  return (
    <View class="flex-1 flex-row min-h-0 min-w-0">
      {/* Left Rail: Zero-Copy Virtual Status Tree + CommitWorkbench */}
      {() =>
        sidebarVisible() ? (
          <View
            class={() =>
              `w-80 border-r ${palette().border} ${palette().surface} flex-col min-h-0`
            }
          >
            {/* Filter & View Controls */}
            <View
              class={() =>
                `flex-row items-center justify-between px-2.5 py-2 border-b ${palette().border} gap-1`
              }
            >
              <Input
                class={() =>
                  `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                }
                placeholder="Filter changed files..."
                value={() => props.scope.statusSummary().filterQuery}
                onChange={({ value }: { value: string }) => props.scope.setFilter(value)}
              />
              <Button
                label={() => (props.scope.statusSummary().treeMode ? "Tree" : "Flat")}
                size="xs"
                onPress={() =>
                  props.scope.setFilter(
                    props.scope.statusSummary().filterQuery,
                    !props.scope.statusSummary().treeMode,
                  )
                }
              />
              <IconButton icon="↻" onPress={() => void props.scope.refreshStatus(true)} />
              <IconButton icon="↩" onPress={() => void props.scope.undoRecent()} />
            </View>

            {/* Selection & Bulk Staging Bar */}
            <View
              class={() =>
                `flex-row items-center justify-between px-2.5 py-1 border-b ${palette().border} ${palette().surfaceSoft}`
              }
            >
              <Text class={() => `text-[11px] ${palette().textMuted}`}>
                {() =>
                  `${props.scope.statusSummary().selectedCount}/${props.scope.statusSummary().totalFiles} sel`
                }
              </Text>
              <View class="flex-row items-center gap-1">
                <Button
                  label="All"
                  size="xs"
                  variant="ghost"
                  onPress={() => props.scope.selectAllForCommit(true)}
                />
                <Button
                  label="None"
                  size="xs"
                  variant="ghost"
                  onPress={() => props.scope.selectAllForCommit(false)}
                />
                <Button
                  label="Stage"
                  size="xs"
                  variant="ghost"
                  onPress={() => void props.scope.stageAll()}
                />
                <Button
                  label="Shelve"
                  size="xs"
                  variant="ghost"
                  onPress={() =>
                    openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [] })
                  }
                />
              </View>
            </View>

            {/* File Context Menu Overlay (if open) */}
            {() => {
              const target = contextRow();
              if (!target) return null;
              return (
                <View class="relative z-40">
                  <View
                    class={() =>
                      `px-2.5 py-1 border-b ${palette().border} ${palette().accentSoftBg} flex-row items-center justify-between`
                    }
                  >
                    <Text class={() => `text-[11px] font-medium ${palette().accentText}`}>
                      Actions: {target.label}
                    </Text>
                    <Button
                      label="✕"
                      size="xs"
                      variant="ghost"
                      onPress={() => contextRow.set(null)}
                    />
                  </View>
                  <ContextMenu
                    open={() => Boolean(contextRow())}
                    items={() => fileMenuItems(target)}
                    onClose={() => contextRow.set(null)}
                  />
                </View>
              );
            }}

            {/* Viewport-Sliced Status Rows */}
            <Scroll class="flex-1 min-h-0">
              {() => {
                const rows = props.scope.visibleStatusRows();
                if (rows.length === 0) {
                  return (
                    <View class="p-6 items-center flex-col gap-1">
                      <Text class={() => `text-xs font-medium ${palette().textSecondary}`}>
                        Working tree clean
                      </Text>
                      <Text class={() => `text-[11px] ${palette().textMuted}`}>
                        No uncommitted changes match the current filter.
                      </Text>
                    </View>
                  );
                }
                return rows.map((row) => {
                  const indentPx = Math.min(row.depth, 6) * 12 + 8;

                  if (row.kind === "group") {
                    const groupLabel =
                      row.group === "conflicted"
                        ? "Conflicts"
                        : row.group === "staged"
                          ? "Staged Changes"
                          : row.group === "unstaged"
                            ? "Unstaged Changes"
                            : "Untracked Files";
                    return (
                      <View
                        key={row.rowId}
                        class={() =>
                          `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
                        }
                      >
                        <View
                          onPress={() => props.scope.toggleRowExpanded(row.rowId)}
                          class="flex-row items-center gap-1.5 flex-1"
                        >
                          <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
                            {`${row.expanded ? "▾" : "▸"} ${groupLabel}`}
                          </Text>
                          <Badge
                            label={String(row.fileCount)}
                            tone={row.group === "conflicted" ? "danger" : "default"}
                          />
                        </View>
                        {row.group !== "conflicted" ? (
                          <View class="flex-row items-center gap-1">
                            <Button
                              label="✓"
                              size="xs"
                              variant="ghost"
                              onPress={() => props.scope.toggleGroupSelection(row.group, "", true)}
                            />
                            <Button
                              label="○"
                              size="xs"
                              variant="ghost"
                              onPress={() => props.scope.toggleGroupSelection(row.group, "", false)}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  }

                  if (row.kind === "dir") {
                    return (
                      <View
                        key={row.rowId}
                        style={{ paddingLeft: indentPx }}
                        class={() =>
                          `flex-row items-center justify-between pr-2.5 py-1 border-b ${palette().border}`
                        }
                      >
                        <View
                          onPress={() => props.scope.toggleRowExpanded(row.rowId)}
                          class="flex-row items-center gap-1 flex-1 min-w-0"
                        >
                          <Text class={() => `text-[11px] ${palette().textSecondary}`}>
                            {`${row.expanded ? "▾" : "▸"} ${row.label}`}
                          </Text>
                          <Text class={() => `text-[10px] ${palette().textMuted}`}>
                            ({row.fileCount})
                          </Text>
                        </View>
                        {row.group !== "conflicted" ? (
                          <Button
                            label="✓"
                            size="xs"
                            variant="ghost"
                            onPress={() =>
                              props.scope.toggleGroupSelection(row.group, row.path, true)
                            }
                          />
                        ) : null}
                      </View>
                    );
                  }

                  const isSelectedFile = () => props.scope.selectedFilePath() === row.path;
                  const openScope = row.staged && !row.unstaged ? "index" : "workingTree";
                  return (
                    <View
                      key={row.rowId}
                      style={{ paddingLeft: indentPx }}
                      onContextMenu={() => contextRow.set(row)}
                      class={() =>
                        `flex-row items-center gap-1.5 pr-2 py-1 border-b ${palette().border} ${
                          isSelectedFile() ? palette().accentSoftBg : ""
                        }`
                      }
                    >
                      {!row.conflicted ? (
                        <View
                          onPress={() => props.scope.toggleCommitSelection(row.path)}
                          class={() =>
                            `w-4 h-4 rounded border items-center justify-center ${
                              row.selectedForCommit
                                ? `${palette().accentBg} border-[#6db6d8]`
                                : palette().borderStrong
                            }`
                          }
                        >
                          <Text class="text-[10px] font-bold text-[#10232c]">
                            {row.selectedForCommit ? "✓" : ""}
                          </Text>
                        </View>
                      ) : (
                        <View class="w-4 h-4" />
                      )}

                      <Text
                        class={() =>
                          `text-[11px] font-mono font-semibold w-4 ${gitStatusTextColor(row.statusCode)}`
                        }
                      >
                        {row.statusCode}
                      </Text>

                      <View
                        onPress={() => void props.scope.openFileDiff(row.path, openScope)}
                        class="flex-1 min-w-0"
                      >
                        <Text class={() => `text-xs ${palette().text}`}>{row.label}</Text>
                      </View>

                      <View
                        onPress={() => contextRow.set(row)}
                        class="px-1 py-0.5 rounded"
                      >
                        <Text class={() => `text-[11px] ${palette().textMuted}`}>⋯</Text>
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
                  class={() =>
                    `flex-row items-center justify-between px-2.5 py-1 border-t ${palette().border} ${palette().surfaceSoft}`
                  }
                >
                  <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                    Rows {off + 1}–{end} / {total}
                  </Text>
                  <View class="flex-row items-center gap-1">
                    <Button
                      label="Prev"
                      size="xs"
                      disabled={() => off === 0}
                      onPress={() => props.scope.setViewportOffset(off - 100)}
                    />
                    <Button
                      label="Next"
                      size="xs"
                      disabled={() => end >= total}
                      onPress={() => props.scope.setViewportOffset(off + 100)}
                    />
                  </View>
                </View>
              );
            }}

            {/* Tabbed Left-Rail Footer: Commit | Shelves | Stash */}
            <View
              class={() =>
                `flex-row items-center gap-1 px-2 py-1 border-t ${palette().border} ${palette().surfaceSoft}`
              }
            >
              <Button
                label="Commit"
                size="xs"
                active={() => railFooterTab() === "commit"}
                onPress={() => railFooterTab.set("commit")}
              />
              <Button
                label="Shelves"
                size="xs"
                active={() => railFooterTab() === "shelves"}
                onPress={() => railFooterTab.set("shelves")}
              />
              <Button
                label="Stash"
                size="xs"
                active={() => railFooterTab() === "stash"}
                onPress={() => railFooterTab.set("stash")}
              />
            </View>
            {() => {
              const tab = railFooterTab();
              if (tab === "shelves") return <ShelfCenter scope={props.scope} />;
              if (tab === "stash") return <StashList scope={props.scope} />;
              return <CommitWorkbench scope={props.scope} />;
            }}
          </View>
        ) : null
      }

      {/* Center Diff Stage */}
      <View class="flex-1 flex-col min-w-0 min-h-0">
        {/* Diff Toolbar */}
        <View
          class={() =>
            `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft} gap-2`
          }
        >
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <Text class={() => `text-xs font-mono font-medium ${palette().text}`}>
              {() => props.scope.selectedFilePath() || "Select a file to inspect diff"}
            </Text>
            {() => {
              const st = props.scope.diffStats();
              if (!props.scope.selectedFilePath() || props.scope.imageDiff()) return null;
              return (
                <View class="flex-row items-center gap-1">
                  <Text class={() => `text-[11px] font-mono ${palette().successText}`}>
                    +{st.added}
                  </Text>
                  <Text class={() => `text-[11px] font-mono ${palette().dangerText}`}>
                    -{st.removed}
                  </Text>
                  <Badge label={`${st.rows} rows · ${st.buildMs.toFixed(1)}ms`} />
                </View>
              );
            }}
          </View>

          <View class="flex-row items-center gap-1">
            {() =>
              props.scope.selectedDiffLineCount() > 0 ? (
                <Button
                  label={() =>
                    props.scope.diffScope() === "index"
                      ? `Unstage ${props.scope.selectedDiffLineCount()} Line(s)`
                      : `Stage ${props.scope.selectedDiffLineCount()} Line(s)`
                  }
                  variant="primary"
                  size="xs"
                  onPress={() =>
                    void props.scope.stageSelectedLines(props.scope.diffScope() === "index")
                  }
                />
              ) : null
            }

            <Button
              label="Worktree"
              size="xs"
              active={() => props.scope.diffScope() === "workingTree"}
              onPress={() => {
                const p = props.scope.selectedFilePath();
                if (p) void props.scope.openFileDiff(p, "workingTree");
              }}
            />
            <Button
              label="Staged"
              size="xs"
              active={() => props.scope.diffScope() === "index"}
              onPress={() => {
                const p = props.scope.selectedFilePath();
                if (p) void props.scope.openFileDiff(p, "index");
              }}
            />
            <Button
              label={() => (diffLayout() === "split" ? "Split" : "Unified")}
              size="xs"
              onPress={toggleDiffLayout}
            />
            <Button
              label={() => (fullFileDiffMode() ? "Full" : "Hunks")}
              size="xs"
              active={() => fullFileDiffMode()}
              onPress={() => {
                toggleFullFileDiffMode();
                const p = props.scope.selectedFilePath();
                if (p) void props.scope.openFileDiff(p);
              }}
            />
            <Button
              label="WS"
              size="xs"
              active={() => ignoreWhitespace()}
              onPress={toggleIgnoreWhitespace}
            />
            <Button
              label="Fold"
              size="xs"
              active={() => collapseUnchanged()}
              onPress={toggleCollapseUnchanged}
            />
            <Button
              label="Blame"
              size="xs"
              active={() => props.scope.blameEnabled()}
              onPress={() => void props.scope.toggleBlame()}
            />
            <Button
              label="Diff Window ↗"
              size="xs"
              variant="secondary"
              disabled={() => !props.scope.selectedFilePath()}
              onPress={() => {
                const p = props.scope.selectedFilePath();
                if (p) {
                  GitCrest.openDiffWindow(
                    props.scope.repoId,
                    p,
                    props.scope.diffScope(),
                    "",
                    "",
                    "",
                  );
                }
              }}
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
              class={() =>
                `px-3 py-1 border-b ${palette().border} ${palette().surface} flex-row items-center justify-between`
              }
            >
              <Text class={() => `text-[11px] font-mono ${palette().textSecondary}`}>
                {latest
                  ? `Blame (${lines.length} lines): L${latest.lineNumber} ${latest.shortOid} · ${latest.authorName} — ${latest.summary}`
                  : "Blame enabled (no committed blame history for this file yet)"}
              </Text>
              <Button
                label="Hide"
                size="xs"
                variant="ghost"
                onPress={() => void props.scope.toggleBlame()}
              />
            </View>
          );
        }}

        {/* Primary Diff Surface (ImageDiffView OR 120Hz NativeDiffView) */}
        <View class="flex-1 flex-row min-h-0 min-w-0">
          <View class="flex-1 min-w-0 min-h-0 flex-col">
            {() =>
              props.scope.imageDiff() ? (
                <ImageDiffView diff={() => props.scope.imageDiff()} />
              ) : (
                <NativeDiffView
                  class="flex-1 min-h-0"
                  sessionId={() => props.scope.diffSessionId()}
                  layout={() => diffLayout()}
                  interactiveStaging={true}
                  scrollToLine={() => props.scope.diffScrollLine()}
                  onSelectLine={(e: { selectedCount: number }) => {
                    props.scope.selectedDiffLineCount.set(e.selectedCount);
                  }}
                />
              )
            }
          </View>

          {/* Right AST Structure Outline */}
          {() =>
            inspectorVisible() && props.scope.diffOutline().length > 0 ? (
              <StructureOutline
                items={() => props.scope.diffOutline()}
                onSelectLine={(line) => props.scope.jumpToDiffLine(line)}
              />
            ) : null
          }
        </View>
      </View>
    </View>
  );
}
