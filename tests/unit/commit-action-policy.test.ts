import { describe, expect, it, vi } from "vitest";
import { en } from "../../src/shared/i18n/en";
import type { MessageKey, TranslateParams } from "../../src/shared/i18n";
import {
  buildCommitActionContext,
  buildHeadIdentity,
  type CommitActionContext,
  type CommitActionId,
} from "../../src/features/history/model/commit-action-context";
import { resolveCommitActionAvailability } from "../../src/features/history/model/commit-action-policy";
import { buildCommitMenuItems } from "../../src/features/history/model/use-commit-menu-items";

function translate(key: MessageKey, params?: TranslateParams): string {
  const template = en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ""));
}

const HEAD_OID = "a".repeat(40);
const OLD_OID = "b".repeat(40);
const PARENT_1 = "c".repeat(40);
const PARENT_2 = "d".repeat(40);

function baseContext(overrides: Partial<CommitActionContext> = {}): CommitActionContext {
  return {
    repoId: "repo_1",
    target: { oid: OLD_OID, parentOids: [PARENT_1], subject: "fix: something" },
    head: { kind: "branch", fullRef: "refs/heads/dev", name: "dev", oid: HEAD_OID },
    connected: true,
    repositoryReadable: true,
    hasActiveRepositoryTask: false,
    hasConflicts: false,
    ...overrides,
  };
}

