// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCrestApiClient, RepositoryResponse, StatusSnapshotResponse } from "../../src/api/client";
import { absoluteFilePath, CommitPanel } from "../../src/pages/workspace/CommitPanel";
import { buildChangeTree } from "../../src/features/changes/model/repository-status-summary";
import { WorkspacePage } from "../../src/pages/workspace/WorkspacePage";
import { HistorySplit } from "../../src/pages/workspace/HistorySplit";
import { CommitChanges } from "../../src/features/history/ui/CommitChanges";
import { CommitActionsMenu } from "../../src/features/history/ui/CommitActionsMenu";
import { defaultShortcutPreferences } from "../../src/features/settings/model/shortcut-preferences";
import { useState } from "react";

afterEach(cleanup);

const repository: RepositoryResponse = { repoId: "repo", path: "C:/repo", head: "a".repeat(40), branch: "main", detached: false, state: "normal", isFavorite: false, lastAccessedAt: 1, availability: "available" };

function renderPage(overrides: Partial<Parameters<typeof WorkspacePage>[0]> = {}) {
  const handlers = {
    onChangeMode: vi.fn(), onOpenPushDialog: vi.fn(), onOpenPullDialog: vi.fn(), onFetchRepository: vi.fn(), onOpenBranchSwitcher: vi.fn(),
    onToggleSidebar: vi.fn(), onToggleInspector: vi.fn(), onOpenTasks: vi.fn(), onResolveConflicts: vi.fn(), onCreateBranchAtHead: vi.fn(), onOpenRepository: vi.fn(), onFetchAllRemotes: vi.fn(),
  };
  render(<WorkspacePage
    repository={repository}
    mode="changes"
    changedFileCount={3}
    conflictCount={0}
    remoteCount={1}
    currentBranch={{ name: "main", fullName: "refs/heads/main", oid: "a".repeat(40), kind: "local", isCurrent: true, isFavorite: false, upstream: "origin/main", upstreamGone: false, ahead: 2, behind: 1 }}
    shortcuts={defaultShortcutPreferences}
    isMacPlatform={false}
    connected
    hasActiveRepositoryTask={false}
    pushDisabledReason=""
    pullDisabledReason=""
    sidebarVisible
    inspectorAvailable={false}
    inspectorOpen={false}
    focusMode={false}
    openingRepository={false}
    {...handlers}
    {...overrides}
  ><div>view</div></WorkspacePage>);
  return handlers;
}

describe("HistorySplit", () => {
  it("puts the graph above the changes and resizes it from the rule between them", () => {
    const onResizeGraph = vi.fn();
    const { rerender } = render(<HistorySplit graph={<section aria-label="Commit graph" />} changes={<section aria-label="Changes" />} graphHeight={320} minGraphHeight={120} maxGraphHeight={1200} label="Resize commit graph" onResizeGraph={onResizeGraph} />);
    const rule = screen.getByRole("separator", { name: "Resize commit graph" });
    expect(rule.getAttribute("aria-orientation")).toBe("horizontal");
    expect(rule.previousElementSibling?.getAttribute("aria-label")).toBe("Commit graph");
    expect(rule.nextElementSibling?.getAttribute("aria-label")).toBe("Changes");
    // The graph sits above the rule, so moving the rule down makes the graph taller.
    fireEvent.keyDown(rule, { key: "ArrowDown" });
    expect(onResizeGraph).toHaveBeenLastCalledWith(336);
    fireEvent.keyDown(rule, { key: "ArrowUp" });
    expect(onResizeGraph).toHaveBeenLastCalledWith(304);

    // Focus mode drops the graph; the changes take the whole column.
    rerender(<HistorySplit changes={<section aria-label="Changes" />} graphHeight={320} minGraphHeight={120} maxGraphHeight={1200} label="Resize commit graph" onResizeGraph={onResizeGraph} />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByRole("region", { name: "Changes" })).toBeDefined();
  });
});

