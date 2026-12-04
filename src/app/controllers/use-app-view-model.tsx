import { Suspense, useMemo, type ReactNode } from "react";
import { describeApiError, type DisplayError } from "../../shared/i18n/api-errors";
import { notify } from "../../shared/notices/notice-store";
import { getGitCrestBridge } from "../../api/bridge";
import { createPaletteCommands, type CommandPaletteCommand } from "../commands/palette-commands";
import { CommitInspector } from "../../pages/workspace/CommitInspector";
import { WorkspaceDiffPanel } from "../../pages/workspace/WorkspaceDiffPanel";
import { ariaShortcut, resetZoom, THEME_CYCLE, zoomIn, zoomOut } from "../../features/settings";
import { getRepositoryDisplayName } from "../../shared/lib/repository-display-name";
import { isComposerVisible } from "../../features/commits";
import { DETAILS_WIDTH } from "../../features/repositories";
import {
  buildCommitActionContext,
  buildHeadIdentity,
  CommitActionsMenu,
  isFullGitObjectId,
  type CommitActionContextBase,
  type CommitActionIntent,
  type CommitFileNavigation,
  type HeadIdentity,
} from "../../features/history";
import type { WorkflowHeadIdentity } from "../../features/workflows";
import { currentPipelineSource } from "../../features/pipelines";
import { CommitGraph } from "./lazy-views";
import { useStableCallback } from "./app-domains";

import type { Shell } from "./use-app-shell";
import type { Connection } from "./use-app-connection";
import type { Repositories } from "./use-app-repositories";
import type { DiffArea } from "./use-app-diff";
import type { Work } from "./use-app-work";
import type { Actions } from "./use-app-actions";

const EMPTY_COMMANDS: CommandPaletteCommand[] = [];

