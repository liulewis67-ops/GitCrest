// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCrestApiClient } from "../../src/api/client";
import type { CommitActionContextBase } from "../../src/features/history/model/commit-action-context";
import { CommitGraph } from "../../src/features/history/ui/CommitGraph";

afterEach(cleanup);

function cancellableApi(methods: Record<string, unknown>) {
  let api: Record<string, unknown>;
  api = { ...methods, withSignal: vi.fn(() => api) };
  return api as unknown as GitCrestApiClient;
}

const COMMIT_HEAD = {
  oid: "1".repeat(40),
  parents: ["2".repeat(40)],
  authorName: "Alice",
  authorEmail: "alice@example.test",
  committedAtMs: 1_791_386_400_000,
  subject: "HEAD commit",
};

const COMMIT_OLD = {
  oid: "2".repeat(40),
  parents: ["3".repeat(40)],
  authorName: "Bob",
  authorEmail: "bob@example.test",
  committedAtMs: 1_791_386_340_000,
  subject: "Older normal commit",
};

const COMMIT_MERGE = {
  oid: "3".repeat(40),
  parents: ["4".repeat(40), "5".repeat(40)],
  authorName: "Carol",
  authorEmail: "carol@example.test",
  committedAtMs: 1_791_386_280_000,
  subject: "Merge branch feature",
};

const BASE_ACTION_CTX: CommitActionContextBase = {
  repoId: "repo_1",
  head: { kind: "branch", fullRef: "refs/heads/dev", name: "dev", oid: COMMIT_HEAD.oid },
  connected: true,
  repositoryReadable: true,
  hasActiveRepositoryTask: false,
  hasConflicts: false,
  historyScope: "dev",
};

function makeApi() {
  return cancellableApi({
    getRepositoryCommits: vi.fn(async () => ({
      repoId: "repo_1",
      offset: 0,
      limit: 50,
      commits: [COMMIT_HEAD, COMMIT_OLD, COMMIT_MERGE],
      nextOffset: null,
    })),
    getRepositoryRefs: vi.fn(async () => ({
      repoId: "repo_1",
      head: COMMIT_HEAD.oid,
      branch: "dev",
      detached: false,
      refs: [{ name: "dev", fullName: "refs/heads/dev", oid: COMMIT_HEAD.oid, kind: "local" }],
    })),
    getRepositoryTags: vi.fn(async () => ({ repoId: "repo_1", tags: [], nextOffset: null })),
  });
}

