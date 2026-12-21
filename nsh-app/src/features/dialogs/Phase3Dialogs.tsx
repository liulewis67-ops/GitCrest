// Phase 3 Repository & History Dialogs: OpenRepo, RemoveRepo, IgnoreRule, DiscardFile, QuickShelve,
// CreateBranch, CreateTag, AddWorktree, Reflog, Compare Revisions, and Submodules.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  type CompareResultDto,
  type IgnoreRuleDto,
  type ReflogPageDto,
  type SubmoduleDto,
} from "../../api/native";
import { Badge, Button, Dialog } from "../../components";
import { formatCoreError } from "../../domain/i18n";
import {
  activeDialog,
  closeDialog,
  getOrCreateRepoScope,
  openRepository,
  pushNotice,
  removeRepositoryFromCatalog,
  upsertTask,
} from "../../stores";
import { palette } from "../../theme/tokens";

export function Phase3Dialogs() {
  // Open Repo by path state
  const openPath = signal("");

  // Ignore Rule dialog state
  const ignoreMode = signal<"file" | "extension" | "folder">("file");
  const ignoreTarget = signal<"gitignore" | "exclude">("gitignore");
  const ignorePreview = signal<IgnoreRuleDto | null>(null);

  // Quick Shelve state
  const shelfName = signal("Work in progress");

  // Create Branch state
  const branchName = signal("");
  const branchCheckout = signal(true);

  // Create Tag state
  const tagName = signal("");
  const tagMessage = signal("");

  // Add Worktree state
  const wtBranch = signal("");
  const wtPath = signal("");

  // Reflog state
  const reflogRef = signal("HEAD");
  const reflogPage = signal<ReflogPageDto | null>(null);
  const reflogLoading = signal(false);

  // Compare state
  const compareBase = signal("HEAD~1");
  const compareHead = signal("HEAD");
  const compareTwoDot = signal(false);
  const compareResult = signal<CompareResultDto | null>(null);
  const compareLoading = signal(false);

  // Submodules state
  const submodulesList = signal<SubmoduleDto[]>([]);
  const submodulesLoading = signal(false);

  // Auto-load dialog data whenever `activeDialog()` transitions to a specific dialog kind.
  effect(() => {
    const dlg = activeDialog();
    if (!dlg) return;

    if (dlg.kind === "ignoreRule") {
      void GitCrest.previewIgnoreRule(dlg.repoId, dlg.path, ignoreMode(), ignoreTarget())
        .then((rule) => ignorePreview.set(rule))
        .catch(() => ignorePreview.set(null));
    } else if (dlg.kind === "addWorktree") {
      wtBranch.set(dlg.branch ?? "");
      wtPath.set("");
    } else if (dlg.kind === "reflog") {
      reflogLoading.set(true);
      void GitCrest.readReflog(dlg.repoId, reflogRef(), 0, 80)
        .then((page) => reflogPage.set(page))
        .catch((err) => pushNotice("error", formatCoreError(err)))
        .finally(() => reflogLoading.set(false));
    } else if (dlg.kind === "compare") {
      if (dlg.base) compareBase.set(dlg.base);
      if (dlg.head) compareHead.set(dlg.head);
      compareResult.set(null);
    } else if (dlg.kind === "submodules") {
      submodulesLoading.set(true);
      void GitCrest.listSubmodules(dlg.repoId)
        .then((items) => submodulesList.set(items))
        .catch((err) => pushNotice("error", formatCoreError(err)))
        .finally(() => submodulesLoading.set(false));
    }
  });

  async function refreshIgnorePreview(repoId: string, path: string) {
    try {
      ignorePreview.set(
        await GitCrest.previewIgnoreRule(repoId, path, ignoreMode(), ignoreTarget()),
      );
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  async function runCompare(repoId: string) {
    if (!compareBase().trim()) return;
    compareLoading.set(true);
    try {
      const res = await GitCrest.compareRevisions(
        repoId,
        compareBase().trim(),
        compareHead().trim(),
        compareTwoDot(),
        false,
      );
      compareResult.set(res);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    } finally {
      compareLoading.set(false);
    }
  }

  return (
    <>
      {/* 1. Open Repository by Path */}
      <Dialog
        open={() => activeDialog()?.kind === "openRepo"}
        title="Open Local Repository"
        subtitle="Enter a repository path or browse using the native folder picker"
        widthClass="w-[480px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label="Browse Folder..."
              variant="secondary"
              onPress={async () => {
                const chosen = await GitCrest.chooseFolder("Open Local Git Repository");
                if (chosen) {
                  closeDialog();
                  await openRepository(chosen);
                }
              }}
            />
            <Button
              label="Open"
              variant="primary"
              disabled={() => !openPath().trim()}
              onPress={async () => {
                const p = openPath().trim();
                if (!p) return;
                closeDialog();
                openPath.set("");
                await openRepository(p);
              }}
            />
          </View>
        }
      >
        <Input
          class={() =>
            `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="E:\path\to\repository"
          value={() => openPath()}
          onChange={({ value }: { value: string }) => openPath.set(value)}
        />
      </Dialog>

      {/* 2. Confirm Remove Repository from Catalog */}
      <Dialog
        open={() => activeDialog()?.kind === "confirmRemoveRepo"}
        title="Remove Repository from List"
        subtitle="Files on disk are never deleted — this only removes the bookmark from GitCrest."
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Remove"
              variant="danger"
              onPress={() => {
                const dlg = activeDialog();
                if (dlg?.kind === "confirmRemoveRepo") {
                  closeDialog();
                  void removeRepositoryFromCatalog(dlg.repoId);
                }
              }}
            />
          </View>
        }
      >
        <Text class={() => `text-xs ${palette().text}`}>
          {() => {
            const dlg = activeDialog();
            return dlg?.kind === "confirmRemoveRepo"
              ? `Remove "${dlg.repoName}" from your recent repositories?`
              : "";
          }}
        </Text>
      </Dialog>

      {/* 3. Ignore Rule Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "ignoreRule"}
        title="Add Ignore Rule"
        subtitle="Add a pattern to .gitignore (shared) or .git/info/exclude (private)"
        widthClass="w-[480px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Add Rule"
              variant="primary"
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "ignoreRule") return;
                try {
                  const res = await GitCrest.addIgnoreRule(
                    dlg.repoId,
                    dlg.path,
                    ignoreMode(),
                    ignoreTarget(),
                  );
                  closeDialog();
                  pushNotice("success", `Added to ${res.file}`, res.line);
                  void getOrCreateRepoScope(dlg.repoId).refreshStatus(true);
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const dlg = activeDialog();
          if (dlg?.kind !== "ignoreRule") return null;
          return (
            <View class="flex-col gap-3">
              <Text class={() => `text-xs font-mono ${palette().textSecondary}`}>{dlg.path}</Text>
              <View class="flex-row items-center gap-1.5">
                {(["file", "extension", "folder"] as const).map((m) => (
                  <Button
                    key={m}
                    label={m === "file" ? "Exact File" : m === "extension" ? "By Extension" : "Parent Folder"}
                    size="xs"
                    active={() => ignoreMode() === m}
                    onPress={() => {
                      ignoreMode.set(m);
                      void refreshIgnorePreview(dlg.repoId, dlg.path);
                    }}
                  />
                ))}
              </View>
              <View class="flex-row items-center gap-1.5">
                <Button
                  label=".gitignore (Team)"
                  size="xs"
                  active={() => ignoreTarget() === "gitignore"}
                  onPress={() => {
                    ignoreTarget.set("gitignore");
                    void refreshIgnorePreview(dlg.repoId, dlg.path);
                  }}
                />
                <Button
                  label=".git/info/exclude (Local)"
                  size="xs"
                  active={() => ignoreTarget() === "exclude"}
                  onPress={() => {
                    ignoreTarget.set("exclude");
                    void refreshIgnorePreview(dlg.repoId, dlg.path);
                  }}
                />
              </View>
              {ignorePreview() ? (
                <View class={() => `p-2.5 rounded border ${palette().border} ${palette().canvas}`}>
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>
                    Target: {ignorePreview()!.file}
                    {ignorePreview()!.alreadyPresent ? " (already present)" : ""}
                  </Text>
                  <Text class={() => `text-xs font-mono mt-1 ${palette().accentText}`}>
                    {ignorePreview()!.line}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 4. Discard Working-Tree File Changes Confirmation */}
      <Dialog
        open={() => activeDialog()?.kind === "discardFile"}
        title="Discard File Changes"
        subtitle="Tracked modifications can be undone via Undo; deleted untracked files are permanent."
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Discard Changes"
              variant="danger"
              onPress={() => {
                const dlg = activeDialog();
                if (dlg?.kind === "discardFile") {
                  closeDialog();
                  void getOrCreateRepoScope(dlg.repoId).discardFile(dlg.path);
                }
              }}
            />
          </View>
        }
      >
        <Text class={() => `text-xs font-mono ${palette().dangerText}`}>
          {() => {
            const dlg = activeDialog();
            return dlg?.kind === "discardFile" ? dlg.path : "";
          }}
        </Text>
      </Dialog>

      {/* 5. Quick Shelve Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "quickShelve"}
        title="Shelve Changes"
        subtitle="Save selected changes as a reusable GitCrest shelf patch"
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Shelve"
              variant="primary"
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "quickShelve") return;
                try {
                  const task = await GitCrest.quickShelve(dlg.repoId, shelfName(), dlg.paths);
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", "Shelved changes", shelfName());
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <Input
          class={() =>
            `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="Shelf name..."
          value={() => shelfName()}
          onChange={({ value }: { value: string }) => shelfName.set(value)}
        />
      </Dialog>

      {/* 6. Create Branch Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "createBranch"}
        title="Create Branch"
        subtitle="Create a new local branch at HEAD or the chosen commit"
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Create Branch"
              variant="primary"
              disabled={() => !branchName().trim()}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "createBranch") return;
                try {
                  const task = await GitCrest.createBranch(
                    dlg.repoId,
                    branchName().trim(),
                    branchCheckout(),
                    dlg.startPoint ?? "",
                  );
                  upsertTask(task);
                  branchName.set("");
                  closeDialog();
                  pushNotice("success", `Branch created`);
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-2">
          <Input
            class={() =>
              `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="feature/my-branch"
            value={() => branchName()}
            onChange={({ value }: { value: string }) => branchName.set(value)}
          />
          <View class="flex-row items-center justify-between">
            <Button
              label={() => (branchCheckout() ? "✓ Checkout immediately" : "○ Stay on current branch")}
              size="xs"
              active={() => branchCheckout()}
              onPress={() => branchCheckout.set(!branchCheckout())}
            />
            {() => {
              const dlg = activeDialog();
              return dlg?.kind === "createBranch" && dlg.startPoint ? (
                <Badge label={`from ${dlg.startPoint.slice(0, 10)}`} tone="accent" />
              ) : null;
            }}
          </View>
        </View>
      </Dialog>

      {/* 7. Create Tag Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "createTag"}
        title="Create Tag"
        subtitle="Leave message blank for a lightweight tag, or fill in for an annotated tag"
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Create Tag"
              variant="primary"
              disabled={() => !tagName().trim()}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "createTag") return;
                try {
                  const tag = await GitCrest.createTag(
                    dlg.repoId,
                    dlg.oid,
                    tagName().trim(),
                    tagMessage().trim(),
                  );
                  tagName.set("");
                  tagMessage.set("");
                  closeDialog();
                  pushNotice("success", `Created tag ${tag.name}`, tag.shortOid);
                  void getOrCreateRepoScope(dlg.repoId).refreshTags();
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-2">
          <Input
            class={() =>
              `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="v0.2.0"
            value={() => tagName()}
            onChange={({ value }: { value: string }) => tagName.set(value)}
          />
          <Input
            class={() =>
              `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Annotation message (optional)..."
            value={() => tagMessage()}
            onChange={({ value }: { value: string }) => tagMessage.set(value)}
          />
        </View>
      </Dialog>

      {/* 8. Add Worktree Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "addWorktree"}
        title="Add Linked Worktree"
        subtitle="Check out a branch in a separate directory so you can work in parallel"
        widthClass="w-[480px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Create Worktree"
              variant="primary"
              disabled={() => !wtBranch().trim() || !wtPath().trim()}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "addWorktree") return;
                try {
                  const task = await GitCrest.addWorktree(
                    dlg.repoId,
                    wtBranch().trim(),
                    wtPath().trim(),
                    Boolean(dlg.fromRemote),
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", "Creating linked worktree...", wtPath().trim());
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-2">
          <Input
            class={() =>
              `w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Branch name..."
            value={() => wtBranch()}
            onChange={({ value }: { value: string }) => wtBranch.set(value)}
          />
          <View class="flex-row items-center gap-1.5">
            <Input
              class={() =>
                `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="Target worktree folder path..."
              value={() => wtPath()}
              onChange={({ value }: { value: string }) => wtPath.set(value)}
            />
            <Button
              label="Browse..."
              size="sm"
              onPress={async () => {
                const dir = await GitCrest.chooseFolder("Select Parent Folder for Worktree");
                if (dir) {
                  const slug = wtBranch().trim().replace(/[^a-zA-Z0-9._-]+/g, "-") || "worktree";
                  const sep = dir.includes("\\") ? "\\" : "/";
                  wtPath.set(`${dir.replace(/[\\/]+$/, "")}${sep}${slug}`);
                }
              }}
            />
          </View>
        </View>
      </Dialog>

      {/* 9. Reflog & Safety Backups Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "reflog"}
        title="Reflog & Safety Backups"
        subtitle="Inspect HEAD movements and GitCrest safety backup refs"
        widthClass="w-[640px]"
        onClose={closeDialog}
      >
        <View class="flex-col gap-2">
          <View class="flex-row items-center gap-1.5">
            <Input
              class={() =>
                `flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="HEAD or refs/heads/main"
              value={() => reflogRef()}
              onChange={({ value }: { value: string }) => reflogRef.set(value)}
            />
            <Button
              label="Load"
              size="xs"
              variant="primary"
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "reflog") return;
                reflogLoading.set(true);
                try {
                  reflogPage.set(await GitCrest.readReflog(dlg.repoId, reflogRef(), 0, 80));
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                } finally {
                  reflogLoading.set(false);
                }
              }}
            />
          </View>

          <Scroll class="max-h-80">
            {() => {
              const dlg = activeDialog();
              if (dlg?.kind !== "reflog") return null;
              if (reflogLoading()) {
                return (
                  <View class="p-4 items-center">
                    <Text class={() => `text-xs ${palette().textMuted}`}>Loading reflog...</Text>
                  </View>
                );
              }
              const page = reflogPage();
              if (!page || page.entries.length === 0) {
                return (
                  <View class="p-4 items-center">
                    <Text class={() => `text-xs ${palette().textMuted}`}>No reflog entries.</Text>
                  </View>
                );
              }
              return (
                <View class="flex-col">
                  {page.backups.length > 0 ? (
                    <View class="mb-2">
                      <Text class={() => `text-[11px] font-semibold mb-1 ${palette().warningText}`}>
                        GitCrest Safety Backups ({page.backups.length})
                      </Text>
                      {page.backups.map((b) => (
                        <View
                          key={b.reference}
                          class={() =>
                            `flex-row items-center justify-between px-2 py-1.5 border-b ${palette().border}`
                          }
                        >
                          <View class="flex-col">
                            <Text class={() => `text-xs font-mono ${palette().text}`}>
                              {b.shortOid} · {b.kind}
                            </Text>
                            <Text class={() => `text-[11px] ${palette().textMuted}`}>
                              {b.subject}
                            </Text>
                          </View>
                          <Button
                            label="Copy SHA"
                            size="xs"
                            variant="ghost"
                            onPress={() => GitCrest.copyToClipboard(b.oid)}
                          />
                        </View>
                      ))}
                    </View>
                  ) : null}

                  {page.entries.map((entry) => (
                    <View
                      key={`${entry.selector}-${entry.index}`}
                      class={() =>
                        `flex-row items-center justify-between px-2 py-1.5 border-b ${palette().border} gap-2`
                      }
                    >
                      <View class="flex-col flex-1 min-w-0">
                        <View class="flex-row items-center gap-1.5">
                          <Badge label={entry.selector} tone="accent" />
                          <Text class={() => `text-xs font-mono ${palette().textSecondary}`}>
                            {entry.shortOid}
                          </Text>
                        </View>
                        <Text class={() => `text-xs ${palette().text} mt-0.5`}>
                          {entry.message}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <Button
                          label="Inspect"
                          size="xs"
                          onPress={() => {
                            closeDialog();
                            void getOrCreateRepoScope(dlg.repoId).inspectCommit(entry.oid);
                          }}
                        />
                        <Button
                          label="Reset Soft"
                          size="xs"
                          variant="ghost"
                          onPress={() => {
                            closeDialog();
                            void getOrCreateRepoScope(dlg.repoId).runReset(entry.oid, "soft");
                          }}
                        />
                      </View>
                    </View>
                  ))}
                </View>
              );
            }}
          </Scroll>
        </View>
      </Dialog>

      {/* 10. Compare Revisions Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "compare"}
        title="Compare Revisions / Branches"
        subtitle="Compare any two commits, branches, tags, or working tree and open files in DiffWindow"
        widthClass="w-[680px]"
        onClose={closeDialog}
      >
        {() => {
          const dlg = activeDialog();
          if (dlg?.kind !== "compare") return null;
          return (
            <View class="flex-col gap-2.5">
              <View class="flex-row items-center gap-1.5">
                <Input
                  class={() =>
                    `flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="Base (e.g. main)"
                  value={() => compareBase()}
                  onChange={({ value }: { value: string }) => compareBase.set(value)}
                />
                <Button
                  label={() => (compareTwoDot() ? ".." : "...")}
                  size="xs"
                  onPress={() => compareTwoDot.set(!compareTwoDot())}
                />
                <Input
                  class={() =>
                    `flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="Head (leave blank for Worktree)"
                  value={() => compareHead()}
                  onChange={({ value }: { value: string }) => compareHead.set(value)}
                />
                <Button
                  label={compareLoading() ? "..." : "Compare"}
                  size="xs"
                  variant="primary"
                  onPress={() => void runCompare(dlg.repoId)}
                />
              </View>

              {compareResult() ? (
                <View class="flex-col gap-2">
                  <View class="flex-row items-center gap-2">
                    <Badge
                      label={`Only in Base: ${compareResult()!.onlyInBase.length}`}
                      tone="default"
                    />
                    <Badge
                      label={`Only in Head: ${compareResult()!.onlyInHead.length}`}
                      tone="accent"
                    />
                    <Badge
                      label={`Changed Files: ${compareResult()!.files.length}`}
                      tone="success"
                    />
                  </View>

                  <Scroll class="max-h-72 rounded border border-[#333b46]">
                    {compareResult()!.files.length === 0 ? (
                      <View class="p-4 items-center">
                        <Text class={() => `text-xs ${palette().textMuted}`}>
                          No file differences between these revisions.
                        </Text>
                      </View>
                    ) : (
                      compareResult()!.files.map((file) => (
                        <View
                          key={file.path}
                          class={() =>
                            `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border}`
                          }
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <Badge label={file.kind} />
                            <Text class={() => `text-xs font-mono ${palette().text}`}>
                              {file.path}
                            </Text>
                          </View>
                          <Button
                            label="Open Diff ↗"
                            size="xs"
                            variant="secondary"
                            onPress={() => {
                              const res = compareResult()!;
                              GitCrest.openDiffWindow(
                                dlg.repoId,
                                file.path,
                                "range",
                                "",
                                res.fromOid,
                                res.headOid,
                              );
                            }}
                          />
                        </View>
                      ))
                    )}
                  </Scroll>
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 11. Submodules Management Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "submodules"}
        title="Submodules"
        subtitle="Inspect submodule checkouts and run recursive init/update tasks"
        widthClass="w-[560px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Close" variant="ghost" onPress={closeDialog} />
            <Button
              label="Update Initialized"
              variant="secondary"
              disabled={() => submodulesList().length === 0}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "submodules") return;
                try {
                  const task = await GitCrest.updateSubmodules(dlg.repoId, [], false);
                  upsertTask(task);
                  pushNotice("info", "Updating initialized submodules...");
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
            <Button
              label="Init & Update All"
              variant="primary"
              disabled={() => submodulesList().length === 0}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "submodules") return;
                try {
                  const task = await GitCrest.updateSubmodules(dlg.repoId, [], true);
                  upsertTask(task);
                  pushNotice("info", "Initializing and updating all submodules...");
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <Scroll class="max-h-64">
          {() => {
            if (submodulesLoading()) {
              return (
                <View class="p-4 items-center">
                  <Text class={() => `text-xs ${palette().textMuted}`}>Loading submodules...</Text>
                </View>
              );
            }
            const list = submodulesList();
            if (list.length === 0) {
              return (
                <View class="p-4 items-center">
                  <Text class={() => `text-xs ${palette().textMuted}`}>
                    This repository has no submodules.
                  </Text>
                </View>
              );
            }
            return list.map((sub) => (
              <View
                key={sub.path}
                class={() =>
                  `flex-row items-center justify-between px-2.5 py-2 border-b ${palette().border}`
                }
              >
                <View class="flex-col gap-0.5 flex-1">
                  <Text class={() => `text-xs font-medium ${palette().text}`}>{sub.path}</Text>
                  <Text class={() => `text-[11px] font-mono ${palette().textMuted}`}>
                    {sub.url || sub.name} · {sub.recordedOid.slice(0, 7)}
                  </Text>
                </View>
                <Badge
                  label={sub.state}
                  tone={
                    sub.state === "upToDate"
                      ? "success"
                      : sub.state === "conflicted"
                        ? "danger"
                        : "warning"
                  }
                />
              </View>
            ));
          }}
        </Scroll>
      </Dialog>
    </>
  );
}
