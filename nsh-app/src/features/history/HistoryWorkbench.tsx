// History Workbench: BranchesSidebar + FTS Multi-field Search Toolbar + 120Hz NativeCommitGraph
// + Right-Click CommitActionsMenu (policy-driven) + Inline Commit File Diff + CommitInspector.

import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, NativeCommitGraph, NativeDiffView } from "../../api/native";
import { Badge, Button, ContextMenu, type MenuActionItem } from "../../components";
import {
  buildHeadIdentity,
  resolveCommitActionAvailability,
} from "../../domain/commit-action-policy";
import {
  activeRepository,
  diffLayout,
  inspectorVisible,
  openDialog,
  pushNotice,
  sidebarVisible,
  toggleDiffLayout,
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

  function runSearch() {
    void props.scope.loadHistory(0, 250);
  }

  function clearFilters() {
    props.scope.historySearchQuery.set("");
    props.scope.historyAuthorFilter.set("");
    props.scope.historyPathFilter.set("");
    props.scope.historyBranchFilter.set("");
    void props.scope.loadHistory(0, 250);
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
        label: `Copy Commit SHA (${target.oid.slice(0, 7)})`,
        onSelect: () => {
          GitCrest.copyToClipboard(target.oid);
          pushNotice("info", "Copied commit SHA", target.oid.slice(0, 7));
        },
      },
      {
        id: "copy-subject",
        label: "Copy Commit Subject",
        onSelect: () => {
          GitCrest.copyToClipboard(target.subject);
          pushNotice("info", "Copied commit message");
        },
      },
      {
        id: "create-branch",
        label: "Create Branch Here...",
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
        label: "Create Tag Here...",
        onSelect: () =>
          openDialog({
            kind: "createTag",
            repoId: props.scope.repoId,
            oid: target.oid,
          }),
      },
      {
        id: "checkout-commit",
        label: "Checkout Commit (Detached HEAD)",
        disabled: !availability.checkoutCommit.enabled,
        onSelect: () => void props.scope.switchBranch(target.oid, false, true),
      },
      {
        id: "cherry-pick",
        label: "Cherry-pick Commit...",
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
        label: "Revert Commit...",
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
        label: "Merge Commit into HEAD...",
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
        label: "Interactive Rebase onto Here...",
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
        label: "Compare with HEAD...",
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
        label: "Create Patch (.patch)...",
        onSelect: () => void props.scope.exportCommitPatch(target.oid),
      },
      {
        id: "reset-soft",
        label: "Reset Current Branch Here (Soft)...",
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
        label: "Reset Current Branch Here (Mixed)...",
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
        label: "Reset Current Branch Here (Hard)...",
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
    <View class="flex-1 flex-row min-h-0 min-w-0">
      {/* Left Rail: Branches, Worktrees, Tags & Submodules */}
      {() => (sidebarVisible() ? <BranchesSidebar scope={props.scope} /> : null)}

      {/* Center Column: FTS Search Bar + 120Hz Commit Graph + Inline Selected Commit Diff */}
      <View class="flex-1 flex-col min-w-0 min-h-0">
        {/* Multi-Field SQLite FTS Search & History Tools */}
        <View
          class={() =>
            `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft} gap-1.5`
          }
        >
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <Input
              class={() =>
                `w-44 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="Search message (FTS)..."
              value={() => props.scope.historySearchQuery()}
              onChange={({ value }: { value: string }) => props.scope.historySearchQuery.set(value)}
            />
            <Input
              class={() =>
                `w-32 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="Author..."
              value={() => props.scope.historyAuthorFilter()}
              onChange={({ value }: { value: string }) => props.scope.historyAuthorFilter.set(value)}
            />
            <Input
              class={() =>
                `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="Path..."
              value={() => props.scope.historyPathFilter()}
              onChange={({ value }: { value: string }) => props.scope.historyPathFilter.set(value)}
            />
            <Button label="Search" size="xs" variant="primary" onPress={runSearch} />
            {() =>
              props.scope.historySearchQuery() ||
              props.scope.historyAuthorFilter() ||
              props.scope.historyPathFilter() ||
              props.scope.historyBranchFilter() ? (
                <Button label="Clear" size="xs" variant="ghost" onPress={clearFilters} />
              ) : null
            }
            {() =>
              props.scope.historySearchPending() ? (
                <Badge label="FTS indexing..." tone="warning" />
              ) : null
            }
          </View>

          <View class="flex-row items-center gap-1">
            <Button
              label="Compare"
              size="xs"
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
              label="Reflog"
              size="xs"
              onPress={() => openDialog({ kind: "reflog", repoId: props.scope.repoId })}
            />
            <Button
              label="Submodules"
              size="xs"
              onPress={() => openDialog({ kind: "submodules", repoId: props.scope.repoId })}
            />
            {() =>
              props.scope.historyNextOffset() >= 0 ? (
                <Button
                  label="Load More"
                  size="xs"
                  variant="secondary"
                  onPress={() => void props.scope.loadHistory(props.scope.historyNextOffset(), 250)}
                />
              ) : null
            }
          </View>
        </View>

        {/* Right-Click Commit Actions Context Menu Bar */}
        {() => {
          const target = contextTarget();
          if (!target) return null;
          return (
            <View class="relative z-40">
              <View
                class={() =>
                  `px-3 py-1 border-b ${palette().border} ${palette().accentSoftBg} flex-row items-center justify-between`
                }
              >
                <Text class={() => `text-[11px] font-medium ${palette().accentText}`}>
                  Commit Actions · {target.oid.slice(0, 7)} — {target.subject}
                </Text>
                <Button
                  label="✕"
                  size="xs"
                  variant="ghost"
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

        {/* Top: 120Hz Native Commit Graph */}
        <View class="flex-1 min-h-0 flex-col">
          <NativeCommitGraph
            class="flex-1 min-h-0"
            graphId={() => props.scope.graphId()}
            selectedOid={() => props.scope.selectedCommitOid()}
            onSelectCommit={(e: { oid: string; subject: string }) => {
              contextTarget.set(null);
              void props.scope.inspectCommit(e.oid);
            }}
            onContextCommit={(e: { oid: string; subject: string }) => {
              void props.scope.inspectCommit(e.oid);
              contextTarget.set({ oid: e.oid, subject: e.subject });
            }}
          />
        </View>

        {/* Bottom Split: Selected Commit File Diff Preview */}
        {() => {
          const filePath = props.scope.selectedCommitFilePath();
          const oid = props.scope.selectedCommitOid();
          if (!filePath || !oid) return null;
          return (
            <View
              class={() =>
                `h-72 border-t ${palette().borderStrong} flex-col min-h-0 ${palette().canvas}`
              }
            >
              <View
                class={() =>
                  `flex-row items-center justify-between px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft}`
                }
              >
                <View class="flex-row items-center gap-2">
                  <Badge label={oid.slice(0, 7)} tone="accent" />
                  <Text class={() => `text-xs font-mono ${palette().text}`}>{filePath}</Text>
                </View>
                <View class="flex-row items-center gap-1">
                  <Button
                    label={() => (diffLayout() === "split" ? "Split" : "Unified")}
                    size="xs"
                    onPress={toggleDiffLayout}
                  />
                  <Button
                    label="Diff Window ↗"
                    size="xs"
                    variant="secondary"
                    onPress={() => {
                      GitCrest.openDiffWindow(props.scope.repoId, filePath, "commit", oid, "", "");
                    }}
                  />
                  <Button
                    label="✕"
                    size="xs"
                    variant="ghost"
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
                      sessionId={() => props.scope.commitDiffSessionId()}
                      layout={() => diffLayout()}
                      interactiveStaging={false}
                    />
                  )
                }
              </View>
            </View>
          );
        }}
      </View>

      {/* Right Rail: Commit Inspector */}
      {() => (inspectorVisible() ? <CommitInspector scope={props.scope} /> : null)}
    </View>
  );
}