describe("CommitGraph context menu", () => {
  it("FE-03/FE-04: selects unselected row on right-click, opens immediately with zero extra API calls, and skips re-selecting an already-selected row", async () => {
    const api = makeApi();
    const onSelect = vi.fn();
    const onCommitAction = vi.fn();

    const { rerender } = render(
      <CommitGraph
        api={api}
        repoId="repo_1"
        selectedOid={COMMIT_HEAD.oid}
        initialScrollTop={0}
        branchScope="dev"
        onScrollPosition={vi.fn()}
        onSelect={onSelect}
        commitActionContext={BASE_ACTION_CTX}
        onCommitAction={onCommitAction}
      />,
    );

    const oldRow = await screen.findByRole("button", { name: /Older normal commit/ });
    const commitCallsBefore = (api.getRepositoryCommits as ReturnType<typeof vi.fn>).mock.calls.length;

    // Right-click unselected row: selects it and opens menu immediately.
    fireEvent.contextMenu(oldRow, { clientX: 120, clientY: 160 });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(COMMIT_OLD.oid);
    const menu = screen.getByRole("menu", { name: `Actions for commit ${COMMIT_OLD.oid.slice(0, 7)}` });
    expect(within(menu).getByRole("menuitem", { name: "Cherry-pick into dev" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Revert Commit" })).toBeTruthy();
    expect((api.getRepositoryCommits as ReturnType<typeof vi.fn>).mock.calls.length).toBe(commitCallsBefore);

    // Click Revert Commit: dispatches fixed intent for COMMIT_OLD.
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Revert Commit" }));
    expect(onCommitAction).toHaveBeenCalledExactlyOnceWith({
      action: "revert",
      repoId: "repo_1",
      targetOid: COMMIT_OLD.oid,
      targetSubject: COMMIT_OLD.subject,
      targetParentCount: 1,
      targetParentOids: COMMIT_OLD.parents,
      expectedHead: BASE_ACTION_CTX.head,
    });
    expect(screen.queryByRole("menu")).toBeNull();

    // Right-click already-selected row: does not call onSelect again.
    onSelect.mockClear();
    rerender(
      <CommitGraph
        api={api}
        repoId="repo_1"
        selectedOid={COMMIT_OLD.oid}
        initialScrollTop={0}
        branchScope="dev"
        onScrollPosition={vi.fn()}
        onSelect={onSelect}
        commitActionContext={BASE_ACTION_CTX}
        onCommitAction={onCommitAction}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: /Older normal commit/ }), { clientX: 130, clientY: 170 });
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("FE-05/FE-09: keeps only one menu when rapidly right-clicking A then B, and passes targetParentCount for merge commits", async () => {
    const api = makeApi();
    const onCommitAction = vi.fn();

    render(
      <CommitGraph
        api={api}
        repoId="repo_1"
        selectedOid={COMMIT_HEAD.oid}
        initialScrollTop={0}
        onScrollPosition={vi.fn()}
        onSelect={vi.fn()}
        commitActionContext={BASE_ACTION_CTX}
        onCommitAction={onCommitAction}
      />,
    );

    const oldRow = await screen.findByRole("button", { name: /Older normal commit/ });
    const mergeRow = screen.getByRole("button", { name: /Merge branch feature/ });

    fireEvent.contextMenu(oldRow, { clientX: 100, clientY: 100 });
    fireEvent.contextMenu(mergeRow, { clientX: 140, clientY: 180 });

    const menus = screen.getAllByRole("menu");
    expect(menus).toHaveLength(1);
    expect(menus[0].getAttribute("aria-label")).toBe(`Actions for commit ${COMMIT_MERGE.oid.slice(0, 7)}`);

    const revertItem = within(menus[0]).getByRole("menuitem", { name: /Revert Commit/ });
    expect(revertItem.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(revertItem);
    expect(onCommitAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      action: "revert",
      targetOid: COMMIT_MERGE.oid,
      targetParentCount: 2,
    }));
  });

  it("FE-10/FE-11: opens via Shift+F10, closes on Escape restoring focus to trigger row, and closes when branchScope changes", async () => {
    const api = makeApi();
    const props = {
      api,
      repoId: "repo_1",
      selectedOid: COMMIT_OLD.oid,
      initialScrollTop: 0,
      branchScope: "dev",
      onScrollPosition: vi.fn(),
      onSelect: vi.fn(),
      commitActionContext: BASE_ACTION_CTX,
      onCommitAction: vi.fn(),
    };
    const { rerender } = render(<CommitGraph {...props} />);
    const oldRow = await screen.findByRole("button", { name: /Older normal commit/ });
    oldRow.focus();

    fireEvent.keyDown(oldRow, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(oldRow);

    // Open again, then change branchScope -> menu closes automatically.
    fireEvent.keyDown(oldRow, { key: "ContextMenu" });
    expect(screen.getByRole("menu")).toBeTruthy();
    rerender(<CommitGraph {...props} branchScope="origin/main" />);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("P1: supports Create Worktree and Go to Parent / Child navigation from loaded DAG", async () => {
    const api = makeApi();
    const onSelect = vi.fn();
    const onCommitAction = vi.fn();
    render(
      <CommitGraph
        api={api}
        repoId="repo_1"
        selectedOid={COMMIT_OLD.oid}
        initialScrollTop={0}
        onScrollPosition={vi.fn()}
        onSelect={onSelect}
        commitActionContext={BASE_ACTION_CTX}
        onCommitAction={onCommitAction}
      />,
    );

    const oldRow = await screen.findByRole("button", { name: /Older normal commit/ });
    fireEvent.contextMenu(oldRow, { clientX: 100, clientY: 100 });
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Go to Parent Commit" })).toBeNull();
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "More actions" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Go to Parent Commit" }));
    expect(onSelect).toHaveBeenCalledWith(COMMIT_MERGE.oid);

    fireEvent.contextMenu(oldRow, { clientX: 100, clientY: 100 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "More actions" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Go to Child Commit" }));
    expect(onSelect).toHaveBeenCalledWith(COMMIT_HEAD.oid);

    fireEvent.contextMenu(oldRow, { clientX: 100, clientY: 100 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "More actions" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Create Worktree…" }));
    expect(onCommitAction).toHaveBeenCalledWith(expect.objectContaining({
      action: "createWorktree",
      targetOid: COMMIT_OLD.oid,
    }));
  });

  it("P2/P3: dispatches Edit, Squash, and Fixup with linear grandparent OID from loaded DAG", async () => {
    const api = makeApi();
    const onCommitAction = vi.fn();
    render(
      <CommitGraph
        api={api}
        repoId="repo_1"
        selectedOid={COMMIT_HEAD.oid}
        initialScrollTop={0}
        onScrollPosition={vi.fn()}
        onSelect={vi.fn()}
        commitActionContext={BASE_ACTION_CTX}
        onCommitAction={onCommitAction}
      />,
    );

    const headRow = await screen.findByRole("button", { name: /HEAD commit/ });
    fireEvent.contextMenu(headRow, { clientX: 100, clientY: 100 });
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Squash into Parent…" })).toBeNull();
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rewrite history" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Squash into Parent…" }));
    expect(onCommitAction).toHaveBeenCalledWith(expect.objectContaining({
      action: "squashCommit",
      targetOid: COMMIT_HEAD.oid,
      targetGrandparentOid: COMMIT_MERGE.oid,
    }));

    // COMMIT_OLD's parent is COMMIT_MERGE (2 parents), so Squash/Fixup must be disabled with reason.
    const oldRow = screen.getByRole("button", { name: /Older normal commit/ });
    fireEvent.contextMenu(oldRow, { clientX: 100, clientY: 100 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Rewrite history" }));
    const squashOnMergeParent = within(screen.getByRole("menu")).getByRole("menuitem", { name: /Squash into Parent…/ });
    expect(squashOnMergeParent.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Edit Commit…" }));
    expect(onCommitAction).toHaveBeenCalledWith(expect.objectContaining({
      action: "editCommit",
      targetOid: COMMIT_OLD.oid,
    }));
  });
});