describe("WorkspacePage", () => {
  it("fetches all remotes from the icon immediately after synchronization actions", () => {
    const { onFetchAllRemotes } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Fetch all remotes" }));
    expect(onFetchAllRemotes).toHaveBeenCalledOnce();
    const fetchAll = screen.getByRole("button", { name: "Fetch all remotes" });
    expect(fetchAll.previousElementSibling?.getAttribute("aria-label")).toBe("Synchronize with remotes");
    expect(fetchAll.closest(".repositoryControls")).not.toBeNull();
  });
  it("offers one tab list for the task views and moves between them with arrow keys", () => {
    const { onChangeMode } = renderPage();
    const tabs = within(screen.getByRole("tablist", { name: "Workspace views" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Workspace3", "History"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("workspace-tab-changes");
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(onChangeMode).toHaveBeenCalledWith("history");
    fireEvent.keyDown(tabs[0], { key: "End" });
    expect(onChangeMode).toHaveBeenLastCalledWith("history");
    fireEvent.keyDown(tabs[0], { key: "Home" });
    expect(onChangeMode).toHaveBeenLastCalledWith("changes");
  });

  it("groups Fetch, Pull and Push and states incoming and outgoing commits without changing their names", () => {
    const { onOpenPullDialog } = renderPage();
    const group = screen.getByRole("group", { name: "Synchronize with remotes" });
    const pull = within(group).getByRole("button", { name: "Pull" });
    expect(pull.textContent).toBe("Pull1");
    expect(pull.querySelector("svg")).not.toBeNull();
    expect(pull.getAttribute("title")).toContain("1 incoming commits");
    expect(within(group).getByRole("button", { name: "Push" }).getAttribute("title")).toContain("2 outgoing commits");
    fireEvent.click(pull);
    // No click event leaks into the handler: openPullDialog treats its first argument as a repository ID.
    expect(onOpenPullDialog).toHaveBeenCalledWith();
  });

  it("shows no synchronization buttons when the repository has no remotes", () => {
    renderPage({ remoteCount: 0 });
    expect(screen.queryByRole("group", { name: "Synchronize with remotes" })).toBeNull();
    expect(screen.getByText("No remotes")).toBeDefined();
  });

  it("offers the commit inspector toggle only in views that have one", () => {
    renderPage();
    expect(screen.queryByRole("button", { name: /commit details/ })).toBeNull();
    cleanup();
    const { onToggleInspector } = renderPage({ mode: "history", inspectorAvailable: true });
    fireEvent.click(screen.getByRole("button", { name: "Show commit details" }));
    expect(onToggleInspector).toHaveBeenCalledOnce();
  });

  it("keeps an in-progress operation and conflicts visible in every view", () => {
    const { onOpenTasks, onResolveConflicts } = renderPage({ mode: "history", repository: { ...repository, state: "rebasing" }, conflictCount: 2 });
    const banner = screen.getByText("Rebase in progress").closest(".workspaceBanner") as HTMLElement;
    expect(banner.textContent).toContain("2 conflicted files");
    fireEvent.click(within(banner).getByRole("button", { name: "Open tasks" }));
    expect(onOpenTasks).toHaveBeenCalledOnce();
    fireEvent.click(within(banner).getByRole("button", { name: "Resolve conflicts" }));
    expect(onResolveConflicts).toHaveBeenCalledOnce();
  });

  it("names a detached HEAD instead of a branch", () => {
    renderPage({ repository: { ...repository, branch: null, detached: true } });
    expect(screen.getByText(`Detached at ${"a".repeat(7)}`)).toBeDefined();
    expect(screen.getByText(`Detached HEAD at ${"a".repeat(7)}`)).toBeDefined();
  });

  it("hides the toolbar in focus mode", () => {
    renderPage({ focusMode: true });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("view")).toBeDefined();
  });
});

describe("CommitChanges", () => {
  const oid = "b".repeat(40);
  const detail = { repoId: "repo", oid, parents: ["a".repeat(40)], authorName: "Ada", authorEmail: "ada@example.test", committedAtMs: 1, message: "Add parser\n\nDetails", stats: { filesChanged: 2, insertions: 3, deletions: 1 }, files: [{ path: "src/parser.ts", additions: 2, deletions: 1 }, { path: "README.md", additions: 1, deletions: 0 }] };
  const api = { withSignal: () => ({ getRepositoryCommit: vi.fn(async () => detail) }) } as unknown as GitCrestApiClient;

  it("replaces failed commit content with one retryable error and stops loading", async () => {
    const getRepositoryCommit = vi.fn().mockRejectedValueOnce(new Error("commit unavailable")).mockResolvedValue(detail);
    const failingApi = { withSignal: () => ({ getRepositoryCommit }) } as unknown as GitCrestApiClient;
    const renderDiff = vi.fn(() => <p>stale diff</p>);
    const onReadError = vi.fn();
    const { container } = render(<CommitChanges api={failingApi} repoId="repo" oid={oid} openPath="README.md" openPathOid={oid} onOpenFile={vi.fn()} onOpenDiffWindow={vi.fn()} onReadError={onReadError} renderDiff={renderDiff} />);
    await screen.findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.querySelector(".loadingSpinner")).toBeNull();
    expect(screen.queryByText("stale diff")).toBeNull();
    expect(onReadError).toHaveBeenLastCalledWith(expect.objectContaining({ details: "commit unavailable" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry loading commit" }));
    await screen.findByRole("heading", { name: "Add parser" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getRepositoryCommit).toHaveBeenCalledTimes(2);
    expect(onReadError).toHaveBeenLastCalledWith(undefined);
  });

  it("opens the first file of a newly selected commit, then navigates its files", async () => {
    const onOpenFile = vi.fn();
    const renderDiff = vi.fn((_navigation?: { index: number; total: number; onNext: () => void }) => <p>diff</p>);
    const { rerender } = render(<CommitChanges api={api} repoId="repo" oid={oid} onOpenFile={onOpenFile} onOpenDiffWindow={vi.fn()} renderDiff={renderDiff} />);
    expect(await screen.findByRole("heading", { name: "Add parser" })).toBeDefined();
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("src/parser.ts", oid));

    rerender(<CommitChanges api={api} repoId="repo" oid={oid} openPath="src/parser.ts" openPathOid={oid} onOpenFile={onOpenFile} onOpenDiffWindow={vi.fn()} renderDiff={renderDiff} />);
    expect(screen.getByText("diff")).toBeDefined();
    const navigation = renderDiff.mock.calls[renderDiff.mock.calls.length - 1]?.[0];
    expect(navigation).toMatchObject({ index: 0, total: 2 });
    navigation?.onNext();
    expect(onOpenFile).toHaveBeenLastCalledWith("README.md", oid);
    fireEvent.keyDown(screen.getByRole("button", { name: "Open commit diff for src/parser.ts" }), { key: "ArrowDown" });
    expect(onOpenFile).toHaveBeenLastCalledWith("README.md", oid);
  });

  it("resizes the file list from the rule between it and the diff", async () => {
    const onResize = vi.fn();
    const filesSize = { width: 240, min: 160, max: 560, label: "Resize changed files", onResize };
    const { rerender } = render(<CommitChanges api={api} repoId="repo" oid={oid} openPath="src/parser.ts" openPathOid={oid} filesSize={filesSize} onOpenFile={vi.fn()} onOpenDiffWindow={vi.fn()} renderDiff={() => <p>diff</p>} />);
    const rule = await screen.findByRole("separator", { name: "Resize changed files" });
    expect(rule.previousElementSibling?.getAttribute("aria-label")).toBe("Changed files");
    expect(rule.nextElementSibling?.textContent).toBe("diff");
    expect((rule.parentElement as HTMLElement).style.getPropertyValue("--commit-files-width")).toBe("240px");
    fireEvent.keyDown(rule, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(256);

    // Focus mode hides the list, and the rule with it.
    rerender(<CommitChanges api={api} repoId="repo" oid={oid} openPath="src/parser.ts" openPathOid={oid} filesHidden filesSize={filesSize} onOpenFile={vi.fn()} onOpenDiffWindow={vi.fn()} renderDiff={() => <p>diff</p>} />);
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("keeps the open file when the next commit touches it too", async () => {
    const onOpenFile = vi.fn();
    render(<CommitChanges api={api} repoId="repo" oid={oid} openPath="README.md" openPathOid={"c".repeat(40)} onOpenFile={onOpenFile} onOpenDiffWindow={vi.fn()} renderDiff={() => null} />);
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("README.md", oid));
  });
});

describe("CommitActionsMenu", () => {
  it("keeps commit operations behind one menu and explains why they are unavailable", () => {
    const onWorkflow = vi.fn();
    const onCopySha = vi.fn();
    render(<CommitActionsMenu oid={"d".repeat(40)} workflowDisabledReason="Wait for the current repository task." onWorkflow={onWorkflow} onCreateBranch={vi.fn()} onCreateTag={vi.fn()} onCopySha={onCopySha} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for commit ddddddd" }));
    const menu = screen.getByRole("menu");
    const revert = within(menu).getByRole("menuitem", { name: "Revert Commit" }) as HTMLButtonElement;
    expect(revert.disabled).toBe(true);
    expect(revert.title).toBe("Wait for the current repository task.");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy Commit SHA" }));
    expect(onCopySha).toHaveBeenCalledWith("d".repeat(40));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape and returns focus to its button", () => {
    render(<CommitActionsMenu oid={"d".repeat(40)} onWorkflow={vi.fn()} onCreateBranch={vi.fn()} onCreateTag={vi.fn()} onCopySha={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Actions for commit ddddddd" });
    fireEvent.click(button);
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe("CommitPanel", () => {
  const status = {
    repoId: "repo",
    refreshedAtMs: 1,
    files: [
      { path: "src/a.ts", indexStatus: ".", worktreeStatus: "M", kind: "modified", categories: ["unstaged"], modeChanged: false },
      { path: "src/b.ts", indexStatus: "M", worktreeStatus: "M", kind: "modified", categories: ["staged", "unstaged"], modeChanged: false },
      { path: "c.ts", indexStatus: "M", worktreeStatus: ".", kind: "modified", categories: ["staged"], modeChanged: false },
      { path: "new.txt", indexStatus: "?", worktreeStatus: "?", kind: "untracked", categories: ["untracked"], modeChanged: false },
    ],
  } as StatusSnapshotResponse;

  function renderPanel(overrides: Partial<Parameters<typeof CommitPanel>[0]> = {}) {
    const handlers = { onStageChanges: vi.fn(), onRefreshStatus: vi.fn(), onOpenFileDiff: vi.fn(), onOpenStashFile: vi.fn(), onStashTaskSubmitted: vi.fn(), onShelve: vi.fn(), onShelfTaskSubmitted: vi.fn(), onShelfComposerClosed: vi.fn(), onShelfComposerRequestHandled: vi.fn() };
    function Panel() {
      const [tab, setTab] = useState<Parameters<typeof CommitPanel>[0]["tab"]>("commit");
      return <CommitPanel
      repository={repository}
      status={status}
      statusLoading={false}
      tree={buildChangeTree(status)}
      workingCount={3}
      stagedCount={2}
      hasConflicts={false}
      stagingBusy={false}
      hasActiveStagingTask={false}
      connected
      hasActiveRepositoryTask={false}
      shortcuts={defaultShortcutPreferences}
      isMacPlatform={false}
      tab={tab}
      onTabChange={setTab}
      historyRefreshKey={0}
      shelfComposerRequest={0}
      composer={<p>composer</p>}
      {...handlers}
      {...overrides}
      />;
    }
    render(<Panel />);
    return handlers;
  }

  it("selects and focuses each tab with arrows, Home and End, including wraparound", () => {
    renderPanel();
    const commit = screen.getByRole("tab", { name: "Commit" });
    const shelves = screen.getByRole("tab", { name: "Shelves" });
    const stash = screen.getByRole("tab", { name: "Git Stash" });
    commit.focus();
    for (const [from, key, to] of [
      [commit, "ArrowRight", shelves], [shelves, "ArrowRight", stash], [stash, "ArrowRight", commit],
      [commit, "ArrowLeft", stash], [stash, "Home", commit], [commit, "End", stash],
    ] as const) {
      fireEvent.keyDown(from, { key });
      expect(document.activeElement).toBe(to);
      expect(to.getAttribute("aria-selected")).toBe("true");
      expect(to.tabIndex).toBe(0);
      expect(from.tabIndex).toBe(-1);
      expect(screen.getByRole("tabpanel").id).toBe(to.getAttribute("aria-controls"));
      expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(to.id);
    }
  });

  it("keeps the shelve toolbar action connected to the composer request", () => {
    const { onShelve } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Shelve changes" }));
    expect(onShelve).toHaveBeenCalledOnce();
  });

  it("lists unversioned files separately and toggles local commit selection via checkboxes without staging", () => {
    const { onStageChanges } = renderPanel();
    expect(screen.getByRole("tab", { name: "Commit" }).getAttribute("aria-selected")).toBe("true");
    const changes = screen.getByRole("region", { name: "Changes" });
    expect(within(changes).getByText("3 files")).toBeDefined();
    expect(within(screen.getByRole("region", { name: "Unversioned Files" })).getByText("1 file")).toBeDefined();
    const boxA = within(changes).getByRole("checkbox", { name: "Select src/a.ts" }) as HTMLInputElement;
    const boxB = within(changes).getByRole("checkbox", { name: "Select src/b.ts" }) as HTMLInputElement;
    const boxC = within(changes).getByRole("checkbox", { name: "Select c.ts" }) as HTMLInputElement;
    expect(boxA.checked).toBe(false);
    expect(boxB.checked).toBe(true);
    expect(boxC.checked).toBe(true);
    fireEvent.click(boxA);
    expect(boxA.checked).toBe(true);
    fireEvent.click(boxB);
    expect(boxB.checked).toBe(false);
    fireEvent.click(boxC);
    expect(boxC.checked).toBe(false);
    expect(onStageChanges).not.toHaveBeenCalled();
    expect(screen.getByText("composer")).toBeDefined();
  });

  it("moves through file rows with arrows and toggles local selection with Space", () => {
    const { onStageChanges } = renderPanel();
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".changeTreeFile")];
    const boxB = screen.getByRole("checkbox", { name: "Select src/b.ts" }) as HTMLInputElement;
    const boxC = screen.getByRole("checkbox", { name: "Select c.ts" }) as HTMLInputElement;
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1], { key: " " });
    expect(boxB.checked).toBe(false);
    fireEvent.keyDown(rows[1], { key: "ArrowDown" });
    fireEvent.keyDown(rows[2], { key: " " });
    expect(boxC.checked).toBe(false);
    fireEvent.keyDown(rows[2], { key: "End" });
    expect(document.activeElement).toBe(rows[rows.length - 1]);
    fireEvent.keyDown(rows[rows.length - 1], { key: "Home" });
    expect(document.activeElement).toBe(rows[0]);
    expect(onStageChanges).not.toHaveBeenCalled();
  });

  it("selects or deselects a whole group locally in one update without calling staging APIs", () => {
    const { onStageChanges } = renderPanel();
    const groupBox = screen.getByRole("checkbox", { name: "Select every file in Changes" }) as HTMLInputElement;
    expect(groupBox.indeterminate).toBe(true);
    fireEvent.click(groupBox);
    expect(groupBox.checked).toBe(true);
    expect(groupBox.indeterminate).toBe(false);
    fireEvent.click(groupBox);
    expect(groupBox.checked).toBe(false);
    expect(onStageChanges).not.toHaveBeenCalled();
  });

  it("opens the diff a file has, and folds groups", () => {
    const { onOpenFileDiff } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "modified c.ts" }));
    expect(onOpenFileDiff).toHaveBeenLastCalledWith("c.ts", "index");
    fireEvent.click(screen.getByRole("button", { name: "modified src/b.ts" }));
    expect(onOpenFileDiff).toHaveBeenLastCalledWith("src/b.ts", "workingTree");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Changes" }));
    expect(screen.queryByRole("button", { name: "modified c.ts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getByRole("button", { name: "modified c.ts" })).toBeDefined();
  });

  function openMenu(name: string) {
    fireEvent.contextMenu(screen.getByRole("button", { name }), { clientX: 40, clientY: 60 });
    return screen.getByRole("menu");
  }

  it.each(["toolbar", "menu"])("only adds checked unversioned files through the %s", (action) => {
    const newFile = status.files[3];
    const snapshot = { ...status, files: [...status.files, { ...newFile, path: "other.txt" }, { ...newFile, path: "unchecked.txt" }] };
    const onShelveFiles = vi.fn();
    const { onStageChanges } = renderPanel({ status: snapshot, tree: buildChangeTree(snapshot), onShelveFiles });
    const group = screen.getByRole("checkbox", { name: "Select every file in Unversioned Files" }) as HTMLInputElement;
    fireEvent.click(group);
    expect(group.checked).toBe(true);
    fireEvent.click(group);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select new.txt" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "untracked other.txt" }), { key: " " });
    expect(group.indeterminate).toBe(true);
    const tree = group.closest<HTMLDivElement>(".changeTree")!;
    tree.scrollTop = 80;
    fireEvent.scroll(tree);
    fireEvent.click(screen.getByRole("tab", { name: "Git Stash" }));
    fireEvent.click(screen.getByRole("tab", { name: "Commit" }));
    expect(screen.getByRole("checkbox", { name: "Select new.txt" }).closest(".changeTree")?.scrollTop).toBe(80);
    fireEvent.click(within(openMenu("untracked new.txt")).getByRole("menuitem", { name: "Shelve Changes…" }));
    expect(onShelveFiles).toHaveBeenCalledWith(["new.txt", "other.txt"], "workingTree");
    expect(onStageChanges).not.toHaveBeenCalled();

    const add = action === "menu"
      ? within(openMenu("untracked new.txt")).getByRole("menuitem", { name: "Add selected files to Git (2)" })
      : (() => {
        fireEvent.click(screen.getByRole("button", { name: "More change actions" }));
        return within(screen.getByRole("menu", { name: "More change actions" })).getByRole("menuitem", { name: "Stage selected files (2)" });
      })();
    fireEvent.click(add);
    expect(onStageChanges).toHaveBeenCalledExactlyOnceWith("stagePaths", ["new.txt", "other.txt"]);
  });

  it("offers to add an unversioned file to Git, shelve it, and copy or reveal it", () => {
    const onShelveFiles = vi.fn();
    const onRevealFile = vi.fn();
    const { onStageChanges } = renderPanel({ onShelveFiles, onRevealFile, onRollbackFile: vi.fn(), onShowFileHistory: vi.fn() });
    const menu = openMenu("untracked new.txt");
    expect(menu.getAttribute("aria-label")).toBe("Actions for new.txt");
    expect(within(menu).queryByRole("menuitem", { name: "Rollback…" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Show History" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Add to Git" }));
    expect(onStageChanges).toHaveBeenLastCalledWith("stageFile", "new.txt");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(within(openMenu("untracked new.txt")).getByRole("menuitem", { name: "Shelve Changes…" }));
    expect(onShelveFiles).toHaveBeenLastCalledWith(["new.txt"], "workingTree");
    const reveal = within(openMenu("untracked new.txt")).getByRole("menuitem", { name: /Show in|Reveal in/ });
    fireEvent.click(reveal);
    expect(onRevealFile).toHaveBeenLastCalledWith("C:\\repo\\new.txt");
  });

  it("stages, shelves, rolls back and shows the history of a tracked change", () => {
    const onShelveFiles = vi.fn();
    const onRollbackFile = vi.fn();
    const onShowFileHistory = vi.fn();
    const { onStageChanges } = renderPanel({ onShelveFiles, onRollbackFile, onShowFileHistory });
    let menu = openMenu("modified src/b.ts");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Unstage" }));
    expect(onStageChanges).toHaveBeenLastCalledWith("unstageFile", "src/b.ts");
    fireEvent.click(within(openMenu("modified src/b.ts")).getByRole("menuitem", { name: "Rollback…" }));
    expect(onRollbackFile).toHaveBeenLastCalledWith("src/b.ts");
    fireEvent.click(within(openMenu("modified src/b.ts")).getByRole("menuitem", { name: "Show History" }));
    expect(onShowFileHistory).toHaveBeenLastCalledWith("src/b.ts");
    // A fully staged file has nothing unstaged to roll back, and shelves its staged side.
    menu = openMenu("modified c.ts");
    expect((within(menu).getByRole("menuitem", { name: "Stage" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(menu).getByRole("menuitem", { name: "Rollback…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Shelve Changes…" }));
    expect(onShelveFiles).toHaveBeenLastCalledWith(["c.ts"], "index");
  });

  it("closes the file menu with Escape and returns focus to the file", () => {
    renderPanel({ onShelveFiles: vi.fn(), onOpenDiffWindow: vi.fn() });
    const file = screen.getByRole("button", { name: "modified src/a.ts" });
    const menu = openMenu("modified src/a.ts");
    expect(document.activeElement?.textContent).toBe("Show Diff");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Open in Diff Window");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(file);
  });
});

describe("absoluteFilePath", () => {
  it("joins a repository-relative path with the repository's own separators", () => {
    expect(absoluteFilePath("C:\\work\\repo", "src/a.ts")).toBe("C:\\work\\repo\\src\\a.ts");
    expect(absoluteFilePath("C:/repo/", "src/a.ts")).toBe("C:\\repo\\src\\a.ts");
    expect(absoluteFilePath("\\\\server\\share\\repo", "a.ts")).toBe("\\\\server\\share\\repo\\a.ts");
    expect(absoluteFilePath("/home/me/repo", "src/a.ts")).toBe("/home/me/repo/src/a.ts");
  });
});