describe("commit-action-policy", () => {
  it("FE-01/FE-02: keeps cherry-pick and revert availability identical across all history scopes", () => {
    const scopes = [undefined, "dev", "refs/heads/dev", "origin/main", "src/app.ts"];
    const actions: CommitActionId[] = ["cherryPick", "revert", "merge", "reset", "checkout"];
    const baseline = actions.map((action) => resolveCommitActionAvailability(action, baseContext({ historyScope: undefined }), translate));

    for (const scope of scopes) {
      const actual = actions.map((action) => resolveCommitActionAvailability(action, baseContext({ historyScope: scope }), translate));
      expect(actual).toEqual(baseline);
    }
    expect(resolveCommitActionAvailability("cherryPick", baseContext({ historyScope: "dev" }), translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("revert", baseContext({ historyScope: "dev" }), translate)).toEqual({ kind: "requiresPreflight" });
  });

  it("allows revert and cherry-pick even when target is HEAD, while disabling merge, reset, and compareWithHead", () => {
    const atHead = baseContext({ target: { oid: HEAD_OID, parentOids: [PARENT_1], subject: "HEAD commit" } });
    expect(resolveCommitActionAvailability("revert", atHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("cherryPick", atHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("compareWithWorkingTree", atHead, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("compareWithHead", atHead, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("merge", atHead, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("reset", atHead, translate).kind).toBe("disabled");
  });

  it("FE-07: blocks write actions when disconnected, unreadable, busy, conflicted, unborn, or detached, while preserving safe read actions", () => {
    const disconnected = baseContext({ connected: false });
    expect(resolveCommitActionAvailability("copySha", disconnected, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("compareWithHead", disconnected, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("revert", disconnected, translate).kind).toBe("disabled");

    const busy = baseContext({ hasActiveRepositoryTask: true });
    expect(resolveCommitActionAvailability("copySha", busy, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("compareWithHead", busy, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("cherryPick", busy, translate).kind).toBe("disabled");

    const conflicted = baseContext({ hasConflicts: true });
    expect(resolveCommitActionAvailability("cherryPick", conflicted, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("revert", conflicted, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("createBranch", conflicted, translate)).toEqual({ kind: "requiresPreflight" });

    const detached = baseContext({ head: { kind: "detached", oid: HEAD_OID } });
    expect(resolveCommitActionAvailability("copySha", detached, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("compareWithHead", detached, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("createBranch", detached, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("createTag", detached, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("checkout", detached, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("cherryPick", detached, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("revert", detached, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("merge", detached, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("reset", detached, translate).kind).toBe("disabled");

    const unborn = baseContext({ head: { kind: "unborn", name: "main", fullRef: "refs/heads/main" } });
    expect(resolveCommitActionAvailability("copySha", unborn, translate)).toEqual({ kind: "enabled" });
    expect(resolveCommitActionAvailability("compareWithHead", unborn, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("cherryPick", unborn, translate).kind).toBe("disabled");
  });

  it("FE-08/FE-09: enters preflight for merge commits (mainline selection), root commits, and unknown parents", () => {
    const mergeCommit = baseContext({ target: { oid: OLD_OID, parentOids: [PARENT_1, PARENT_2], subject: "Merge branch" } });
    expect(resolveCommitActionAvailability("cherryPick", mergeCommit, translate).kind).toBe("requiresPreflight");
    expect(resolveCommitActionAvailability("revert", mergeCommit, translate).kind).toBe("requiresPreflight");
    expect(resolveCommitActionAvailability("merge", mergeCommit, translate)).toEqual({ kind: "requiresPreflight" });

    const rootCommit = baseContext({ target: { oid: OLD_OID, parentOids: [], subject: "Initial commit" } });
    expect(resolveCommitActionAvailability("cherryPick", rootCommit, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("revert", rootCommit, translate)).toEqual({ kind: "requiresPreflight" });

    const unknownParents = baseContext({ target: { oid: OLD_OID } });
    expect(resolveCommitActionAvailability("cherryPick", unknownParents, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("revert", unknownParents, translate)).toEqual({ kind: "requiresPreflight" });
  });

  it("FE-06: builds grouped menu items with target branch labels and fixed action intent", () => {
    const dispatch = vi.fn();
    const ctx = buildCommitActionContext(baseContext(), { oid: OLD_OID, parentOids: [PARENT_1], subject: "fix: menu" });
    const items = buildCommitMenuItems(ctx, dispatch, translate);

    expect(items.map((item) => item.id)).toEqual([
      "copySha",
      "compareWithHead",
      "compareWithWorkingTree",
      "cherryPick",
      "revert",
      "merge",
      "checkout",
      "createBranch",
      "createTag",
      "createWorktree",
      "createPatch",
      "goToParent",
      "interactiveRebaseFromHere",
      "rewordCommit",
      "editCommit",
      "dropCommit",
      "reset",
    ]);
    expect(items.find((i) => i.id === "cherryPick")?.label).toBe("Cherry-pick into dev");
    expect(items.find((i) => i.id === "merge")?.label).toBe("Merge into dev");
    expect(items.find((i) => i.id === "reset")?.label).toBe("Reset dev to Here…");
    expect(items.find((i) => i.id === "reset")?.danger).toBe(true);

    items.find((i) => i.id === "revert")?.onSelect();
    expect(dispatch).toHaveBeenCalledWith({
      action: "revert",
      repoId: "repo_1",
      targetOid: OLD_OID,
      targetSubject: "fix: menu",
      targetParentCount: 1,
      targetParentOids: [PARENT_1],
      expectedHead: { kind: "branch", fullRef: "refs/heads/dev", name: "dev", oid: HEAD_OID },
    });
  });

  it("P2: enables Undo Last Commit only on linear HEAD and restricts history editing on root/merge commits", () => {
    const linearHead = baseContext({ target: { oid: HEAD_OID, parentOids: [PARENT_1], firstParentParentOids: [PARENT_2], subject: "Latest" } });
    expect(resolveCommitActionAvailability("undoLastCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("interactiveRebaseFromHere", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("rewordCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("editCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("squashCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("fixupCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });
    expect(resolveCommitActionAvailability("dropCommit", linearHead, translate)).toEqual({ kind: "requiresPreflight" });

    const parentIsRoot = baseContext({ target: { oid: HEAD_OID, parentOids: [PARENT_1], firstParentParentOids: [], subject: "Child of root" } });
    expect(resolveCommitActionAvailability("squashCommit", parentIsRoot, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("fixupCommit", parentIsRoot, translate).kind).toBe("disabled");

    const parentIsMerge = baseContext({ target: { oid: HEAD_OID, parentOids: [PARENT_1], firstParentParentOids: [OLD_OID, PARENT_2], subject: "Child of merge" } });
    expect(resolveCommitActionAvailability("squashCommit", parentIsMerge, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("fixupCommit", parentIsMerge, translate).kind).toBe("disabled");

    const rootCommit = baseContext({ target: { oid: OLD_OID, parentOids: [], subject: "Root" } });
    expect(resolveCommitActionAvailability("interactiveRebaseFromHere", rootCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("rewordCommit", rootCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("editCommit", rootCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("squashCommit", rootCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("fixupCommit", rootCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("dropCommit", rootCommit, translate).kind).toBe("disabled");

    const mergeCommit = baseContext({ target: { oid: OLD_OID, parentOids: [PARENT_1, PARENT_2], subject: "Merge" } });
    expect(resolveCommitActionAvailability("interactiveRebaseFromHere", mergeCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("rewordCommit", mergeCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("editCommit", mergeCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("squashCommit", mergeCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("fixupCommit", mergeCommit, translate).kind).toBe("disabled");
    expect(resolveCommitActionAvailability("dropCommit", mergeCommit, translate).kind).toBe("disabled");
  });

  it("derives HeadIdentity accurately for attached, detached, and unborn repositories", () => {
    expect(buildHeadIdentity({ head: HEAD_OID, branch: "dev", detached: false }, { name: "dev", fullName: "refs/heads/dev", oid: HEAD_OID })).toEqual({
      kind: "branch",
      fullRef: "refs/heads/dev",
      name: "dev",
      oid: HEAD_OID,
    });
    expect(buildHeadIdentity({ head: HEAD_OID, branch: null, detached: true })).toEqual({
      kind: "detached",
      oid: HEAD_OID,
    });
    expect(buildHeadIdentity({ head: null, branch: "main", detached: false })).toEqual({
      kind: "unborn",
      fullRef: "refs/heads/main",
      name: "main",
    });
  });
});
