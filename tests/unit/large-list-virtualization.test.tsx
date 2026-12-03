// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BranchSnapshotResponse, RepositoryResponse, StatusSnapshotResponse } from "../../src/api/client";
import { buildChangeTree } from "../../src/features/changes";
import { EMPTY_SELECTION_STATE } from "../../src/features/commits";
import { readShortcutPreferences } from "../../src/features/settings";
import { BranchesSidebar } from "../../src/pages/workspace/BranchesSidebar";
import { CommitPanel } from "../../src/pages/workspace/CommitPanel";
import { computeVirtualWindow } from "../../src/shared/lib/virtual-window";

afterEach(cleanup);

const REPO: RepositoryResponse = {
  repoId: "repo-big",
  path: "E:/repos/big",
  availability: "available",
  branch: "main",
  head: "0123456789abcdef0123456789abcdef01234567",
  detached: false,
  state: "normal",
  isFavorite: false,
  lastAccessedAt: 1,
};

function makeStatus(fileCount: number): StatusSnapshotResponse {
  return {
    repoId: REPO.repoId,
    refreshedAtMs: 1000,
    files: Array.from({ length: fileCount }, (_, i) => ({
      path: `src/module-${Math.floor(i / 50)}/file-${i}.ts`,
      indexStatus: " ",
      worktreeStatus: "M",
      kind: "modified",
      categories: ["unstaged"],
      modeChanged: false,
    })),
  };
}

function makeBranches(count: number): BranchSnapshotResponse {
  return {
    repoId: REPO.repoId,
    current: "main",
    detached: false,
    branches: Array.from({ length: count }, (_, i) => ({
      name: i === 0 ? "main" : `feature/branch-${i}`,
      fullName: i === 0 ? "refs/heads/main" : `refs/heads/feature/branch-${i}`,
      kind: "local",
      oid: i.toString(16).padStart(40, "0"),
      isCurrent: i === 0,
      isFavorite: false,
      ahead: 0,
      behind: 0,
      upstream: null,
      upstreamGone: false,
      lastActivityAtMs: 1_791_386_400_000 - i * 1000,
    })),
  };
}

