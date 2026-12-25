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
import { Badge, Button, Dialog, Icon } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  activeDialog,
  activeRepository,
  closeDialog,
  getOrCreateRepoScope,
  openDialog,
  openRepository,
  pushNotice,
  removeRepositoryFromCatalog,
  upsertTask,
  waitForTaskCompletion,
} from "../../stores";
import { palette } from "../../theme/tokens";

export function Phase3Dialogs() {
  // Confirm Action dialog state
  const confirmActionBusy = signal(false);

  // Rename Branch dialog state
  const renameBranchNewName = signal("");
  const renameBranchBusy = signal(false);

  effect(() => {
    const dlg = activeDialog();
    if (dlg?.kind === "renameBranch") {
      renameBranchNewName.set(dlg.currentName);
    }
  });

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

  // Add / Remove Worktree state
  const wtBranch = signal("");
  const wtPath = signal("");
  const wtPathEdited = signal(false);
  const wtOpenAfter = signal(true);
  const wtForceRemove = signal(false);
  const wtBusy = signal(false);

  function suggestSiblingWorktreePath(repoPath: string | undefined, branchName: string): string {
    if (!repoPath) return "";
    const trimmed = repoPath.replace(/[\\/]+$/, "");
    const sep = trimmed.includes("\\") ? "\\" : "/";
    const lastSep = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    const parent = lastSep > 0 ? trimmed.slice(0, lastSep) : trimmed;
    const repoLeaf = lastSep >= 0 ? trimmed.slice(lastSep + 1) : "repo";
    const slug = branchName
      .trim()
      .replace(/^origin\//, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!slug) return "";
    return `${parent}${sep}${repoLeaf}-${slug}`;
  }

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

    queueMicrotask(() => {
      if (dlg.kind === "ignoreRule") {
        void GitCrest.previewIgnoreRule(dlg.repoId, dlg.path, ignoreMode(), ignoreTarget())
          .then((rule) => ignorePreview.set(rule))
          .catch(() => ignorePreview.set(null));
      } else if (dlg.kind === "addWorktree") {
        const initBranch = dlg.branch ?? "";
        wtBranch.set(initBranch);
        wtPathEdited.set(false);
        wtOpenAfter.set(true);
        wtBusy.set(false);
        wtPath.set(suggestSiblingWorktreePath(activeRepository()?.path, initBranch));
      } else if (dlg.kind === "removeWorktree") {
        wtForceRemove.set(false);
        wtBusy.set(false);
      } else if (dlg.kind === "reflog") {
        reflogLoading.set(true);
        void GitCrest.readReflog(dlg.repoId, reflogRef(), 0, 80)
          .then((page) => reflogPage.set(page))
          .catch((err) => pushNotice("error", formatCoreError(err)))
          .finally(() => reflogLoading.set(false));
      } else if (dlg.kind === "compare") {
        if (dlg.base !== undefined) compareBase.set(dlg.base);
        if (dlg.head !== undefined) compareHead.set(dlg.head);
        compareResult.set(null);
        if (dlg.base) {
          void runCompare(dlg.repoId);
        }
      } else if (dlg.kind === "submodules") {
        submodulesLoading.set(true);
        void GitCrest.listSubmodules(dlg.repoId)
          .then((items) => submodulesList.set(items))
          .catch((err) => pushNotice("error", formatCoreError(err)))
          .finally(() => submodulesLoading.set(false));
      }
    });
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
          class={`w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="E:\path\to\repository"
          value={openPath()}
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
        <Text class={`text-xs ${palette().text}`}>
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
              <Text class={`text-xs font-mono ${palette().textSecondary}`}>{dlg.path}</Text>
              <View class="flex-row items-center gap-1.5">
                {(["file", "extension", "folder"] as const).map((m) => (
                  <Button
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
                <View class={`p-2.5 rounded border ${palette().border} ${palette().canvas}`}>
                  <Text class={`text-[11px] ${palette().textMuted}`}>
                    Target: {ignorePreview()!.file}
                    {ignorePreview()!.alreadyPresent ? " (already present)" : ""}
                  </Text>
                  <Text class={`text-xs font-mono mt-1 ${palette().accentText}`}>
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
        <Text class={`text-xs font-mono ${palette().dangerText}`}>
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
          class={`w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="Shelf name..."
          value={shelfName()}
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
            class={`w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="feature/my-branch"
            value={branchName()}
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
            class={`w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="v0.2.0"
            value={tagName()}
            onChange={({ value }: { value: string }) => tagName.set(value)}
          />
          <Input
            class={`w-full px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Annotation message (optional)..."
            value={tagMessage()}
            onChange={({ value }: { value: string }) => tagMessage.set(value)}
          />
        </View>
      </Dialog>

      {/* 8. Add Worktree Dialog (v0.1.13 `NewWorktreeDialog`) */}
      <Dialog
        open={() => activeDialog()?.kind === "addWorktree"}
        title={() => t("nw.title")}
        subtitle={() =>
          uiText(
            "在独立目录检出分支，以便在不中断当前工作的情况下并行开发。",
            "Check out a branch in a separate folder so you can work in parallel.",
          )
        }
        widthClass="w-[500px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => t("common.cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => (wtBusy() ? uiText("正在创建…", "Creating…") : t("picker.newWorktree"))}
              variant="primary"
              disabled={() => wtBusy() || !wtBranch().trim() || !wtPath().trim()}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "addWorktree") return;
                const targetPath = wtPath().trim();
                const targetBranch = wtBranch().trim();
                wtBusy.set(true);
                try {
                  const task = await GitCrest.addWorktree(
                    dlg.repoId,
                    targetBranch,
                    targetPath,
                    Boolean(dlg.fromRemote),
                  );
                  upsertTask(task);
                  closeDialog();
                  const finished = await waitForTaskCompletion(task.taskId);
                  void getOrCreateRepoScope(dlg.repoId).refreshWorktrees();
                  if (!finished || finished.status === "succeeded") {
                    pushNotice(
                      "success",
                      uiText(`已创建工作树：${targetBranch}`, `Created worktree: ${targetBranch}`),
                      targetPath,
                    );
                    if (wtOpenAfter()) {
                      void openRepository(targetPath);
                    }
                  }
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                } finally {
                  wtBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-3">
          <View class="flex-col gap-1">
            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
              {() => uiText("分支名称", "Branch name")}
            </Text>
            <Input
              autoFocus={true}
              class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
              placeholder={uiText("输入已有或新分支名称…", "Existing or new branch name…")}
              value={wtBranch()}
              onChange={({ value }: { value: string }) => {
                wtBranch.set(value);
                if (!wtPathEdited()) {
                  wtPath.set(suggestSiblingWorktreePath(activeRepository()?.path, value));
                }
              }}
            />
          </View>

          <View class="flex-col gap-1">
            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
              {() => t("bs.newWorktreeFolder")}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <Input
                class={`flex-1 h-[32px] px-2.5 ${palette().inputClass}`}
                placeholder={uiText("选择或输入工作树目标目录路径…", "Target worktree folder path…")}
                value={wtPath()}
                onChange={({ value }: { value: string }) => {
                  wtPathEdited.set(true);
                  wtPath.set(value);
                }}
              />
              <Button
                label={() => t("bs.browse")}
                size="sm"
                variant="secondary"
                onPress={async () => {
                  const dir = await GitCrest.chooseFolder(
                    uiText("选择工作树父目录", "Select Parent Folder for Worktree"),
                  );
                  if (dir) {
                    const slug =
                      wtBranch()
                        .trim()
                        .replace(/^origin\//, "")
                        .replace(/[^a-zA-Z0-9._-]+/g, "-")
                        .replace(/^-+|-+$/g, "") || "worktree";
                    const sep = dir.includes("\\") ? "\\" : "/";
                    wtPathEdited.set(true);
                    wtPath.set(`${dir.replace(/[\\/]+$/, "")}${sep}${slug}`);
                  }
                }}
              />
            </View>
          </View>

          <View
            onPress={() => wtOpenAfter.set(!wtOpenAfter())}
            class="flex-row items-center gap-2 cursor-pointer pt-0.5"
          >
            <View
              class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
                wtOpenAfter()
                  ? `${palette().accentBg} ${palette().accentBorder}`
                  : `${palette().borderStrong} ${palette().canvas}`
              }`}
            >
              {wtOpenAfter() ? <Icon name="check" size={10} tone="onAccent" /> : null}
            </View>
            <Text class={`text-[12.5px] ${palette().textSecondary}`}>
              {() => uiText("创建后立即在新标签页中打开该工作树", "Open the new worktree in a tab right after creation")}
            </Text>
          </View>
        </View>
      </Dialog>

      {/* 8b. Remove Worktree Confirmation Dialog (v0.1.13 `RemoveWorktreeDialog`) */}
      <Dialog
        open={() => activeDialog()?.kind === "removeWorktree"}
        title={() => t("rw.title")}
        subtitle={() =>
          uiText(
            "将解除该关联工作树并清理其本地目录（不会删除对应 Git 分支）。",
            "Removes this linked worktree and its folder without deleting the Git branch.",
          )
        }
        widthClass="w-[460px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => t("common.cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => (wtBusy() ? uiText("正在移除…", "Removing…") : t("wt.menuRemove"))}
              variant="danger"
              disabled={() => {
                const dlg = activeDialog();
                if (dlg?.kind !== "removeWorktree") return true;
                return wtBusy() || (Boolean(dlg.isDirty) && !wtForceRemove());
              }}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "removeWorktree") return;
                wtBusy.set(true);
                try {
                  const task = await GitCrest.removeWorktree(
                    dlg.repoId,
                    dlg.path,
                    wtForceRemove(),
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", uiText("正在移除工作树…", "Removing worktree…"), dlg.path);
                  void getOrCreateRepoScope(dlg.repoId).refreshWorktrees();
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                } finally {
                  wtBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const dlg = activeDialog();
          if (dlg?.kind !== "removeWorktree") return null;
          return (
            <View class="flex-col gap-2.5">
              <View class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().canvas} flex-col gap-1`}>
                {dlg.branch ? (
                  <Text class={`text-[13px] font-semibold ${palette().text}`}>{dlg.branch}</Text>
                ) : null}
                <Text class={`text-[12px] font-mono ${palette().textMuted}`}>{dlg.path}</Text>
              </View>
              {dlg.isDirty ? (
                <View class="flex-col gap-2">
                  <View
                    class={`px-2.5 py-2 rounded-[5px] border ${palette().warningBorder} ${palette().warningBg} flex-row items-center gap-2`}
                  >
                    <Icon name="warning" size={14} tone="warning" />
                    <Text class={`text-[12px] flex-1 ${palette().warningText}`}>
                      {() =>
                        uiText(
                          "该工作树包含未提交改动，必须勾选强制移除才会删除。",
                          "This worktree has uncommitted changes. Confirm force removal to proceed.",
                        )
                      }
                    </Text>
                  </View>
                  <View
                    onPress={() => wtForceRemove.set(!wtForceRemove())}
                    class="flex-row items-center gap-2 cursor-pointer"
                  >
                    <View
                      class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
                        wtForceRemove()
                          ? `${palette().accentBg} ${palette().accentBorder}`
                          : `${palette().borderStrong} ${palette().canvas}`
                      }`}
                    >
                      {wtForceRemove() ? <Icon name="check" size={10} tone="onAccent" /> : null}
                    </View>
                    <Text class={`text-[12.5px] ${palette().dangerText}`}>
                      {() => uiText("强制移除并丢弃未提交改动", "Force remove and discard uncommitted changes")}
                    </Text>
                  </View>
                </View>
              ) : null}
            </View>
          );
        }}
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
              class={`flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="HEAD or refs/heads/main"
              value={reflogRef()}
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
                    <Text class={`text-xs ${palette().textMuted}`}>Loading reflog...</Text>
                  </View>
                );
              }
              const page = reflogPage();
              if (!page || page.entries.length === 0) {
                return (
                  <View class="p-4 items-center">
                    <Text class={`text-xs ${palette().textMuted}`}>No reflog entries.</Text>
                  </View>
                );
              }
              return (
                <View class="flex-col">
                  {page.backups.length > 0 ? (
                    <View class="mb-2">
                      <Text class={`text-[11px] font-semibold mb-1 ${palette().warningText}`}>
                        GitCrest Safety Backups ({page.backups.length})
                      </Text>
                      {page.backups.map((b) => (
                        <View
                          class={`flex-row items-center justify-between px-2 py-1.5 border-b ${palette().border}`
                          }
                        >
                          <View class="flex-col">
                            <Text class={`text-xs font-mono ${palette().text}`}>
                              {b.shortOid} · {b.kind}
                            </Text>
                            <Text class={`text-[11px] ${palette().textMuted}`}>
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
                      class={`flex-row items-center justify-between px-2 py-1.5 border-b ${palette().border} gap-2`
                      }
                    >
                      <View class="flex-col flex-1 min-w-0">
                        <View class="flex-row items-center gap-1.5">
                          <Badge label={entry.selector} tone="accent" />
                          <Text class={`text-xs font-mono ${palette().textSecondary}`}>
                            {entry.shortOid}
                          </Text>
                        </View>
                        <Text class={`text-xs ${palette().text} mt-0.5`}>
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
                          label="Reset…"
                          size="xs"
                          variant="ghost"
                          onPress={() => {
                            openDialog({
                              kind: "reset",
                              repoId: dlg.repoId,
                              targetOid: entry.oid,
                              initialMode: "soft",
                            });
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
                  class={`flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="Base (e.g. main)"
                  value={compareBase()}
                  onChange={({ value }: { value: string }) => compareBase.set(value)}
                />
                <Button
                  label={() => (compareTwoDot() ? ".." : "...")}
                  size="xs"
                  onPress={() => compareTwoDot.set(!compareTwoDot())}
                />
                <Input
                  class={`flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="Head (leave blank for Worktree)"
                  value={compareHead()}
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

                  <Scroll class={`max-h-72 rounded border ${palette().border}`}>
                    {compareResult()!.files.length === 0 ? (
                      <View class="p-4 items-center">
                        <Text class={`text-xs ${palette().textMuted}`}>
                          No file differences between these revisions.
                        </Text>
                      </View>
                    ) : (
                      compareResult()!.files.map((file) => (
                        <View
                          class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border}`
                          }
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <Badge label={file.kind} />
                            <Text class={`text-xs font-mono ${palette().text}`}>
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
                  <Text class={`text-xs ${palette().textMuted}`}>Loading submodules...</Text>
                </View>
              );
            }
            const list = submodulesList();
            if (list.length === 0) {
              return (
                <View class="p-4 items-center">
                  <Text class={`text-xs ${palette().textMuted}`}>
                    This repository has no submodules.
                  </Text>
                </View>
              );
            }
            return list.map((sub) => (
              <View
                class={`flex-row items-center justify-between px-2.5 py-2 border-b ${palette().border}`
                }
              >
                <View class="flex-col gap-0.5 flex-1">
                  <Text class={`text-xs font-medium ${palette().text}`}>{sub.path}</Text>
                  <Text class={`text-[11px] font-mono ${palette().textMuted}`}>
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

      {/* 12. Rename Local Branch Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "renameBranch"}
        title={() => uiText("重命名本地分支", "Rename Local Branch")}
        subtitle={() => {
          const d = activeDialog();
          return d?.kind === "renameBranch"
            ? uiText(`将分支 ${d.currentName} 重命名为新名称`, `Rename branch ${d.currentName}`)
            : "";
        }}
        widthClass="w-[440px]"
        onClose={() => {
          if (!renameBranchBusy()) closeDialog();
        }}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => t("common.cancel")}
              variant="ghost"
              disabled={() => renameBranchBusy()}
              onPress={closeDialog}
            />
            <Button
              label={() =>
                renameBranchBusy() ? uiText("重命名中…", "Renaming…") : uiText("确认重命名", "Rename")
              }
              variant="primary"
              disabled={() => {
                const d = activeDialog();
                const next = renameBranchNewName().trim();
                return (
                  renameBranchBusy() ||
                  d?.kind !== "renameBranch" ||
                  !next ||
                  next === d.currentName
                );
              }}
              onPress={async () => {
                const d = activeDialog();
                if (d?.kind !== "renameBranch") return;
                const next = renameBranchNewName().trim();
                renameBranchBusy.set(true);
                try {
                  const task = await GitCrest.renameBranch(d.repoId, d.currentName, next);
                  upsertTask(task);
                  closeDialog();
                  const finished = await waitForTaskCompletion(task.taskId);
                  if (!finished || finished.status === "succeeded") {
                    pushNotice(
                      "success",
                      uiText("已重命名分支", "Branch renamed"),
                      `${d.currentName} → ${next}`,
                    );
                    void getOrCreateRepoScope(d.repoId).refreshBranches();
                  }
                } catch (err) {
                  pushNotice("error", uiText("重命名分支失败", "Rename failed"), formatCoreError(err));
                } finally {
                  renameBranchBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-2">
          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
            {() => uiText("新分支名称", "New branch name")}
          </Text>
          <Input
            autoFocus={true}
            class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
            placeholder="feature/new-name"
            value={renameBranchNewName()}
            onChange={({ value }: { value: string }) => renameBranchNewName.set(value)}
          />
        </View>
      </Dialog>

      {/* 13. Shared Destructive / Review Confirmation Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "confirmAction"}
        title={() => {
          const d = activeDialog();
          return d?.kind === "confirmAction" ? d.title : "";
        }}
        subtitle={() => {
          const d = activeDialog();
          return d?.kind === "confirmAction" ? (d.subtitle ?? "") : "";
        }}
        widthClass="w-[460px]"
        onClose={() => {
          if (!confirmActionBusy()) closeDialog();
        }}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => t("common.cancel")}
              variant="ghost"
              disabled={() => confirmActionBusy()}
              onPress={closeDialog}
            />
            <Button
              label={() => {
                const d = activeDialog();
                return d?.kind === "confirmAction" ? d.confirmLabel : t("common.confirm");
              }}
              variant={
                activeDialog()?.kind === "confirmAction" &&
                (activeDialog() as { danger?: boolean }).danger
                  ? "danger"
                  : "primary"
              }
              disabled={() => confirmActionBusy()}
              onPress={async () => {
                const d = activeDialog();
                if (d?.kind !== "confirmAction") return;
                confirmActionBusy.set(true);
                try {
                  await d.onConfirm();
                  closeDialog();
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                } finally {
                  confirmActionBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "confirmAction") return null;
          return (
            <View class="flex-col gap-2">
              {d.detail ? (
                <Text class={`text-[12.5px] font-mono ${palette().textSecondary}`}>{d.detail}</Text>
              ) : null}
              {d.targets && d.targets.length > 0 ? (
                <Scroll class="max-h-40">
                  <View
                    class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}
                  >
                    {d.targets.map((item) => (
                      <Text class={`text-[12px] font-mono ${palette().text}`}>{item}</Text>
                    ))}
                  </View>
                </Scroll>
              ) : null}
            </View>
          );
        }}
      </Dialog>
    </>
  );
}
