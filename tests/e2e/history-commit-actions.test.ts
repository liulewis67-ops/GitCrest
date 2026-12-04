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
  } finally {
    await app?.close().catch(() => undefined);
    await rm(appData, { recursive: true, force: true });
    await fixture.cleanup();
  }
}, 180_000);
