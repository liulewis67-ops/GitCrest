// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { components } from "../../src/api/schema";
import { PushDialog } from "../../src/features/remotes/ui/PushDialog";

afterEach(cleanup);

it("keeps the previous preflight read-only while refreshing", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={{ ...preview, behind: 0 }} loading busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  const push = screen.getByRole("button", { name: "Push" }) as HTMLButtonElement;
  expect(push.disabled).toBe(true);
  fireEvent.click(push);
  expect(onPush).not.toHaveBeenCalled();
});

const preview: components["schemas"]["PushPreflight"] = {
  repoId: "repo_fixture",
  localBranch: "feature/change",
  remoteName: "origin",
  remoteBranch: "feature/change",
  localOid: "a".repeat(40),
  expectedRemoteOid: "b".repeat(40),
  ahead: 2,
  behind: 1,
  commitsToPush: [{ oid: "a".repeat(40), subject: "local change" }, { oid: "c".repeat(40), subject: "second local change" }],
  overwrittenCommitCount: 1,
  changedPaths: ["src/file.ts", "README.md"],
  changedPathCount: 2,
  omittedChangedPathCount: 0,
};

it("shows the target and overwrite scope, then requires explicit force-with-lease confirmation", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={preview} loading={false} busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  const dialog = screen.getByRole("dialog", { name: "Push current branch" });
  expect(within(dialog).getByText("origin/feature/change")).toBeTruthy();
  expect(within(dialog).getByText("local change")).toBeTruthy();
  expect(within(dialog).getByText("src/file.ts")).toBeTruthy();
  const forceButton = within(dialog).getByRole("button", { name: "Force with lease…" });
  forceButton.focus();
  fireEvent.click(forceButton);
  expect(within(dialog).getByRole("alertdialog", { name: "Confirm force with lease" })).toBeTruthy();
  expect(onPush).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm force-with-lease" }));
  expect(onPush).toHaveBeenCalledWith(true, "followTags");
});

it("offers normal push only when the remote has no unseen commits", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={{ ...preview, behind: 0, overwrittenCommitCount: 0 }} loading={false} busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Push" }));
  expect(onPush).toHaveBeenCalledWith(false, "followTags");
  expect(screen.queryByRole("button", { name: /Force with lease/ })).toBeNull();
});

it("allows publishing an untracked branch that already matches its remote", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={{ ...preview, ahead: 0, behind: 0, overwrittenCommitCount: 0, setUpstream: true }} loading={false} busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  expect(screen.queryByText("The local branch has no commits to push.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Publish branch" }));
  expect(onPush).toHaveBeenCalledWith(false, "followTags");
});

it("keeps a selected force action behind the lease confirmation even for a fast-forward", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={{ ...preview, behind: 0, overwrittenCommitCount: 0 }} loading={false} busy={false} error="" disabled={false} disabledReason="" forceWithLeaseOnly onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Push" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Force with lease…" }));
  expect(screen.getByText("Confirm lease-protected push?")).toBeTruthy();
  expect(onPush).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm force-with-lease" }));
  expect(onPush).toHaveBeenCalledWith(true, "followTags");
});

it("focuses the push dialog and keeps Escape inside the nested lease confirmation", async () => {
  const onClose = vi.fn();
  const onPush = vi.fn();
  render(<PushDialog snapshot={preview} loading={false} busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={onClose} />);
  const dialog = screen.getByRole("dialog", { name: "Push current branch" });
  const close = within(dialog).getByRole("button", { name: "Close push dialog" });
  const forceButton = within(dialog).getByRole("button", { name: "Force with lease…" });
  await waitFor(() => expect(document.activeElement).toBe(close));

  forceButton.focus();
  fireEvent.click(forceButton);
  const confirmation = within(dialog).getByRole("alertdialog", { name: "Confirm force with lease" });
  const cancel = within(confirmation).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  fireEvent.keyDown(confirmation, { key: "Escape" });
  expect(within(dialog).queryByRole("alertdialog", { name: "Confirm force with lease" })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Force with lease…" }));
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("lets the user choose which tags travel with the branch", () => {
  const onPush = vi.fn();
  render(<PushDialog snapshot={{ ...preview, behind: 0, overwrittenCommitCount: 0 }} loading={false} busy={false} error="" disabled={false} disabledReason="" onRefresh={vi.fn()} onFetch={vi.fn()} onPush={onPush} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "all" } });
  fireEvent.click(screen.getByRole("button", { name: "Push" }));
  expect(onPush).toHaveBeenCalledWith(false, "all");
});
