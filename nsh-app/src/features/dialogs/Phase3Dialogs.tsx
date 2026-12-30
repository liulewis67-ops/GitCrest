// Phase 3 Repository & History Dialogs: OpenRepo, RemoveRepo, IgnoreRule, DiscardFile, QuickShelve,
// CreateBranch, CreateTag, AddWorktree, Reflog, Compare Revisions, and Submodules.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  type CompareResultDto,
  type IgnoreRuleDto,
  type PipelineImportDto,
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
  refreshCatalog,
  removeRepositoryFromCatalog,
  upsertTask,
  waitForTaskCompletion,
} from "../../stores";
import { palette } from "../../theme/tokens";

export function Phase3Dialogs() {
  // Pipeline Import dialog state
  const importJsonText = signal("");
  const importPreview = signal<PipelineImportDto | null>(null);
  const importSourceJson = signal("");
  const importBusy = signal(false);

  // Confirm Action dialog state
  const confirmActionBusy = signal(false);

  // Rename Branch dialog state
  const renameBranchNewName = signal("");
  const renameBranchBusy = signal(false);

  async function submitCreateBranch() {
    const dlg = activeDialog();
    const name = branchName().trim();
    if (dlg?.kind !== "createBranch" || !name) return;
    const checkout = branchCheckout();
    const repoId = dlg.repoId;
    try {
      const task = await GitCrest.createBranch(repoId, name, checkout, dlg.startPoint ?? "");
      upsertTask(task);
      branchName.set("");
      closeDialog();
      const finished = await waitForTaskCompletion(task.taskId);
      if (finished && finished.status !== "succeeded") {
        pushNotice(
          "error",
          uiText("创建分支失败", "Create branch failed"),
          finished.message || undefined,
        );
        return;
      }
      pushNotice(
        "success",
        checkout
          ? uiText(`已创建并切换到分支 ${name}`, `Created and switched to ${name}`)
          : uiText(`已创建分支 ${name}`, `Created branch ${name}`),
      );
      const scope = getOrCreateRepoScope(repoId);
      void scope.refreshBranches();
      void refreshCatalog();
      void scope.refreshWorktrees();
      if (checkout) {
        void scope.refreshStatus(true);
        if (scope.mode() === "history") {
          void scope.loadHistory(0, 100);
        }
      }
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    }
  }

  effect(() => {
    const dlg = activeDialog();
    if (dlg?.kind === "renameBranch") {
      renameBranchNewName.set(dlg.currentName);
    } else if (dlg?.kind === "pipelineImport") {
      importJsonText.set("");
      importPreview.set(null);
      importSourceJson.set("");
      importBusy.set(false);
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
        title={() => uiText("打开本地仓库", "Open Local Repository")}
        subtitle={() =>
          uiText(
            "输入本地仓库路径，或使用系统文件夹选择器浏览",
            "Enter a repository path or browse using the native folder picker",
          )
        }
        widthClass="w-[480px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => uiText("浏览文件夹…", "Browse Folder…")}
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
              label={() => uiText("打开", "Open")}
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
          autoFocus={true}
          class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
          placeholder="E:\path\to\repository"
          value={openPath()}
          onChange={({ value }: { value: string }) => openPath.set(value)}
          onSubmit={async () => {
            const p = openPath().trim();
            if (!p) return;
            closeDialog();
            openPath.set("");
            await openRepository(p);
          }}
        />
      </Dialog>

      {/* 2. Confirm Remove Repository from Catalog */}
      <Dialog
        open={() => activeDialog()?.kind === "confirmRemoveRepo"}
        title={() => uiText("从列表移除仓库", "Remove Repository from List")}
        subtitle={() =>
          uiText(
            "磁盘上的文件不会被删除，仅从 GitCrest 书签列表中移除。",
            "Files on disk are never deleted — this only removes the bookmark from GitCrest.",
          )
        }
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("移除", "Remove")}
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
        title={() => uiText("添加忽略规则", "Add Ignore Rule")}
        subtitle={() =>
          uiText(
            "将匹配规则添加到 .gitignore（团队共享）或 .git/info/exclude（仅本地私有）",
            "Add a pattern to .gitignore (shared) or .git/info/exclude (private)",
          )
        }
        widthClass="w-[480px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("添加规则", "Add Rule")}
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
                  <Text class={`text-[12px] ${palette().textMuted}`}>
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
        title={() => uiText("丢弃文件更改", "Discard File Changes")}
        subtitle={() =>
          uiText(
            "已跟踪文件的修改可通过撤销恢复；删除未跟踪文件后无法恢复。",
            "Tracked modifications can be undone via Undo; deleted untracked files are permanent.",
          )
        }
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("丢弃更改", "Discard Changes")}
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
        title={() => uiText("搁置更改", "Shelve Changes")}
        subtitle={() =>
          uiText(
            "将选中的更改保存为可重复应用的本地 GitCrest 搁置补丁",
            "Save selected changes as a reusable GitCrest shelf patch",
          )
        }
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("搁置", "Shelve")}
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
          autoFocus={true}
          class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
          placeholder={uiText("输入搁置名称…", "Shelf name...")}
          value={shelfName()}
          onChange={({ value }: { value: string }) => shelfName.set(value)}
          onSubmit={async () => {
            const dlg = activeDialog();
            if (dlg?.kind !== "quickShelve") return;
            try {
              const task = await GitCrest.quickShelve(dlg.repoId, shelfName(), dlg.paths);
              upsertTask(task);
              closeDialog();
              pushNotice("success", uiText("已搁置更改", "Shelved changes"), shelfName());
            } catch (err) {
              pushNotice("error", formatCoreError(err));
            }
          }}
        />
      </Dialog>

      {/* 6. Create Branch Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "createBranch"}
        title={() => uiText("新建分支", "Create Branch")}
        subtitle={() =>
          uiText(
            "在 HEAD 或选中提交处创建新的本地分支",
            "Create a new local branch at HEAD or the chosen commit",
          )
        }
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("创建分支", "Create Branch")}
              variant="primary"
              disabled={() => !branchName().trim()}
              onPress={() => void submitCreateBranch()}
            />
          </View>
        }
      >
        <View class="flex-col gap-2">
          <Input
            autoFocus={true}
            class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
            placeholder="feature/my-branch"
            value={branchName()}
            onChange={({ value }: { value: string }) => branchName.set(value)}
            onSubmit={() => void submitCreateBranch()}
          />
          <View class="flex-row items-center justify-between">
            <Button
              label={() =>
                branchCheckout()
                  ? uiText("创建后立即切换", "Checkout immediately")
                  : uiText("保持当前分支", "Stay on current branch")
              }
              icon={() => (branchCheckout() ? "check" : "branch")}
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
        title={() => uiText("创建标签", "Create Tag")}
        subtitle={() =>
          uiText(
            "留空备注将创建轻量标签，填写备注将创建附注标签",
            "Leave message blank for a lightweight tag, or fill in for an annotated tag",
          )
        }
        widthClass="w-[440px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("创建标签", "Create Tag")}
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
            autoFocus={true}
            class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
            placeholder="v0.2.0"
            value={tagName()}
            onChange={({ value }: { value: string }) => tagName.set(value)}
            onSubmit={async () => {
              const dlg = activeDialog();
              if (dlg?.kind !== "createTag" || !tagName().trim()) return;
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
                pushNotice("success", uiText(`已创建标签 ${tag.name}`, `Created tag ${tag.name}`), tag.shortOid);
                void getOrCreateRepoScope(dlg.repoId).refreshTags();
              } catch (err) {
                pushNotice("error", formatCoreError(err));
              }
            }}
          />
          <Input
            class={`w-full h-[32px] px-2.5 ${palette().inputClass}`}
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
                  if (finished?.status === "succeeded") {
                    pushNotice(
                      "success",
                      uiText(`已创建工作树：${targetBranch}`, `Created worktree: ${targetBranch}`),
                      targetPath,
                    );
                    if (wtOpenAfter()) {
                      void openRepository(targetPath);
                    }
                  } else {
                    pushNotice(
                      "error",
                      uiText("创建工作树失败", "Failed to create worktree"),
                      finished?.message || undefined,
                    );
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
                  const done = await waitForTaskCompletion(task.taskId);
                  void getOrCreateRepoScope(dlg.repoId).refreshWorktrees();
                  if (done?.status === "succeeded") {
                    closeDialog();
                    pushNotice("success", uiText("已移除工作树", "Worktree removed"), dlg.path);
                  } else {
                    pushNotice(
                      "error",
                      uiText("移除工作树失败", "Failed to remove worktree"),
                      done?.message || undefined,
                    );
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
        title={() => uiText("Reflog 与安全备份", "Reflog & Safety Backups")}
        subtitle={() =>
          uiText(
            "查看 HEAD 移动记录与 GitCrest 自动创建的安全备份引用",
            "Inspect HEAD movements and GitCrest safety backup refs",
          )
        }
        widthClass="w-[640px]"
        onClose={closeDialog}
      >
        <View class="flex-col gap-2">
          <View class="flex-row items-center gap-1.5">
            <Input
              class={`flex-1 h-[30px] px-2.5 ${palette().inputClass}`}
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

          <Scroll smoothWheel class="max-h-80">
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
                      <Text class={`text-[12px] font-semibold mb-1 ${palette().warningText}`}>
                        {uiText(
                          `GitCrest 安全备份 (${page.backups.length})`,
                          `GitCrest Safety Backups (${page.backups.length})`,
                        )}
                      </Text>
                      {page.backups.map((b) => {
                        const isRebase = b.reference.startsWith("refs/gitcrest/rebase-backups/");
                        const isReset = b.reference.startsWith("refs/gitcrest/reset-backups/");
                        return (
                          <View
                            class={`flex-row items-center justify-between px-2 py-1.5 border-b gap-2 ${palette().border}`}
                          >
                            <View class="flex-col flex-1 min-w-0">
                              <Text class={`text-[12px] font-mono ${palette().text}`}>
                                {b.shortOid} · {b.kind}
                              </Text>
                              <Text class={`text-[12px] truncate ${palette().textMuted}`}>
                                {b.subject}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1 shrink-0">
                              <Button
                                label={() => uiText("复制 SHA", "Copy SHA")}
                                size="xs"
                                variant="ghost"
                                onPress={() => GitCrest.copyToClipboard(b.oid)}
                              />
                              {isRebase || isReset ? (
                                <Button
                                  label={() =>
                                    isRebase
                                      ? uiText("回滚变基", "Rollback")
                                      : uiText("恢复重置", "Restore")
                                  }
                                  size="xs"
                                  variant="secondary"
                                  onPress={() => {
                                    const headOid = activeRepository()?.head ?? "";
                                    if (!headOid) {
                                      pushNotice(
                                        "error",
                                        uiText("无法确定当前 HEAD", "Current HEAD is unavailable"),
                                      );
                                      return;
                                    }
                                    openDialog({
                                      kind: "confirmAction",
                                      title: isRebase
                                        ? uiText("确认回滚变基备份", "Confirm Rebase Rollback")
                                        : uiText("确认恢复重置备份", "Confirm Reset Restore"),
                                      subtitle: uiText(
                                        "将把当前分支恢复到此安全备份记录的提交位置（需工作区干净）。",
                                        "Restores the current branch to this safety backup commit (requires a clean working tree).",
                                      ),
                                      detail: `${b.shortOid} · ${b.subject}`,
                                      confirmLabel: isRebase
                                        ? uiText("确认回滚", "Rollback Rebase")
                                        : uiText("确认恢复", "Restore Reset"),
                                      danger: true,
                                      onConfirm: async () => {
                                        const task = isRebase
                                          ? await GitCrest.rollbackRebaseBackup(
                                              dlg.repoId,
                                              headOid,
                                              b.reference,
                                              b.oid,
                                            )
                                          : await GitCrest.restoreResetBackup(
                                              dlg.repoId,
                                              headOid,
                                              b.reference,
                                              b.oid,
                                            );
                                        upsertTask(task);
                                        pushNotice(
                                          "success",
                                          isRebase
                                            ? uiText("已提交变基回滚任务", "Rebase rollback queued")
                                            : uiText("已提交重置恢复任务", "Reset restore queued"),
                                          b.shortOid,
                                        );
                                      },
                                    });
                                  }}
                                />
                              ) : null}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {page.entries.map((entry) => (
                    <View
                      class={`flex-row items-center justify-between px-2 py-1.5 border-b ${palette().border} gap-2 min-w-0`
                      }
                    >
                      <View class="flex-col flex-1 min-w-0">
                        <View class="flex-row items-center gap-1.5">
                          <Badge label={entry.selector} tone="accent" />
                          <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                            {entry.shortOid}
                          </Text>
                        </View>
                        <Text class={`text-[12px] truncate ${palette().text} mt-0.5`}>
                          {entry.message}
                        </Text>
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1">
                        <Button
                          label={() => uiText("查看", "Inspect")}
                          size="xs"
                          onPress={() => {
                            closeDialog();
                            void getOrCreateRepoScope(dlg.repoId).inspectCommit(entry.oid);
                          }}
                        />
                        <Button
                          label={() => uiText("重置…", "Reset…")}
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
        title={() => uiText("比较提交 / 分支", "Compare Revisions / Branches")}
        subtitle={() =>
          uiText(
            "比较任意两个提交、分支、标签或工作区，并在 Diff 窗口中查看差异",
            "Compare any two commits, branches, tags, or working tree and open files in DiffWindow",
          )
        }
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
                  class={`flex-1 h-[30px] px-2.5 ${palette().inputClass}`}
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
                  class={`flex-1 h-[30px] px-2.5 ${palette().inputClass}`}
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

                  <Scroll smoothWheel class={`max-h-72 rounded border ${palette().border}`}>
                    {compareResult()!.files.length === 0 ? (
                      <View class="p-4 items-center">
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() => uiText("这两个版本之间没有文件差异。", "No file differences between these revisions.")}
                        </Text>
                      </View>
                    ) : (
                      compareResult()!.files.map((file) => (
                        <View
                          class={`flex-row items-center justify-between gap-2 px-3 py-1.5 border-b ${palette().border} min-w-0`
                          }
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                            <Badge label={file.kind} />
                            <Text class={`text-[12px] font-mono flex-1 min-w-0 truncate ${palette().text}`}>
                              {file.path}
                            </Text>
                          </View>
                          <View class="shrink-0">
                            <Button
                              label={() => uiText("打开差异 ↗", "Open Diff ↗")}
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
        title={() => uiText("子模块 (Submodules)", "Submodules")}
        subtitle={() =>
          uiText(
            "查看子模块检出状态并执行递归初始化与更新",
            "Inspect submodule checkouts and run recursive init/update tasks",
          )
        }
        widthClass="w-[560px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("关闭", "Close")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("更新已初始化", "Update Initialized")}
              variant="secondary"
              disabled={() => submodulesList().length === 0}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "submodules") return;
                try {
                  const task = await GitCrest.updateSubmodules(dlg.repoId, [], false);
                  upsertTask(task);
                  pushNotice("info", uiText("正在更新已初始化的子模块…", "Updating initialized submodules..."));
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
            <Button
              label={() => uiText("初始化并全部更新", "Init & Update All")}
              variant="primary"
              disabled={() => submodulesList().length === 0}
              onPress={async () => {
                const dlg = activeDialog();
                if (dlg?.kind !== "submodules") return;
                try {
                  const task = await GitCrest.updateSubmodules(dlg.repoId, [], true);
                  upsertTask(task);
                  pushNotice("info", uiText("正在初始化并更新所有子模块…", "Initializing and updating all submodules..."));
                } catch (err) {
                  pushNotice("error", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        <Scroll smoothWheel class="max-h-64">
          {() => {
            if (submodulesLoading()) {
              return (
                <View class="p-4 items-center">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => uiText("正在加载子模块…", "Loading submodules...")}
                  </Text>
                </View>
              );
            }
            const list = submodulesList();
            if (list.length === 0) {
              return (
                <View class="p-4 items-center">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => uiText("当前仓库不包含子模块。", "This repository has no submodules.")}
                  </Text>
                </View>
              );
            }
            return list.map((sub) => (
              <View
                class={`flex-row items-center justify-between gap-2 px-2.5 py-2 border-b ${palette().border} min-w-0`
                }
              >
                <View class="flex-col gap-0.5 flex-1 min-w-0 overflow-hidden">
                  <Text class={`text-[12px] font-medium truncate ${palette().text}`}>{sub.path}</Text>
                  <Text class={`text-[12px] font-mono truncate ${palette().textMuted}`}>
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
                  if (finished?.status === "succeeded") {
                    pushNotice(
                      "success",
                      uiText("已重命名分支", "Branch renamed"),
                      `${d.currentName} → ${next}`,
                    );
                    void getOrCreateRepoScope(d.repoId).refreshBranches();
                    void refreshCatalog();
                  } else {
                    pushNotice(
                      "error",
                      uiText("重命名分支失败", "Rename failed"),
                      finished?.message || undefined,
                    );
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
        preventClose={() => confirmActionBusy()}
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
                return d?.kind === "confirmAction" ? d.confirmLabel : uiText("确认", "Confirm");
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
                  if (activeDialog() === d) {
                    closeDialog();
                  }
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
                <Scroll smoothWheel class="max-h-40">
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
      {/* 15. Shelf / Stash Patch Diff Preview */}
      <Dialog
        open={() => activeDialog()?.kind === "patchPreview"}
        title={() => {
          const d = activeDialog();
          return d?.kind === "patchPreview" ? d.title : uiText("补丁差异预览", "Patch Preview");
        }}
        subtitle={() => {
          const d = activeDialog();
          return d?.kind === "patchPreview" ? (d.subtitle ?? "") : "";
        }}
        widthClass="w-[680px]"
        onClose={closeDialog}
        footer={
          <Button label={() => uiText("关闭", "Close")} variant="secondary" onPress={closeDialog} />
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "patchPreview") return null;
          const allLines = d.patch ? d.patch.split(/\r?\n/) : [];
          const maxLines = 450;
          const visibleLines = allLines.slice(0, maxLines);
          const truncated = allLines.length > maxLines;
          return (
            <View class="flex-col gap-3">
              {d.warning ? (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().warningBorder} ${palette().warningBg}`}
                >
                  <Text class={`text-[12px] ${palette().warningText}`}>{d.warning}</Text>
                </View>
              ) : null}
              {d.paths.length > 0 ? (
                <View class="flex-col gap-1">
                  <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                    {() => uiText(`涉及文件 (${d.paths.length})`, `Affected files (${d.paths.length})`)}
                  </Text>
                  <View class="flex-row flex-wrap gap-1">
                    {d.paths.slice(0, 24).map((p) => (
                      <Badge label={p} tone="neutral" />
                    ))}
                    {d.paths.length > 24 ? (
                      <Badge
                        label={uiText(`+${d.paths.length - 24} 个文件`, `+${d.paths.length - 24} more`)}
                        tone="accent"
                      />
                    ) : null}
                  </View>
                </View>
              ) : null}
              <View
                class={`rounded-[6px] border ${palette().border} ${palette().canvas} p-2.5 flex-col gap-0.5`}
              >
                {visibleLines.length === 0 ? (
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => uiText("该条目没有可展示的文本差异内容。", "No textual diff content available.")}
                  </Text>
                ) : (
                  visibleLines.map((line) => {
                    const colorClass = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")
                      ? `font-semibold ${palette().text}`
                      : line.startsWith("@@")
                        ? palette().accentStrongText
                        : line.startsWith("+")
                          ? palette().successText
                          : line.startsWith("-")
                            ? palette().dangerText
                            : palette().textSecondary;
                    return (
                      <Text class={`text-[12px] font-mono leading-[18px] ${colorClass}`}>
                        {line || " "}
                      </Text>
                    );
                  })
                )}
                {truncated ? (
                  <Text class={`text-[12px] pt-2 ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        `已截断显示前 ${maxLines} 行（共 ${allLines.length} 行）。`,
                        `Showing first ${maxLines} of ${allLines.length} patch lines.`,
                      )
                    }
                  </Text>
                ) : null}
              </View>
            </View>
          );
        }}
      </Dialog>

      {/* 16. Import Pipeline Rules (.gitcrest/pipelines.json or pasted JSON) */}
      <Dialog
        open={() => activeDialog()?.kind === "pipelineImport"}
        title={() => uiText("导入项目自动化规则", "Import Project Automation Rules")}
        subtitle={() =>
          uiText(
            "从仓库内的 .gitcrest/pipelines.json 或粘贴的 JSON 预览并导入规则。",
            "Preview and import rules from .gitcrest/pipelines.json or pasted JSON.",
          )
        }
        widthClass="w-[560px]"
        preventClose={() => importBusy()}
        onClose={() => {
          if (!importBusy()) closeDialog();
        }}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => t("common.cancel")}
              variant="ghost"
              disabled={() => importBusy()}
              onPress={closeDialog}
            />
            <Button
              label={() =>
                importBusy()
                  ? uiText("正在导入…", "Importing…")
                  : uiText("确认导入", "Confirm Import")
              }
              variant="primary"
              disabled={() =>
                importBusy() || !importPreview() || (importPreview()?.imported.length ?? 0) === 0
              }
              onPress={async () => {
                const d = activeDialog();
                if (d?.kind !== "pipelineImport") return;
                importBusy.set(true);
                try {
                  const res = await GitCrest.importPipelineRules(
                    d.repoId,
                    importSourceJson(),
                    true,
                  );
                  pushNotice(
                    "success",
                    uiText("已导入自动化规则", "Imported automation rules"),
                    uiText(
                      `新增 ${res.imported.length} 条规则（默认运行前询问）`,
                      `Added ${res.imported.length} rule(s) (all set to ask before running)`,
                    ),
                  );
                  d.onImported?.();
                  closeDialog();
                } catch (err) {
                  pushNotice("error", uiText("导入规则失败", "Import failed"), formatCoreError(err));
                } finally {
                  importBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "pipelineImport") return null;
          const preview = importPreview();
          return (
            <View class="flex-col gap-3">
              <View
                class={`p-2.5 rounded-[6px] border ${palette().warningBorder} ${palette().warningBg}`}
              >
                <Text class={`text-[12px] ${palette().warningText}`}>
                  {() =>
                    uiText(
                      "安全说明：无论导出的文件如何设置，所有导入的规则都会强制默认设置为「运行前询问」，绝不会在后台静默自动推送。",
                      "Safety note: regardless of the source file, every imported rule starts with 'Ask before running' and will never push silently.",
                    )
                  }
                </Text>
              </View>

              <View class="flex-row items-center gap-2">
                <Button
                  label={() =>
                    uiText("读取 .gitcrest/pipelines.json", "Load .gitcrest/pipelines.json")
                  }
                  size="sm"
                  variant="secondary"
                  disabled={() => importBusy()}
                  onPress={async () => {
                    importBusy.set(true);
                    try {
                      const res = await GitCrest.importPipelineRules(d.repoId, "", false);
                      importSourceJson.set("");
                      importPreview.set(res);
                    } catch (err) {
                      importPreview.set(null);
                      pushNotice("error", uiText("无法读取规则文件", "Could not read rules file"), formatCoreError(err));
                    } finally {
                      importBusy.set(false);
                    }
                  }}
                />
                <Button
                  label={() => uiText("预览下方 JSON", "Preview pasted JSON")}
                  size="sm"
                  variant="secondary"
                  disabled={() => importBusy() || !importJsonText().trim()}
                  onPress={async () => {
                    importBusy.set(true);
                    try {
                      const raw = importJsonText().trim();
                      const res = await GitCrest.importPipelineRules(d.repoId, raw, false);
                      importSourceJson.set(raw);
                      importPreview.set(res);
                    } catch (err) {
                      importPreview.set(null);
                      pushNotice("error", uiText("JSON 校验失败", "Invalid rules JSON"), formatCoreError(err));
                    } finally {
                      importBusy.set(false);
                    }
                  }}
                />
              </View>

              <View class="flex-col gap-1">
                <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                  {() => uiText("或粘贴导出的 JSON 内容：", "Or paste exported rules JSON:")}
                </Text>
                <Input
                  class={`w-full h-[96px] p-2 font-mono text-[12px] ${palette().inputClass}`}
                  multiline={true}
                  placeholder='{"schemaVersion": 1, "rules": [...]}'
                  value={importJsonText()}
                  onChange={({ value }: { value: string }) => importJsonText.set(value)}
                />
              </View>

              {preview ? (
                <View class="flex-col gap-1.5">
                  <Text class={`text-[12px] font-semibold ${palette().text}`}>
                    {() =>
                      uiText(
                        `待导入规则预览 (${preview.imported.length})`,
                        `Rules to import (${preview.imported.length})`,
                      )
                    }
                  </Text>
                  {preview.imported.length === 0 ? (
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() => uiText("该文档中不包含任何规则。", "No rules found in this document.")}
                    </Text>
                  ) : (
                    preview.imported.map((rule) => (
                      <View
                        class={`p-2 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-col gap-0.5`}
                      >
                        <View class="flex-row items-center gap-1.5 flex-wrap">
                          <Text class={`text-[12.5px] font-semibold ${palette().text}`}>
                            {rule.name}
                          </Text>
                          <Badge label={rule.branchPattern} tone="neutral" />
                          <Badge
                            label={
                              rule.triggerKind === "afterCommit"
                                ? uiText("提交后", "After commit")
                                : uiText("推送后", "After push")
                            }
                            tone="accent"
                          />
                        </View>
                        <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                          {rule.targets.map((tg) => `${tg.remote}/${tg.branch}`).join(", ") ||
                            rule.commands.map((c) => c.program).join(", ") ||
                            "—"}
                        </Text>
                      </View>
                    ))
                  )}
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>
    </>
  );
}