describe("PERF-402 large list virtualization", () => {
  it("computes bounded virtual windows independent of total list length", () => {
    const empty = computeVirtualWindow({ totalCount: 0, rowHeight: 28, scrollTop: 0, viewportHeight: 400 });
    expect(empty).toEqual({ first: 0, last: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0 });

    const w1 = computeVirtualWindow({ totalCount: 10_000, rowHeight: 28, scrollTop: 0, viewportHeight: 560, overscan: 10 });
    expect(w1.first).toBe(0);
    expect(w1.last - w1.first).toBeLessThanOrEqual(40);
    expect(w1.topSpacer).toBe(0);
    expect(w1.bottomSpacer).toBe((10_000 - w1.last) * 28);

    const w2 = computeVirtualWindow({ totalCount: 10_000, rowHeight: 28, scrollTop: 140_000, viewportHeight: 560, overscan: 10 });
    expect(w2.first).toBeGreaterThan(4900);
    expect(w2.last - w2.first).toBeLessThanOrEqual(40);
    expect(w2.topSpacer + (w2.last - w2.first) * 28 + w2.bottomSpacer).toBe(w2.totalHeight);
  });

  it("virtualizes CommitPanel for 1000 changed files while preserving collapse and scroll", () => {
    const status = makeStatus(1000);
    const tree = buildChangeTree(status);
    const shortcuts = readShortcutPreferences(null);

    const { container } = render(
      <CommitPanel
        repository={REPO}
        status={status}
        statusLoading={false}
        tree={tree}
        workingCount={1000}
        stagedCount={0}
        hasConflicts={false}
        commitSelection={EMPTY_SELECTION_STATE}
        onToggleCommitFile={vi.fn()}
        onToggleCommitGroup={vi.fn()}
        onSetPartialCommitMode={vi.fn()}
        stagingBusy={false}
        hasActiveStagingTask={false}
        connected
        hasActiveRepositoryTask={false}
        shortcuts={shortcuts}
        isMacPlatform={false}
        tab="commit"
        historyRefreshKey={0}
        shelfComposerRequest={0}
        onTabChange={vi.fn()}
        onStageChanges={vi.fn()}
        onRefreshStatus={vi.fn()}
        onOpenFileDiff={vi.fn()}
        onOpenStashFile={vi.fn()}
        onOpenShelfFile={vi.fn()}
        onCloseSavedFile={vi.fn()}
        onStashTaskSubmitted={vi.fn()}
        onIgnorePath={vi.fn()}
        onOpenDiffWindow={vi.fn()}
        onShelveFiles={vi.fn()}
        onRollbackFile={vi.fn()}
        onShowFileHistory={vi.fn()}
        onRevealFile={vi.fn()}
        onShelve={vi.fn()}
        onShelfTaskSubmitted={vi.fn()}
        onShelfComposerClosed={vi.fn()}
        onShelfComposerRequestHandled={vi.fn()}
      />,
    );

    const virtualWrapper = container.querySelector('[data-virtualized="true"]');
    expect(virtualWrapper).not.toBeNull();
    const renderedFiles = container.querySelectorAll(".changeTreeFile");
    expect(renderedFiles.length).toBeGreaterThan(0);
    expect(renderedFiles.length).toBeLessThan(80);

    // Scrolling updates the visible window to later files.
    const scroller = container.querySelector(".changeTree") as HTMLElement;
    scroller.scrollTop = 28 * 500;
    fireEvent.scroll(scroller);
    const scrolledTexts = [...container.querySelectorAll(".changeTreeFile")].map((el) => el.textContent ?? "");
    expect(scrolledTexts.some((text) => text.includes("file-500.ts"))).toBe(true);

    // Collapse All collapses the group and leaves 0 file rows rendered.
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(container.querySelectorAll(".changeTreeFile").length).toBe(0);
  });

  it("virtualizes BranchesSidebar for 500 branches and narrows cleanly on filter", () => {
    const snapshot = makeBranches(500);
    const shortcuts = readShortcutPreferences(null);

    const { container } = render(
      <BranchesSidebar
        repository={REPO}
        branches={snapshot}
        orderedBranches={snapshot.branches}
        branchesLoading={false}
        remotesLoading={false}
        remoteActionBusy={false}
        remoteDisabledReason=""
        connected
        hasActiveRepositoryTask={false}
        historyRefreshKey={0}
        shortcuts={shortcuts}
        isMacPlatform={false}
        onSelectBranch={vi.fn()}
        onManageAccounts={vi.fn()}
        onRefreshBranches={vi.fn()}
        onOpenBranchSwitcher={vi.fn()}
        onDeleteRemoteBranch={vi.fn()}
        onSwitchBranch={vi.fn()}
        onCheckoutRemoteBranch={vi.fn()}
        onMergeBranch={vi.fn()}
        onRebaseOnto={vi.fn()}
        onCreateBranchFrom={vi.fn()}
        onCopyBranchName={vi.fn()}
        onOpenWorktree={vi.fn()}
        onNewWorktreeForBranch={vi.fn()}
        onNewWorktreeFrom={vi.fn()}
        onRemoveWorktree={vi.fn()}
        onWorktreePruneStarted={vi.fn()}
        onManageBranch={vi.fn()}
        onToggleBranchFavorite={vi.fn()}
        onRefreshRemotes={vi.fn()}
        onAddRemote={vi.fn()}
        onSetRemoteUrl={vi.fn()}
        onDeleteRemote={vi.fn()}
        onSetDefaultRemote={vi.fn()}
        onSetBranchUpstream={vi.fn()}
      />,
    );

    expect(container.querySelector('.branchList[data-virtualized="true"]')).not.toBeNull();
    const renderedBranches = container.querySelectorAll(".branchItem");
    expect(renderedBranches.length).toBeGreaterThan(0);
    expect(renderedBranches.length).toBeLessThan(80);

    // Filtering narrows the list and finds a distant branch immediately.
    const filterInput = screen.getByRole("searchbox");
    fireEvent.change(filterInput, { target: { value: "branch-499" } });
    expect(container.querySelectorAll(".branchItem").length).toBe(1);
    expect(screen.getByText("feature/branch-499")).toBeDefined();
  });
});