export function useAppViewModel(ctx: Shell & Connection & Repositories & DiffArea & Work & Actions) {
  const { repositoryReadable, setHistoryReadErrors, setPipelineRunSource, activeBranches, activeDiffKey, activeStatus, activeStatusLoading, addDiffSelectionToCommit, amendCommit, apiRef, branchSwitcher, canCommit, changeWorkspaceMode, cloneSubmission, closeInspector, closeRepositoryTab, commitBusy, commitChanges, commitDescription, commitMessage, commitSummary, connected, copyCommitSha, detailsWidth, diffQuery, diffState, diffTarget, diffViewPreferences, fetchRepository, focusMode, hasActiveRepositoryTask, hasActiveStagingTask, hasConflicts, historyFileOid, historyFilePath, historyRequests, inspectorOverlay, isMacPlatform, mode, nextTheme, openCommitFileDiff, openDiffWindow, openExternally, openFileDiff, openPullDialog, openPushDialog, openTagEditor, page, refreshRepositoryStatus, rememberGraphScroll, repositoryOpening, requestDiscard, requestShelfComposer, reviewableFiles, selectCommit, selectedCommit, selectedFilePath, selectedRepository, setCommitAssistantOpen, setCommitMessage, setCompareRequest, setCreateBranchAt, setDetailsWidth, setFocusMode, setHistoryBranch, setLocalBranchAction, setPage, setReflogOpen, setSettingsView, setSidebarHidden, setSubmodulesOpen, setWorktreeFrom, shortcuts, shownHistoryBranch, stageChanges, stageSelectedChanges, stagedCount, stagingBusy, structureQuery, t, theme, toggleFocusMode, toggleInspector, toggleSidebar, undoRecentOperation, updateDiffViewPreferences, workflowDialog, workingCount, workspaceSession } = ctx;

  const commands = ctx.paletteOpen ? createPaletteCommands({
    t,
    shortcuts,
    isMacPlatform,
    page: page === "welcome" ? "welcome" : "workspace",
    mode: mode === "history" ? "history" : "changes",
    connected,
    repository: selectedRepository
      ? { repoId: selectedRepository.repoId, availability: repositoryReadable ? selectedRepository.availability : "missing", head: selectedRepository.head, branch: selectedRepository.branch, detached: selectedRepository.detached }
      : undefined,
    hasActiveRepositoryTask,
    hasBranches: Boolean(activeBranches),
    pipelineSource: currentPipelineSource(activeBranches),
    stagedCount,
    workingCount,
    hasConflicts,
    commitBusy,
    canCommit,
    hasCommitMessage: Boolean(commitSummary.trim()),
    selectedCommit: isFullGitObjectId(selectedCommit) ? selectedCommit : undefined,
    hasDiffTarget: Boolean(diffTarget),
    hasSelectedFile: Boolean(selectedFilePath),
    activeStatusLoading,
    themeDetail: t("cmd.themeDetail", { current: t(`theme.${theme}`), next: t(`theme.${THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length]}`) }),
    run: {
      showWelcome: () => setPage("welcome"),
      showWorkspace: () => setPage("workspace"),
      openAppearance: () => setSettingsView({ section: "appearance" }),
      nextTheme,
      openRepository: () => { void repositoryOpening.chooseAndOpenLocal(); },
      initializeRepository: () => { void repositoryOpening.chooseAndInitializeLocal(); },
      cloneRepository: () => cloneSubmission.openDialog(),
      openBranchSwitcher: branchSwitcher.openSwitcher,
      createBranchAt: setCreateBranchAt,
      checkoutCommit: branchSwitcher.checkoutCommit,
      resetToCommit: (oid) => workflowDialog.openReset(oid),
      renameCurrentBranch: (name) => setLocalBranchAction({ name, mode: "rename" }),
      newWorktreeFrom: (oid) => setWorktreeFrom({ oid, label: oid.slice(0, 7) }),
      merge: (oid) => { if (selectedRepository) workflowDialog.open(selectedRepository.repoId, oid, "merge"); },
      cherryPick: (oid) => { if (selectedRepository) workflowDialog.open(selectedRepository.repoId, oid, "cherryPick"); },
      revert: (oid) => { if (selectedRepository) workflowDialog.open(selectedRepository.repoId, oid, "revert"); },
      createTag: openTagEditor,
      reset: () => workflowDialog.openReset(),
      rebase: workflowDialog.openRebase,
      fetch: () => { void fetchRepository(); },
      pull: () => openPullDialog(),
      push: () => openPushDialog(),
      pushOptions: () => { void openPushDialog(undefined, undefined, false, true); },
      pullOptions: () => { void openPullDialog(undefined, true); },
      commit: () => { void commitChanges("commit"); },
      commitAndPush: () => { void commitChanges("commitAndPush"); },
      stageAll: () => { void stageChanges("stageAll"); },
      undo: () => { void undoRecentOperation(); },
      refreshStatus: (repoId) => { void refreshRepositoryStatus(repoId, true); },
      openDiff: () => changeWorkspaceMode("changes"),
      searchCommits: (repoId) => {
        if (mode === "changes") changeWorkspaceMode("history");
        setFocusMode(false);
        historyRequests.focusSearch(repoId);
      },
      shelve: (repoId) => requestShelfComposer(repoId),
      openSettings: () => setSettingsView({}),
      openAiAssistant: () => setCommitAssistantOpen(true),
      showView: changeWorkspaceMode,
      toggleSidebar,
      toggleInspector,
      toggleFocusMode,
      toggleDiffView: () => updateDiffViewPreferences((current) => ({ sideBySide: !current.sideBySide })),
      zoomIn,
      zoomOut,
      zoomReset: resetZoom,
      showReflog: () => setReflogOpen(true),
      showSubmodules: () => setSubmodulesOpen(true),
      compare: setCompareRequest,
      runPipeline: (source) => setPipelineRunSource(source),
      openInEditor: () => { if (selectedRepository) void openExternally("editor", selectedRepository.repoId); },
      openInTerminal: () => { if (selectedRepository) void openExternally("terminal", selectedRepository.repoId); },
      manageRemotes: () => { changeWorkspaceMode("history"); setSidebarHidden("history", false); setFocusMode(false); },
      closeTab: closeRepositoryTab,
    },
  }) : EMPTY_COMMANDS;

  const composerVisible = isComposerVisible({
    inChangesView: mode === "changes" && !focusMode,
    statusReady: Boolean(activeStatus),
    stagedCount,
    workingCount,
    draft: `${commitSummary}${commitDescription}`,
    amend: amendCommit,
  });

  const currentBranch = useMemo(
    () => activeBranches?.branches?.find((branch) => branch.kind === "local" && branch.isCurrent),
    [activeBranches],
  );

  const commitActionContextBase = useMemo<CommitActionContextBase | undefined>(() => {
    if (!selectedRepository) return undefined;
    return {
      repoId: selectedRepository.repoId,
      head: buildHeadIdentity(selectedRepository, currentBranch),
      connected,
      repositoryReadable,
      hasActiveRepositoryTask,
      hasConflicts,
      historyScope: shownHistoryBranch?.name,
    };
  }, [connected, currentBranch, hasActiveRepositoryTask, hasConflicts, repositoryReadable, selectedRepository, shownHistoryBranch?.name]);

  const toWorkflowHeadIdentity = (head: HeadIdentity): WorkflowHeadIdentity => (
    head.kind === "branch"
      ? { kind: "branch", fullRef: head.fullRef }
      : head.kind === "detached"
        ? { kind: "detached" }
        : { kind: "unborn" }
  );

  const dispatchCommitAction = useStableCallback((intent: CommitActionIntent) => {
    if (intent.action === "copySha") {
      void copyCommitSha(intent.targetOid);
      return;
    }
    const activeRepo = ctx.selectedRepositoryRef.current;
    if (!activeRepo || activeRepo.repoId !== intent.repoId) return;
    switch (intent.action) {
      case "compareWithHead":
        setCompareRequest({ base: intent.targetOid, head: "HEAD", workingTree: false });
        break;
      case "compareWithWorkingTree":
        setCompareRequest({ base: intent.targetOid, workingTree: true });
        break;
      case "cherryPick":
      case "merge":
      case "revert": {
        const expectedHeadOid = intent.expectedHead.kind === "unborn" ? undefined : intent.expectedHead.oid;
        const requiresReview = intent.action === "revert"
          || (intent.action === "cherryPick" && (intent.targetParentCount ?? 0) > 1);
        workflowDialog.open(
          intent.repoId,
          intent.targetOid,
          intent.action,
          undefined,
          requiresReview,
          toWorkflowHeadIdentity(intent.expectedHead),
          expectedHeadOid,
        );
        break;
      }
      case "checkout":
        branchSwitcher.checkoutCommit(intent.targetOid);
        break;
      case "createBranch":
        setCreateBranchAt(intent.targetOid);
        break;
      case "createTag":
        openTagEditor(intent.targetOid);
        break;
      case "createWorktree":
        setWorktreeFrom({ oid: intent.targetOid, label: intent.targetOid.slice(0, 7) });
        break;
      case "createPatch": {
        const client = apiRef.current;
        if (!client) break;
        void client.getRepositoryCommitPatch(intent.repoId, intent.targetOid).then(async (patch) => {
          const bridge = getGitCrestBridge();
          if (bridge?.saveTextFile) {
            const result = await bridge.saveTextFile({
              defaultName: patch.suggestedFilename,
              content: patch.content,
              title: t("hv.createPatch"),
            });
            if (result.saved) notify.success(t("hv.patchSaved", { path: result.path }));
            return;
          }
          const blob = new Blob([patch.content], { type: "text/x-patch;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = patch.suggestedFilename;
          link.click();
          URL.revokeObjectURL(url);
          notify.success(t("hv.patchSaved", { path: patch.suggestedFilename }));
        }).catch((error: unknown) => {
          notify.error(describeApiError(error, t("hv.patchFailed")));
        });
        break;
      }
      case "interactiveRebaseFromHere": {
        const baseParent = intent.targetParentOids?.[0];
        if (baseParent) {
          workflowDialog.openRebaseOnto(baseParent, { targetOid: intent.targetOid, action: "pick" }, intent.repoId);
        }
        break;
      }
      case "rewordCommit": {
        const baseParent = intent.targetParentOids?.[0];
        if (baseParent) {
          workflowDialog.openRebaseOnto(baseParent, { targetOid: intent.targetOid, action: "reword" }, intent.repoId);
        }
        break;
      }
      case "editCommit": {
        const baseParent = intent.targetParentOids?.[0];
        if (baseParent) {
          workflowDialog.openRebaseOnto(baseParent, { targetOid: intent.targetOid, action: "edit" }, intent.repoId);
        }
        break;
      }
      case "squashCommit": {
        if (intent.targetGrandparentOid) {
          workflowDialog.openRebaseOnto(intent.targetGrandparentOid, { targetOid: intent.targetOid, action: "squash" }, intent.repoId);
        }
        break;
      }
      case "fixupCommit": {
        if (intent.targetGrandparentOid) {
          workflowDialog.openRebaseOnto(intent.targetGrandparentOid, { targetOid: intent.targetOid, action: "fixup" }, intent.repoId);
        }
        break;
      }
      case "dropCommit": {
        const baseParent = intent.targetParentOids?.[0];
        if (baseParent) {
          workflowDialog.openRebaseOnto(baseParent, { targetOid: intent.targetOid, action: "drop" }, intent.repoId);
        }
        break;
      }
      case "undoLastCommit": {
        const parentOid = intent.targetParentOids?.[0];
        if (parentOid) {
          workflowDialog.openReset(parentOid, intent.repoId, "soft");
        }
        break;
      }
      case "reset":
        workflowDialog.openReset(intent.targetOid, intent.repoId);
        break;
    }
  });

  const inspectorSize = useMemo(
    () => ({ width: detailsWidth, min: DETAILS_WIDTH.min, max: DETAILS_WIDTH.max, label: t("app.resizeDetails"), onResize: setDetailsWidth }),
    [detailsWidth, setDetailsWidth, t],
  );

  const changesIndex = useMemo(
    () => reviewableFiles.findIndex((file) => file.path === selectedFilePath),
    [reviewableFiles, selectedFilePath],
  );

  const selectedReviewable = changesIndex >= 0 ? reviewableFiles[changesIndex] : undefined;

  function openReviewableFile(index: number) {
    const file = reviewableFiles[index];
    if (file) openFileDiff(file.path, file.scopes[0]);
  }

  const stableLoadLfsAvailability = useStableCallback(() => apiRef.current!.getGitLfsStatus());
  const stableLoadImage = useStableCallback((side: "old" | "new") => {
    const target = diffTarget!;
    return apiRef.current!.getRepositoryImage(selectedRepository!.repoId, {
      path: target.path,
      scope: target.scope,
      side,
      ...(target.scope === "commit" && target.commitOid ? { commitOid: target.commitOid } : {}),
      ...(diffState.document?.originalPath ? { originalPath: diffState.document.originalPath } : {}),
    });
  });
  const stableChangeDiffScope = useStableCallback((scope: "workingTree" | "index") => {
    if (diffTarget) openFileDiff(diffTarget.path, scope);
  });
  const stableToggleFocusMode = useStableCallback(toggleFocusMode);
  const stableResolveConflicts = useStableCallback(() => {
    if (selectedRepository) void ctx.openRepositoryConflicts(selectedRepository.repoId);
  });
  const stableRetryDiff = useStableCallback(() => diffQuery.retry());
  const stableRetryStructure = useStableCallback(() => structureQuery.retry());
  const stableStageSelection = useStableCallback(stageSelectedChanges);
  const stableDiscardSelection = useStableCallback(requestDiscard);
  const stableCommitSelection = useStableCallback(addDiffSelectionToCommit);
  const stableOpenDiffWindow = useStableCallback((path: string, scope: "workingTree" | "index" | "commit", oid?: string) => {
    void openDiffWindow(path, scope, oid);
  });
  const stableOpenPrevReviewable = useStableCallback(() => openReviewableFile(changesIndex - 1));
  const stableOpenNextReviewable = useStableCallback(() => openReviewableFile(changesIndex + 1));

  const savedPatchDiffPreferences = useMemo(
    () => ({ ...diffViewPreferences, layout: "hunks" as const }),
    [diffViewPreferences],
  );
  const diffStructureSource = useMemo(
    () => ({ state: structureQuery.state, activeKey: structureQuery.activeKey, retry: stableRetryStructure }),
    [stableRetryStructure, structureQuery.activeKey, structureQuery.state],
  );
  const changesFileNavigation = useMemo<CommitFileNavigation | undefined>(
    () => (changesIndex >= 0
      ? { index: changesIndex, total: reviewableFiles.length, onPrevious: stableOpenPrevReviewable, onNext: stableOpenNextReviewable }
      : undefined),
    [changesIndex, reviewableFiles.length, stableOpenNextReviewable, stableOpenPrevReviewable],
  );
  const changesStatusBadge = useMemo(
    () => (selectedReviewable ? { code: selectedReviewable.kind === "modified" ? "M" : selectedReviewable.kind === "added" ? "A" : selectedReviewable.kind === "deleted" ? "D" : selectedReviewable.kind === "renamed" ? "R" : selectedReviewable.kind === "copied" ? "C" : selectedReviewable.kind === "typeChanged" ? "T" : selectedReviewable.kind === "untracked" ? "?" : selectedReviewable.kind === "ignored" ? "!" : "U", kind: selectedReviewable.kind } : undefined),
    [selectedReviewable],
  );
  const changesScopeOptions = useMemo(
    () => (selectedReviewable && selectedReviewable.scopes.length > 1
      ? { available: selectedReviewable.scopes, onChange: stableChangeDiffScope }
      : undefined),
    [selectedReviewable, stableChangeDiffScope],
  );

  function renderDiffPanel(target: NonNullable<typeof diffTarget>, extra: { status?: { code: string; kind: string }; fileMissing?: boolean; scopes?: Array<"workingTree" | "index">; fileNavigation?: CommitFileNavigation }) {
    const resolvedStatus = extra.status ?? (target.scope !== "commit" ? changesStatusBadge : undefined);
    const resolvedScopes = extra.scopes
      ? (extra.scopes.length > 1 && target.scope !== "commit"
        ? (extra.scopes === selectedReviewable?.scopes ? changesScopeOptions : { available: extra.scopes, onChange: stableChangeDiffScope })
        : undefined)
      : undefined;
    return <WorkspaceDiffPanel
      loadLfsAvailability={apiRef.current ? stableLoadLfsAvailability : undefined}
      loadImage={!target.shelfId && apiRef.current && selectedRepository ? stableLoadImage : undefined}
      scopeOptions={resolvedScopes}
      path={target.path}
      scope={target.scope}
      commitOid={target.commitOid}
      status={resolvedStatus}
      activeDiffKey={activeDiffKey}
      diffState={diffState}
      fileMissing={extra.fileMissing}
      selectionDisabled={stagingBusy || hasActiveStagingTask || commitBusy}
      fileNavigation={extra.fileNavigation}
      focusMode={focusMode}
      shortcuts={shortcuts}
      isMacPlatform={isMacPlatform}
      diffViewPreferences={target.shelfId ? savedPatchDiffPreferences : diffViewPreferences}
      savedPatch={Boolean(target.shelfId)}
      onChangeDiffViewPreferences={updateDiffViewPreferences}
      onToggleFocusMode={stableToggleFocusMode}
      onResolveConflicts={selectedRepository ? stableResolveConflicts : undefined}
      onRetryDiff={stableRetryDiff}
      structureSource={target.shelfId ? undefined : diffStructureSource}
      onStageSelection={stableStageSelection}
      onDiscardSelection={stableDiscardSelection}
      onCommitSelection={stableCommitSelection}
      onOpenDiffWindow={target.shelfId ? undefined : stableOpenDiffWindow}
    />;
  }

  function renderCommitGraph(renderError?: (error: DisplayError, retry: () => void) => ReactNode) {
    if (!selectedRepository || !apiRef.current) return null;
    if (!isFullGitObjectId(selectedRepository.head)) {
      return <div className="viewEmpty"><h2>{selectedRepository.head ? t("main.connectingHistory") : t("hv.noCommits")}</h2><p>{t("hv.noCommitsHint")}</p>{!selectedRepository.head && <button className="secondaryButton" type="button" onClick={() => changeWorkspaceMode("changes")}>{t("hv.openChanges")}</button>}</div>;
    }
    return <Suspense fallback={<div className="graphViewport" role="status" aria-live="polite">{t("main.loadingHistory")}</div>}>
      <CommitGraph
        key={`${selectedRepository.repoId}:${mode}`}
        api={apiRef.current}
        repoId={selectedRepository.repoId}
        renderError={renderError}
        onReadError={(error) => setHistoryReadErrors((current) => {
          if (current[selectedRepository.repoId] === (error || undefined)) return current;
          const next = { ...current };
          if (error) next[selectedRepository.repoId] = error;
          else delete next[selectedRepository.repoId];
          return next;
        })}
        selectedOid={selectedCommit}
        initialScrollTop={workspaceSession.tabs[selectedRepository.repoId]?.graphScrollTop || 0}
        refreshKey={historyRequests.refreshKey}
        focusSearchRequest={historyRequests.searchFocusRequest}
        searchShortcut={ariaShortcut(shortcuts.searchCommits, isMacPlatform)}
        onFocusSearchHandled={historyRequests.markSearchFocusHandled}
        pathFilterRequest={historyRequests.pathFilterRequest}
        onPathFilterHandled={historyRequests.markPathFilterHandled}
        branchScope={shownHistoryBranch?.name}
        onClearBranchScope={() => setHistoryBranch(undefined)}
        onScrollPosition={rememberGraphScroll}
        onSelect={selectCommit}
        commitActionContext={commitActionContextBase}
        onCommitAction={dispatchCommitAction}
      />
    </Suspense>;
  }

  function renderCommitActions(oid: string) {
    if (!commitActionContextBase) return null;
    return <CommitActionsMenu
      context={buildCommitActionContext(commitActionContextBase, { oid })}
      onAction={dispatchCommitAction}
    />;
  }

  function renderInspector() {
    if (!selectedRepository) return null;
    // The changes under the graph already list the commit's files and actions.
    return <CommitInspector
      repository={selectedRepository}
      selectedCommit={selectedCommit}
      api={apiRef.current}
      overlay={inspectorOverlay}
      showFiles={false}
      selectedFilePath={historyFileOid === selectedCommit ? historyFilePath : undefined}
      openTagRequest={historyRequests.tagEditorRequest}
      shortcuts={shortcuts}
      isMacPlatform={isMacPlatform}
      onClose={closeInspector}
      onOpenFile={openCommitFileDiff}
      onOpenDiffWindow={(path, oid) => void openDiffWindow(path, "commit", oid)}
      onTagRequestHandled={historyRequests.markTagEditorHandled}
      onUseMessage={setCommitMessage}
      draftHasText={Boolean(commitMessage.trim())}
    />;
  }

  const paletteContext = page === "welcome"
    ? t("app.ctxWelcome")
    : selectedRepository
      ? t("app.ctxWorkspace", { name: getRepositoryDisplayName(selectedRepository.path) })
      : t("app.ctxNoRepo");
  return { commands, composerVisible, currentBranch, inspectorSize, changesIndex, selectedReviewable, changesFileNavigation, changesStatusBadge, openReviewableFile, renderDiffPanel, renderCommitGraph, renderCommitActions, renderInspector, paletteContext };
}

export type ViewModel = ReturnType<typeof useAppViewModel>;
