import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { expect, it } from "vitest";
import { GitCrestApiClient } from "../../src/api/client";
import { createTempGitRepository } from "../fixtures/temp-repo";

const exec = promisify(execFile);

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

it("reverts and cherry-picks commits from the commit graph context menu across branch scopes", async () => {
  const fixture = await createTempGitRepository();
  const appData = await mkdtemp(resolve(tmpdir(), "gitcrest-history-actions-"));
  const git = async (...args: string[]) => (
    await exec("git", ["-C", fixture.path, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } })
  ).stdout.trim();

  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await git("config", "core.autocrlf", "false");
    await writeFile(resolve(fixture.path, "base.txt"), "base\n");
    await git("add", "base.txt");
    await git("commit", "-qm", "root commit");
    const initialBranch = await git("branch", "--show-current");
    if (initialBranch !== "dev") {
      await git("branch", "-m", "dev");
    }
    const rootOid = await git("rev-parse", "HEAD");

    await writeFile(resolve(fixture.path, "feature_c.txt"), "feature c\n");
    await git("add", "feature_c.txt");
    await git("commit", "-qm", "add feature c");
    const commitCOid = await git("rev-parse", "HEAD");

    await writeFile(resolve(fixture.path, "dev_tail.txt"), "dev tail\n");
    await git("add", "dev_tail.txt");
    await git("commit", "-qm", "add dev tail");

    await git("checkout", "-qb", "feature", rootOid);
    await writeFile(resolve(fixture.path, "side_feature.txt"), "side feature\n");
    await git("add", "side_feature.txt");
    await git("commit", "-qm", "add side feature");
    const featureOid = await git("rev-parse", "HEAD");

    // Create a merge commit on a separate branch to test P1 mainline selection in E2E.
    await git("checkout", "-qb", "merge-source", rootOid);
    await writeFile(resolve(fixture.path, "merge_a.txt"), "merge a\n");
    await git("add", "merge_a.txt");
    await git("commit", "-qm", "merge side a");
    await git("checkout", "-qb", "merge-target", rootOid);
    await writeFile(resolve(fixture.path, "merge_b.txt"), "merge b\n");
    await git("add", "merge_b.txt");
    await git("commit", "-qm", "merge side b");
    await git("merge", "-q", "--no-ff", "merge-source", "-m", "merge a and b");
    const mergeOid = await git("rev-parse", "HEAD");

    await git("checkout", "-q", "dev");
    const headBeforeRevert = await git("rev-parse", "HEAD");

    app = await electron.launch({
      args: [".", "--lang=en-US", "--disable-gpu", `--user-data-dir=${resolve(appData, "profile")}`],
      env: { ...process.env, ELECTRON_RENDERER_URL: "", GITCREST_DATABASE_PATH: resolve(appData, "test.sqlite") },
    });
    const window = await app.firstWindow();
    await window.getByText("Core connected").waitFor({ timeout: 40_000 });
    const connection = await window.evaluate(() => globalThis.window.gitcrest!.getSidecarConnection());
    const api = new GitCrestApiClient(connection.baseUrl, connection.token);
    await api.openRepository(fixture.path);

    await window.reload();
    await window.locator(".repositoryRowOpen").click();
    await window.locator(".workspaceToolbar").waitFor();

    await window.getByRole("tab", { name: "History" }).click();
    await window.getByRole("list", { name: "Commit history" }).waitFor();

    // Scope history to current branch `dev`.
    await window.getByRole("button", { name: "Show history of dev" }).click();
    await window.locator(".historyBranchScope").waitFor();

    // 1. Right-click an older commit on `dev` -> Revert Commit -> confirm dialog -> verify file removed.
    const commitCRow = window.locator(`.commitGraphEntry[data-commit-oid="${commitCOid}"]`);
    await commitCRow.waitFor();
    await commitCRow.click({ button: "right" });

    const menu = window.getByRole("menu");
    await menu.getByRole("menuitem", { name: "Revert Commit" }).click();

    const dialog = window.getByRole("dialog");
    await dialog.getByText("Working branch").waitFor();
    await dialog.getByRole("button", { name: "Start revert" }).click();

    await expect.poll(() => git("rev-parse", "HEAD"), { timeout: 30_000 }).not.toBe(headBeforeRevert);
    await expect.poll(() => fileExists(resolve(fixture.path, "feature_c.txt")), { timeout: 30_000 }).toBe(false);
    const headAfterRevert = await git("rev-parse", "HEAD");
    // Wait for the UI history graph to refresh with the new revert commit before triggering the next action.
    await window.locator(`.commitGraphEntry[data-commit-oid="${headAfterRevert}"]`).waitFor({ timeout: 30_000 });

    // 2. Right-click `add feature c` again while still scoped to `dev` -> Cherry-pick into dev -> restores file.
    await commitCRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Cherry-pick into dev" }).click();

    await expect.poll(() => git("rev-parse", "HEAD"), { timeout: 30_000 }).not.toBe(headAfterRevert);
    await expect.poll(() => fileExists(resolve(fixture.path, "feature_c.txt")), { timeout: 30_000 }).toBe(true);
    expect((await readFile(resolve(fixture.path, "feature_c.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature c\n");
    const headAfterSameBranchCherryPick = await git("rev-parse", "HEAD");
    await window.locator(`.commitGraphEntry[data-commit-oid="${headAfterSameBranchCherryPick}"]`).waitFor({ timeout: 30_000 });

    // 3. Switch history scope to `feature` while keeping `dev` as the working branch -> Cherry-pick into dev.
    await window.getByRole("button", { name: "Show history of feature" }).click();
    const sideRow = window.locator(`.commitGraphEntry[data-commit-oid="${featureOid}"]`);
    await sideRow.waitFor();
    await sideRow.click({ button: "right" });

    await window.getByRole("menu").getByRole("menuitem", { name: "Cherry-pick into dev" }).click();

    await expect.poll(() => git("rev-parse", "dev"), { timeout: 30_000 }).not.toBe(headAfterSameBranchCherryPick);
    expect(await git("branch", "--show-current")).toBe("dev");
    expect(await git("rev-parse", "feature")).toBe(featureOid);
    expect((await readFile(resolve(fixture.path, "side_feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("side feature\n");
    const headBeforeMergeCherryPick = await git("rev-parse", "dev");
    await window.getByRole("button", { name: "Show all branches" }).click();
    await window.locator(`.commitGraphEntry[data-commit-oid="${headBeforeMergeCherryPick}"]`).waitFor({ timeout: 30_000 });

    // 4. P1: Right-click merge commit -> Cherry-pick into dev -> requires explicit mainline parent choice.
    const mergeRow = window.locator(`.commitGraphEntry[data-commit-oid="${mergeOid}"]`);
    await mergeRow.waitFor();
    await mergeRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Cherry-pick into dev" }).click();

    const mainlineDialog = window.getByRole("dialog");
    const startCpBtn = mainlineDialog.getByRole("button", { name: "Start cherry-pick" });
    await startCpBtn.waitFor();
    expect(await startCpBtn.isDisabled()).toBe(true);
    await mainlineDialog.getByRole("radio", { name: /Parent 1/ }).click();
    expect(await startCpBtn.isDisabled()).toBe(false);
    await startCpBtn.click();

    await expect.poll(() => git("rev-parse", "dev"), { timeout: 30_000 }).not.toBe(headBeforeMergeCherryPick);
    await expect.poll(() => fileExists(resolve(fixture.path, "merge_a.txt")), { timeout: 30_000 }).toBe(true);
    expect(await fileExists(resolve(fixture.path, "merge_b.txt"))).toBe(false);

    // 5. P2: Right-click HEAD -> Edit Commit Message… (Reword via protected RebaseDialog).
    const headBeforeReword = await git("rev-parse", "dev");
    const headRow = window.locator(`.commitGraphEntry[data-commit-oid="${headBeforeReword}"]`);
    await headRow.waitFor({ timeout: 30_000 });
    await headRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Rewrite history" }).click();
    await window.getByRole("menu").getByRole("menuitem", { name: "Edit Commit Message…" }).click();

    const rebaseDialog = window.getByRole("dialog", { name: "Interactive rebase" });
    const messageBox = rebaseDialog.getByRole("textbox", { name: new RegExp(`Replacement message for ${headBeforeReword.slice(0, 9)}`) });
    await messageBox.waitFor({ timeout: 30_000 });
    await messageBox.fill("reworded via context menu");
    await rebaseDialog.getByRole("button", { name: "Start rebase" }).click();

    await expect.poll(() => git("log", "-1", "--format=%s", "dev"), { timeout: 30_000 }).toBe("reworded via context menu");
    const headAfterReword = await git("rev-parse", "dev");
    const parentOfHead = await git("rev-parse", "dev~1");

    // 6. P2: Right-click HEAD -> Undo Last Commit… (protected Soft Reset to HEAD~1).
    const rewordedRow = window.locator(`.commitGraphEntry[data-commit-oid="${headAfterReword}"]`);
    await rewordedRow.waitFor({ timeout: 30_000 });
    await rewordedRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Rewrite history" }).click();
    await window.getByRole("menu").getByRole("menuitem", { name: "Undo Last Commit…" }).click();

    const resetDialog = window.getByRole("dialog", { name: "Reset current branch" });
    await resetDialog.getByRole("button", { name: "Review impact" }).click();
    await resetDialog.getByRole("checkbox", { name: /I reviewed the commit and path impact/ }).check();
    await resetDialog.getByRole("button", { name: "Reset soft" }).click();

    await expect.poll(() => git("rev-parse", "dev"), { timeout: 30_000 }).toBe(parentOfHead);
    expect(await fileExists(resolve(fixture.path, "merge_a.txt"))).toBe(true);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(appData, { recursive: true, force: true });
    await fixture.cleanup();
  }
}, 180_000);

it("blocks dirty worktree revert, aborts cherry-pick conflict, and runs Fixup into Parent preset", async () => {
  const fixture = await createTempGitRepository();
  const appData = await mkdtemp(resolve(tmpdir(), "gitcrest-history-edge-"));
  const git = async (...args: string[]) => (
    await exec("git", ["-C", fixture.path, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } })
  ).stdout.trim();

  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await git("config", "core.autocrlf", "false");
    await writeFile(resolve(fixture.path, "shared.txt"), "base\n");
    await git("add", "shared.txt");
    await git("commit", "-qm", "root commit");
    const initialBranch = await git("branch", "--show-current");
    if (initialBranch !== "dev") {
      await git("branch", "-m", "dev");
    }
    const rootOid = await git("rev-parse", "HEAD");

    await writeFile(resolve(fixture.path, "shared.txt"), "dev line\n");
    await writeFile(resolve(fixture.path, "part1.txt"), "part 1\n");
    await git("add", ".");
    await git("commit", "-qm", "parent commit for fixup");
    const parentCommitOid = await git("rev-parse", "HEAD");

    await writeFile(resolve(fixture.path, "part2.txt"), "part 2\n");
    await git("add", "part2.txt");
    await git("commit", "-qm", "child commit to fixup");
    const childCommitOid = await git("rev-parse", "HEAD");

    await git("checkout", "-qb", "conflict-side", rootOid);
    await writeFile(resolve(fixture.path, "shared.txt"), "conflict side line\n");
    await git("add", "shared.txt");
    await git("commit", "-qm", "conflicting side change");
    const conflictCommitOid = await git("rev-parse", "HEAD");

    await git("checkout", "-q", "dev");

    app = await electron.launch({
      args: [".", "--lang=en-US", "--disable-gpu", `--user-data-dir=${resolve(appData, "profile")}`],
      env: { ...process.env, ELECTRON_RENDERER_URL: "", GITCREST_DATABASE_PATH: resolve(appData, "test.sqlite") },
    });
    const window = await app.firstWindow();
    await window.getByText("Core connected").waitFor({ timeout: 40_000 });
    const connection = await window.evaluate(() => globalThis.window.gitcrest!.getSidecarConnection());
    const api = new GitCrestApiClient(connection.baseUrl, connection.token);
    const repo = await api.openRepository(fixture.path);

    await window.reload();
    await window.locator(".repositoryRowOpen").click();
    await window.locator(".workspaceToolbar").waitFor();
    await window.getByRole("tab", { name: "History" }).click();
    await window.getByRole("list", { name: "Commit history" }).waitFor();

    // 1. Dirty worktree blocks Revert with clear preflight blocker and preserves local edits.
    await writeFile(resolve(fixture.path, "shared.txt"), "dirty local edit\n");
    const parentRow = window.locator(`.commitGraphEntry[data-commit-oid="${parentCommitOid}"]`);
    const childRow = window.locator(`.commitGraphEntry[data-commit-oid="${childCommitOid}"]`);
    await parentRow.waitFor({ timeout: 30_000 });

    // Rapid right-click switch from parentRow -> childRow keeps a single menu targeting childRow.
    await parentRow.click({ button: "right", position: { x: 320, y: 14 } });
    await childRow.click({ button: "right", position: { x: 40, y: 14 } });
    const menus = window.getByRole("menu");
    expect(await menus.count()).toBe(1);
    expect(await menus.first().getAttribute("aria-label")).toBe(`Actions for commit ${childCommitOid.slice(0, 7)}`);

    await menus.first().getByRole("menuitem", { name: "Revert Commit" }).click();
    const blockedDialog = window.getByRole("dialog");
    const startRevertBtn = blockedDialog.getByRole("button", { name: "Start revert" });
    await startRevertBtn.waitFor({ timeout: 20_000 });
    expect(await startRevertBtn.isDisabled()).toBe(true);
    await blockedDialog.getByRole("button", { name: "Close" }).click();
    expect(await git("rev-parse", "dev")).toBe(childCommitOid);
    expect((await readFile(resolve(fixture.path, "shared.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("dirty local edit\n");

    // Restore clean working tree before conflict test.
    await git("checkout", "--", "shared.txt");

    // 2. Cherry-pick a conflicting commit -> enters CHERRY_PICK_HEAD conflict -> Abort restores clean HEAD.
    const conflictRow = window.locator(`.commitGraphEntry[data-commit-oid="${conflictCommitOid}"]`);
    await conflictRow.waitFor({ timeout: 30_000 });
    await conflictRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Cherry-pick into dev" }).click();

    await expect.poll(() => fileExists(resolve(fixture.path, ".git", "CHERRY_PICK_HEAD")), { timeout: 30_000 }).toBe(true);
    expect(await git("ls-files", "--unmerged")).not.toBe("");

    // Abort via recovery API and confirm clean state & unchanged HEAD.
    let pausedTaskId = "";
    await expect.poll(async () => {
      const tasks = await api.listTasks();
      const paused = tasks.find((task) => task.repoId === repo.repoId && task.status === "waitingForInput");
      pausedTaskId = paused?.taskId ?? "";
      return pausedTaskId;
    }, { timeout: 30_000 }).not.toBe("");

    const recovery = await api.preflightRepositoryWorkflowRecovery(repo.repoId, pausedTaskId);
    expect(recovery.canAbort).toBe(true);
    await api.recoverRepositoryWorkflow(repo.repoId, {
      taskId: pausedTaskId,
      action: "abort",
      expectedOperation: recovery.operation,
      expectedHeadOid: recovery.headOid ?? childCommitOid,
      expectedConflictedPaths: recovery.conflictedPaths,
    });
    await expect.poll(() => fileExists(resolve(fixture.path, ".git", "CHERRY_PICK_HEAD")), { timeout: 30_000 }).toBe(false);
    expect(await git("rev-parse", "dev")).toBe(childCommitOid);
    expect(await git("status", "--porcelain")).toBe("");

    // 3. Fixup into Parent… preset squashes childCommit into parentCommit using root as onto.
    await childRow.waitFor({ timeout: 30_000 });
    await childRow.click({ button: "right" });
    await window.getByRole("menu").getByRole("menuitem", { name: "Rewrite history" }).click();
    await window.getByRole("menu").getByRole("menuitem", { name: "Fixup into Parent…" }).click();

    const rebaseDialog = window.getByRole("dialog", { name: "Interactive rebase" });
    const startRebaseBtn = rebaseDialog.getByRole("button", { name: "Start rebase" });
    await expect.poll(() => startRebaseBtn.isEnabled(), { timeout: 30_000 }).toBe(true);
    await startRebaseBtn.click();

    await expect.poll(() => git("rev-list", "--count", `${rootOid}..dev`), { timeout: 30_000 }).toBe("1");
    expect(await git("log", "-1", "--format=%s", "dev")).toBe("parent commit for fixup");
    expect(await fileExists(resolve(fixture.path, "part1.txt"))).toBe(true);
    expect(await fileExists(resolve(fixture.path, "part2.txt"))).toBe(true);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(appData, { recursive: true, force: true });
    await fixture.cleanup();
  }
}, 180_000);
