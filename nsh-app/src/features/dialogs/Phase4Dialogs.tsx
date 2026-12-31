// Phase 4 Preflight-Backed Dialogs:
// WorkflowDialog (Merge / Cherry-pick / Revert + mainline parent picker),
// InteractiveRebaseDialog, ResetDialog, PullDialog, PushDialog, RemoteManagerDialog,
// CloneDialog, and CreateStashDialog.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  type PullPreflightDto,
  type PushPreflightDto,
  type RebasePreviewDto,
  type RemoteListDto,
  type ResetPreviewDto,
  type StashPreviewDto,
  type StatusRowDto,
  type WorkflowPreflightDto,
} from "../../api/native";
import { Badge, Button, Dialog, Icon } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeDialog,
  closeDialog,
  openDialog,
  openTaskCenterForTask,
  pushNotice,
  refreshTasks,
  updateNotice,
  upsertTask,
  waitForTaskCompletion,
} from "../../stores";
import { gitStatusChipClasses, gitStatusTextColor, palette } from "../../theme/tokens";

type RebaseActionKind = "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";
const REBASE_ACTIONS: RebaseActionKind[] = ["pick", "reword", "edit", "squash", "fixup", "drop"];

interface EditableRebaseItem {
  oid: string;
  subject: string;
  action: RebaseActionKind;
  message: string;
}

function deriveDirFromUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  const seg = trimmed.split(/[/:]/).pop() || "";
  return seg.replace(/\.git$/i, "");
}

function splitPatchByPath(patch: string, knownPaths: string[]): Map<string, string> {
  const sections = new Map<string, string>();
  if (!patch) return sections;
  const knownSet = new Set(knownPaths);
  const rawSections = patch.split(/(?=^diff --git )/m).filter((chunk) => chunk.trim().length > 0);
  for (const chunk of rawSections) {
    const firstLine = chunk.split(/\r?\n/, 1)[0] ?? "";
    let matchedPath = "";
    for (const candidate of knownPaths) {
      if (
        firstLine.endsWith(` b/${candidate}`) ||
        firstLine.endsWith(` "b/${candidate}"`) ||
        firstLine.includes(` a/${candidate} `) ||
        firstLine.includes(` "a/${candidate}" `)
      ) {
        matchedPath = candidate;
        break;
      }
    }
    if (!matchedPath) {
      const m = firstLine.match(/^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/);
      if (m) {
        const bPath = m[2];
        const aPath = m[1];
        if (knownSet.has(bPath)) matchedPath = bPath;
        else if (knownSet.has(aPath)) matchedPath = aPath;
        else matchedPath = bPath;
      }
    }
    if (matchedPath) {
      const existing = sections.get(matchedPath);
      sections.set(matchedPath, existing ? `${existing}\n${chunk}` : chunk);
    }
  }
  return sections;
}

export function Phase4Dialogs() {
  // 1. WorkflowDialog state
  const wfLoading = signal(false);
  const wfPreview = signal<WorkflowPreflightDto | null>(null);
  const wfError = signal("");
  const wfNoFastForward = signal(false);
  const wfMainline = signal(1);

  // 2. InteractiveRebaseDialog state
  const rbLoading = signal(false);
  const rbPreview = signal<RebasePreviewDto | null>(null);
  const rbError = signal("");
  const rbItems = signal<EditableRebaseItem[]>([]);
  const rbConfirmDrop = signal(false);
  const rbConfirmPublished = signal(false);

  // 3. ResetDialog state
  const rstMode = signal<"soft" | "mixed" | "hard">("mixed");
  const rstLoading = signal(false);
  const rstPreview = signal<ResetPreviewDto | null>(null);
  const rstError = signal("");
  const rstConfirmHard = signal(false);

  // 4. PullDialog state
  const pullLoading = signal(false);
  const pullPreview = signal<PullPreflightDto | null>(null);
  const pullError = signal("");
  const pullStrategy = signal<"merge" | "rebase">("merge");

  // 5. PushDialog state
  const pushLoading = signal(false);
  const pushPreview = signal<PushPreflightDto | null>(null);
  const pushError = signal("");
  const pushRemoteName = signal("");
  const pushRemoteBranch = signal("");
  const pushForceWithLease = signal(false);
  const pushTagsMode = signal<"none" | "followTags" | "all">("none");

  // 6. RemoteManagerDialog state
  const remLoading = signal(false);
  const remList = signal<RemoteListDto | null>(null);
  const remError = signal("");
  const newRemoteName = signal("");
  const newRemoteUrl = signal("");
  const editingRemote = signal<string | null>(null);
  const editRemoteUrl = signal("");

  // 7. CloneDialog state
  const cloneUrl = signal("");
  const cloneParent = signal("");
  const cloneDir = signal("");
  const cloneBusy = signal(false);

  // 8. CreateStashDialog state
  const stashMsg = signal("");
  const stashFiles = signal<StatusRowDto[]>([]);
  const stashSelected = signal<string[]>([]);
  const stashLoading = signal(false);
  const stashBusy = signal(false);

  // 9. StashRestoreDialog state (preview + partial file restore)
  const srLoading = signal(false);
  const srPreview = signal<StashPreviewDto | null>(null);
  const srError = signal("");
  const srSelected = signal<string[]>([]);
  const srFocusPath = signal("");
  const srBusy = signal(false);

  async function loadResetPreview(repoId: string, targetOid: string, mode: "soft" | "mixed" | "hard") {
    rstLoading.set(true);
    rstError.set("");
    try {
      const p = await GitCrest.preflightReset(repoId, targetOid, mode);
      rstPreview.set(p);
    } catch (err) {
      rstPreview.set(null);
      rstError.set(formatCoreError(err));
    } finally {
      rstLoading.set(false);
    }
  }

  async function loadPushPreview(repoId: string, remoteName = "", remoteBranch = "") {
    pushLoading.set(true);
    pushError.set("");
    try {
      const p = await GitCrest.preflightPush(repoId, remoteName, remoteBranch);
      pushPreview.set(p);
      pushRemoteName.set(p.remoteName);
      pushRemoteBranch.set(p.remoteBranch);
    } catch (err) {
      pushPreview.set(null);
      pushError.set(formatCoreError(err));
    } finally {
      pushLoading.set(false);
    }
  }

  async function loadRemotes(repoId: string) {
    remLoading.set(true);
    remError.set("");
    try {
      remList.set(await GitCrest.listRemotes(repoId));
    } catch (err) {
      remError.set(formatCoreError(err));
    } finally {
      remLoading.set(false);
    }
  }

  // Hydrate preflights whenever a Phase 4 dialog opens.
  effect(() => {
    const dlg = activeDialog();
    if (!dlg) return;

    queueMicrotask(() => {
      if (dlg.kind === "workflow") {
        wfLoading.set(true);
        wfPreview.set(null);
        wfError.set("");
        wfNoFastForward.set(false);
        wfMainline.set(1);
        void GitCrest.preflightWorkflow(dlg.repoId, dlg.action, dlg.targetOid)
          .then((p) => wfPreview.set(p))
          .catch((err) => wfError.set(formatCoreError(err)))
          .finally(() => wfLoading.set(false));
      } else if (dlg.kind === "interactiveRebase") {
        rbLoading.set(true);
        rbPreview.set(null);
        rbError.set("");
        rbItems.set([]);
        rbConfirmDrop.set(false);
        rbConfirmPublished.set(false);
        void GitCrest.preflightRebase(dlg.repoId, dlg.ontoOid)
          .then((p) => {
            rbPreview.set(p);
            const init = dlg.initialAction;
            rbItems.set(
              p.commits.map((c) => ({
                oid: c.oid,
                subject: c.subject,
                action: init && c.oid === init.targetOid ? init.action : "pick",
                message: c.subject,
              })),
            );
          })
          .catch((err) => rbError.set(formatCoreError(err)))
          .finally(() => rbLoading.set(false));
      } else if (dlg.kind === "reset") {
        const m = dlg.initialMode ?? "mixed";
        rstMode.set(m);
        rstConfirmHard.set(false);
        void loadResetPreview(dlg.repoId, dlg.targetOid, m);
      } else if (dlg.kind === "pull") {
        pullLoading.set(true);
        pullPreview.set(null);
        pullError.set("");
        pullStrategy.set("merge");
        void GitCrest.preflightPull(dlg.repoId)
          .then((p) => pullPreview.set(p))
          .catch((err) => pullError.set(formatCoreError(err)))
          .finally(() => pullLoading.set(false));
      } else if (dlg.kind === "push") {
        pushForceWithLease.set(Boolean(dlg.initialForceWithLease));
        pushTagsMode.set("none");
        void loadPushPreview(dlg.repoId);
      } else if (dlg.kind === "remotes") {
        newRemoteName.set("");
        newRemoteUrl.set("");
        editingRemote.set(null);
        void loadRemotes(dlg.repoId);
      } else if (dlg.kind === "clone") {
        cloneUrl.set(dlg.initialUrl ?? "");
        if (dlg.targetPath) {
          const cleaned = dlg.targetPath.replace(/[\\/]+$/, "");
          const lastSep = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
          if (lastSep > 0) {
            cloneParent.set(cleaned.slice(0, lastSep));
            cloneDir.set(cleaned.slice(lastSep + 1));
          } else {
            cloneDir.set(cleaned);
          }
        } else {
          cloneDir.set("");
        }
        cloneBusy.set(false);
      } else if (dlg.kind === "createStash") {
        stashMsg.set("");
        stashBusy.set(false);
        const applyInitialSelection = (files: StatusRowDto[]) => {
          stashFiles.set(files);
          const available = new Set(files.map((f) => f.path));
          if (dlg.paths && dlg.paths.length > 0) {
            const matched = dlg.paths.filter((p) => available.has(p));
            if (matched.length > 0) {
              stashSelected.set(matched);
              return;
            }
          }
          const tracked = files.filter((f) => !f.untracked).map((f) => f.path);
          stashSelected.set(tracked.length > 0 ? tracked : files.map((f) => f.path));
        };
        const cached = GitCrest.listStashableFiles(dlg.repoId);
        if (cached.length > 0) {
          stashLoading.set(false);
          applyInitialSelection(cached);
        } else {
          stashLoading.set(true);
          stashFiles.set([]);
          stashSelected.set([]);
          void GitCrest.refreshStatus(dlg.repoId, false)
            .then(() => applyInitialSelection(GitCrest.listStashableFiles(dlg.repoId)))
            .catch(() => applyInitialSelection(GitCrest.listStashableFiles(dlg.repoId)))
            .finally(() => stashLoading.set(false));
        }
      } else if (dlg.kind === "stashRestore") {
        srLoading.set(true);
        srPreview.set(null);
        srError.set("");
        srSelected.set([]);
        srFocusPath.set("");
        srBusy.set(false);
        void GitCrest.previewStash(dlg.repoId, dlg.oid)
          .then((p) => {
            srPreview.set(p);
            srSelected.set([...p.paths]);
          })
          .catch((err) => srError.set(formatCoreError(err)))
          .finally(() => srLoading.set(false));
      }
    });
  });

  function updateRebaseItem(index: number, patch: Partial<EditableRebaseItem>) {
    const next = [...rbItems()];
    next[index] = { ...next[index], ...patch };
    rbItems.set(next);
  }

  function moveRebaseItem(index: number, delta: -1 | 1) {
    const target = index + delta;
    const list = rbItems();
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    rbItems.set(next);
  }

  return (
    <>
      {/* 1. WorkflowDialog (Merge / Cherry-pick / Revert) */}
      <Dialog
        open={() => activeDialog()?.kind === "workflow"}
        title={() => {
          const d = activeDialog();
          if (d?.kind !== "workflow") return uiText("Git 工作流", "Git Workflow");
          if (d.action === "merge") return uiText("合并提交到当前 HEAD", "Merge Commit into HEAD");
          if (d.action === "cherryPick") return uiText("遴选提交 (Cherry-pick)", "Cherry-pick Commit");
          return uiText("还原提交 (Revert)", "Revert Commit");
        }}
        subtitle={() =>
          uiText(
            "执行 Git 操作前已基于当前 HEAD 完成预检审阅",
            "Reviewed preflight against current HEAD before starting Git operation",
          )
        }
        widthClass="w-[520px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText("开始执行", "Start Operation")}
              variant="primary"
              disabled={() => wfLoading() || !wfPreview()?.canStart}
              onPress={async () => {
                const d = activeDialog();
                const p = wfPreview();
                if (d?.kind !== "workflow" || !p || wfLoading()) return;
                wfLoading.set(true);
                const label = d.action === "merge" ? uiText("合并", "Merge")
                  : d.action === "cherryPick" ? uiText("遴选", "Cherry-pick") : uiText("还原", "Revert");
                const id = pushNotice("info", uiText(`正在${label}…`, `${label} in progress…`), p.targetSubject, 0);
                try {
                  const task = await GitCrest.startCommitWorkflowWithOptions(
                    d.repoId,
                    d.action,
                    p.targetOid,
                    p.headOid,
                    p.headIdentityKind,
                    p.headIdentityRef,
                    d.action === "merge" && wfNoFastForward(),
                    p.requiresMainline ? wfMainline() : 0,
                  );
                  upsertTask(task, { id, success: uiText(`${label}完成`, `${label} completed`), detail: p.targetSubject });
                  if (activeDialog() === d) closeDialog();
                } catch (err) {
                  updateNotice(id, "error", uiText(`${label}失败`, `${label} failed`), formatCoreError(err));
                } finally {
                  if (activeDialog() === d) wfLoading.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          if (wfLoading()) {
            return <Text class={`text-xs ${palette().textMuted}`}>Reading workflow preflight...</Text>;
          }
          if (wfError()) {
            return <Text class={`text-[12px] ${palette().dangerText}`}>{wfError()}</Text>;
          }
          const p = wfPreview();
          const d = activeDialog();
          if (!p || d?.kind !== "workflow") return null;
          return (
            <View class="flex-col gap-3">
              <View class={`p-2.5 rounded-md border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}>
                <View class="flex-row items-center justify-between">
                  <Text class={`text-xs font-mono ${palette().accentText}`}>
                    {p.targetOid.slice(0, 8)}
                  </Text>
                  <Badge
                    label={p.canStart ? "Ready" : "Blocked"}
                    tone={p.canStart ? "success" : "danger"}
                  />
                </View>
                <Text class={`text-xs font-medium ${palette().text}`}>{p.targetSubject}</Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  Current branch: {p.currentBranch || "detached HEAD"} ·{" "}
                  {p.mergeKind ? `${p.mergeKind} (${p.incomingCommitCount} commits)` : `${p.targetParents.length} parent(s)`}
                </Text>
              </View>

              {d.action === "merge" ? (
                <View class="flex-row items-center justify-between">
                  <Text class={`text-xs ${palette().textSecondary}`}>
                    Always create a merge commit (--no-ff)
                  </Text>
                  <Button
                    label={() => (wfNoFastForward() ? "Enabled" : "Disabled")}
                    size="xs"
                    active={() => wfNoFastForward()}
                    onPress={() => wfNoFastForward.set(!wfNoFastForward())}
                  />
                </View>
              ) : null}

              {p.requiresMainline && p.targetParents.length > 1 ? (
                <View class="flex-col gap-1.5">
                  <Text class={`text-xs font-semibold ${palette().text}`}>
                    Select Mainline Parent (Merge Commit)
                  </Text>
                  {p.targetParents.map((parent) => (
                    <View
                      onPress={() => wfMainline.set(parent.mainline)}
                      class={`p-2 rounded border cursor-pointer flex-row items-center justify-between ${
                          wfMainline() === parent.mainline
                            ? `${palette().accentBorder} ${palette().accentSoftBg}`
                            : `${palette().border} ${palette().surfaceSoft}`
                        }`
                      }
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-xs font-medium ${palette().text}`}>
                          Parent #{parent.mainline} · {parent.oid.slice(0, 7)}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {parent.subject}
                        </Text>
                      </View>
                      {wfMainline() === parent.mainline ? <Badge label="Selected" tone="accent" /> : null}
                    </View>
                  ))}
                </View>
              ) : null}

              {p.dirtyPaths.length + (p.omittedDirtyPathCount ?? 0) > 0 ? (
                <View class={`p-2.5 rounded-[5px] border ${palette().warningBorder} ${palette().warningBg}`}>
                  <Text class={`text-[12px] ${palette().warningText}`}>
                    Working tree has {p.dirtyPaths.length + (p.omittedDirtyPathCount ?? 0)} modified file(s):{" "}
                    {p.dirtyPaths.slice(0, 4).join(", ")}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 2. InteractiveRebaseDialog */}
      <Dialog
        open={() => activeDialog()?.kind === "interactiveRebase"}
        title="Interactive Rebase"
        subtitle="Reorder, reword, squash, fixup, or drop commits before replaying onto target"
        widthClass="w-[680px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label="Start Interactive Rebase"
              variant="primary"
              disabled={() => {
                const p = rbPreview();
                if (rbLoading() || !p || !p.canStart || rbItems().length === 0) return true;
                const hasDrop = rbItems().some((i) => i.action === "drop");
                if (hasDrop && !rbConfirmDrop()) return true;
                if (p.publishedCommitOids.length > 0 && !rbConfirmPublished()) return true;
                return false;
              }}
              onPress={async () => {
                const d = activeDialog();
                const p = rbPreview();
                if (d?.kind !== "interactiveRebase" || !p) return;
                try {
                  const todo = rbItems().map((item) => ({
                    oid: item.oid,
                    action: item.action,
                    message: item.action === "reword" ? item.message : undefined,
                  }));
                  const task = await GitCrest.startInteractiveRebase(
                    d.repoId,
                    p.headOid,
                    p.ontoOid,
                    p.previewRevision,
                    JSON.stringify(todo),
                    rbConfirmDrop(),
                    rbConfirmPublished(),
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", "Interactive rebase started", `${todo.length} commits`);
                  void refreshTasks();
                  if (task.status === "waitingForInput") {
                    GitCrest.openConflictWindow(d.repoId, task.taskId, "");
                  }
                } catch (err) {
                  pushNotice("error", "Interactive rebase failed", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        {() => {
          if (rbLoading()) {
            return <Text class={`text-xs ${palette().textMuted}`}>Loading commits for rebase...</Text>;
          }
          if (rbError()) {
            return <Text class={`text-[12px] ${palette().dangerText}`}>{rbError()}</Text>;
          }
          const p = rbPreview();
          if (!p) return null;
          const items = rbItems();
          const hasDrop = items.some((i) => i.action === "drop");
          return (
            <View class="flex-col gap-2.5">
              <View class="flex-row items-center justify-between">
                <Text class={`text-xs ${palette().textSecondary}`}>
                  Rebase <Text class="font-mono">{p.currentBranch || "HEAD"}</Text> onto{" "}
                  <Text class="font-mono">{p.ontoOid.slice(0, 8)}</Text> ({items.length} commits)
                </Text>
                <Badge label={p.canStart ? "Clean" : "Blocked"} tone={p.canStart ? "success" : "danger"} />
              </View>

              <Scroll smoothWheel class="max-h-64">
                <View class="flex-col gap-1.5">
                  {items.map((item, idx) => (
                    <View
                      class={`p-2 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1.5`
                      }
                    >
                      <View class="flex-row items-center justify-between gap-2 min-w-0">
                        <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                          <Text class={`text-[12px] font-mono shrink-0 ${palette().accentText}`}>
                            {item.oid.slice(0, 7)}
                          </Text>
                          <Text class={`text-[12px] flex-1 min-w-0 truncate ${palette().text}`}>{item.subject}</Text>
                        </View>
                        <View class="shrink-0 flex-row items-center gap-1">
                          <Button label="↑" size="xs" variant="ghost" disabled={idx === 0} onPress={() => moveRebaseItem(idx, -1)} />
                          <Button label="↓" size="xs" variant="ghost" disabled={idx === items.length - 1} onPress={() => moveRebaseItem(idx, 1)} />
                          {REBASE_ACTIONS.map((act) => (
                            <Button
                              label={act}
                              size="xs"
                              active={item.action === act}
                              variant={act === "drop" && item.action === act ? "danger" : "ghost"}
                              onPress={() => updateRebaseItem(idx, { action: act })}
                            />
                          ))}
                        </View>
                      </View>
                      {item.action === "reword" ? (
                        <Input
                          class={`h-[30px] px-2 ${palette().inputClass}`}
                          placeholder="New commit message..."
                          value={item.message}
                          onChange={({ value }: { value: string }) =>
                            updateRebaseItem(idx, { message: value })
                          }
                        />
                      ) : null}
                    </View>
                  ))}
                </View>
              </Scroll>

              {hasDrop ? (
                <View class={`flex-row items-center justify-between p-2.5 rounded-[5px] border ${palette().dangerBorder} ${palette().dangerBg}`}>
                  <Text class={`text-[12px] ${palette().dangerText}`}>
                    Confirm dropping selected commit(s) from history
                  </Text>
                  <Button
                    label={() => (rbConfirmDrop() ? "Confirmed ✓" : "Confirm Drop")}
                    size="xs"
                    variant={rbConfirmDrop() ? "primary" : "danger"}
                    onPress={() => rbConfirmDrop.set(!rbConfirmDrop())}
                  />
                </View>
              ) : null}

              {p.publishedCommitOids.length > 0 ? (
                <View class={`flex-row items-center justify-between p-2.5 rounded-[5px] border ${palette().warningBorder} ${palette().warningBg}`}>
                  <Text class={`text-[12px] ${palette().warningText}`}>
                    {p.publishedCommitOids.length} commit(s) already exist on remote (requires force-with-lease)
                  </Text>
                  <Button
                    label={() => (rbConfirmPublished() ? "Confirmed ✓" : "Allow Rewrite")}
                    size="xs"
                    variant={rbConfirmPublished() ? "primary" : "secondary"}
                    onPress={() => rbConfirmPublished.set(!rbConfirmPublished())}
                  />
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 3. ResetDialog (Soft / Mixed / Hard with live preflight) */}
      <Dialog
        open={() => activeDialog()?.kind === "reset"}
        title={() => uiText("重置当前分支 (Reset)", "Reset Current Branch")}
        subtitle={() =>
          uiText(
            "移动分支 HEAD 前先预览受影响的提交和工作区文件",
            "Preview affected commits and working-tree files before moving branch HEAD",
          )
        }
        widthClass="w-[540px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText(`确认重置 (${rstMode().toUpperCase()})`, `Reset (${rstMode().toUpperCase()})`)}
              variant={rstMode() === "hard" ? "danger" : "primary"}
              disabled={() =>
                rstLoading() ||
                !rstPreview()?.canStart ||
                (rstMode() === "hard" && !rstConfirmHard())
              }
              onPress={async () => {
                const d = activeDialog();
                const p = rstPreview();
                if (d?.kind !== "reset" || !p) return;
                try {
                  const task = await GitCrest.startReset(
                    d.repoId,
                    p.targetOid,
                    rstMode(),
                    p.expectedHeadOid,
                    p.previewRevision,
                    rstMode() === "hard" ? rstConfirmHard() : true,
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", `Reset (${rstMode()}) started`, p.targetOid.slice(0, 7));
                  void refreshTasks();
                } catch (err) {
                  pushNotice("error", "Reset failed", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "reset") return null;
          const p = rstPreview();
          return (
            <View class="flex-col gap-3">
              <View class="flex-row items-center gap-1.5">
                {(["soft", "mixed", "hard"] as const).map((m) => (
                  <Button
                    label={m === "soft" ? "Soft (keep staged)" : m === "mixed" ? "Mixed (keep worktree)" : "Hard (discard all)"}
                    size="xs"
                    active={() => rstMode() === m}
                    variant={m === "hard" && rstMode() === m ? "danger" : "secondary"}
                    onPress={() => {
                      rstMode.set(m);
                      rstConfirmHard.set(false);
                      void loadResetPreview(d.repoId, d.targetOid, m);
                    }}
                  />
                ))}
              </View>

              {rstLoading() ? (
                <Text class={`text-xs ${palette().textMuted}`}>Computing reset impact...</Text>
              ) : rstError() ? (
                <Text class={`text-[12px] ${palette().dangerText}`}>{rstError()}</Text>
              ) : p ? (
                <View class="flex-col gap-2">
                  <View class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}>
                    <Text class={`text-xs ${palette().text}`}>
                      Branch <Text class="font-mono">{p.currentBranch}</Text> →{" "}
                      <Text class="font-mono">{p.targetOid.slice(0, 8)}</Text>
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      Commits removed: {p.commitsRemoved} · Added: {p.commitsAdded} · Affected paths:{" "}
                      {p.affectedPaths.length + p.omittedPathCount}
                    </Text>
                  </View>

                  {p.affectedPaths.length > 0 ? (
                    <Scroll smoothWheel class="max-h-36">
                      <View class="flex-col gap-0.5">
                        {p.affectedPaths.slice(0, 30).map((path) => (
                          <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                            {path}
                          </Text>
                        ))}
                      </View>
                    </Scroll>
                  ) : null}

                  {rstMode() === "hard" ? (
                    <View class={`flex-row items-center justify-between p-2.5 rounded-[5px] border ${palette().dangerBorder} ${palette().dangerBg}`}>
                      <Text class={`text-[12px] ${palette().dangerText}`}>
                        Hard reset permanently discards tracked uncommitted changes.
                      </Text>
                      <Button
                        label={() => (rstConfirmHard() ? "Confirmed ✓" : "I Understand")}
                        size="xs"
                        variant={rstConfirmHard() ? "primary" : "danger"}
                        onPress={() => rstConfirmHard.set(!rstConfirmHard())}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 4. PullDialog (Merge vs Rebase + live preflight) */}
      <Dialog
        open={() => activeDialog()?.kind === "pull"}
        title={() => uiText("从上游拉取 (Pull)", "Pull from Upstream")}
        subtitle={() =>
          uiText(
            "检查上游分叉情况并选择合并 (Merge) 或变基 (Rebase) 策略",
            "Inspect upstream divergence and choose merge or rebase strategy",
          )
        }
        widthClass="w-[500px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() => uiText(`拉取 (${pullStrategy()})`, `Pull (${pullStrategy()})`)}
              variant="primary"
              disabled={() => {
                const p = pullPreview();
                if (pullLoading() || !p) return true;
                return p.hasConflicts || p.operationInProgress;
              }}
              onPress={async () => {
                const d = activeDialog();
                const p = pullPreview();
                if (d?.kind !== "pull" || !p) return;
                try {
                  const task = await GitCrest.pullWithStrategy(
                    d.repoId,
                    pullStrategy(),
                    p.localOid,
                    p.trackingOid,
                    true,
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", `Pull (${pullStrategy()}) started`);
                  void refreshTasks();
                  if (task.status === "waitingForInput") {
                    GitCrest.openConflictWindow(d.repoId, task.taskId, "");
                  }
                } catch (err) {
                  pushNotice("error", "Pull failed", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        {() => {
          if (pullLoading()) return <Text class={`text-xs ${palette().textMuted}`}>Checking upstream status...</Text>;
          if (pullError()) return <Text class={`text-[12px] ${palette().dangerText}`}>{pullError()}</Text>;
          const p = pullPreview();
          if (!p) return null;
          const dirtyCount = p.dirtyPaths.length + (p.omittedDirtyPathCount ?? 0);
          return (
            <View class="flex-col gap-3">
              <View class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}>
                <Text class={`text-xs font-medium ${palette().text}`}>
                  {p.remoteName}/{p.remoteBranch} → {p.localBranch}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  Ahead {p.ahead} · Behind {p.behind} · Worktree {p.isClean ? "Clean" : `${dirtyCount} dirty`}
                </Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Button
                  label="Merge Strategy"
                  size="sm"
                  active={() => pullStrategy() === "merge"}
                  onPress={() => pullStrategy.set("merge")}
                />
                <Button
                  label="Rebase Strategy"
                  size="sm"
                  active={() => pullStrategy() === "rebase"}
                  onPress={() => pullStrategy.set("rebase")}
                />
              </View>
              {p.hasConflicts || p.operationInProgress ? (
                <Text class={`text-[12px] ${palette().dangerText}`}>
                  {() =>
                    uiText(
                      "当前仓库存在未解决的冲突或进行中的 Git 操作，请先完成后再拉取。",
                      "Resolve existing conflicts or finish the running Git operation before pulling.",
                    )
                  }
                </Text>
              ) : !p.isClean ? (
                <Text class={`text-[12px] ${palette().textSecondary}`}>
                  {() =>
                    uiText(
                      `检测到 ${dirtyCount} 个未提交文件：拉取时将自动保护本地改动并在拉取完成后恢复（若产生冲突将保留备份并进入冲突解决）。`,
                      `${dirtyCount} uncommitted file(s) detected: local changes will be preserved automatically before pulling and restored afterward.`,
                    )
                  }
                </Text>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 5. PushDialog (Remote/Branch Target, Force-with-Lease, Tags + Preflight) */}
      <Dialog
        open={() => activeDialog()?.kind === "push"}
        title={() => uiText("推送分支到远端 (Push)", "Push Branch to Remote")}
        subtitle={() =>
          uiText(
            "审阅待推送提交、目标远端、安全强制推送与标签选项",
            "Review outgoing commits, remote target, force-with-lease, and tag options",
          )
        }
        widthClass="w-[540px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() =>
                pushForceWithLease()
                  ? uiText("安全强制推送 (with lease)", "Force Push (with lease)")
                  : uiText("推送", "Push")
              }
              variant={pushForceWithLease() ? "danger" : "primary"}
              disabled={() => {
                const p = pushPreview();
                if (pushLoading() || !p) return true;
                const editedRemote = pushRemoteName().trim();
                const editedBranch = pushRemoteBranch().trim();
                return (
                  (editedRemote !== "" && editedRemote !== p.remoteName) ||
                  (editedBranch !== "" && editedBranch !== p.remoteBranch)
                );
              }}
              onPress={async () => {
                const d = activeDialog();
                const p = pushPreview();
                if (d?.kind !== "push" || !p) return;
                try {
                  const task = await GitCrest.pushWithOptions(
                    d.repoId,
                    p.remoteName,
                    p.remoteBranch,
                    p.localOid,
                    p.expectedRemoteOid,
                    pushForceWithLease(),
                    pushTagsMode(),
                  );
                  upsertTask(task);
                  closeDialog();
                  pushNotice("success", "Push started", `${p.remoteName}/${p.remoteBranch}`);
                  void refreshTasks();
                } catch (err) {
                  pushNotice("error", "Push failed", formatCoreError(err));
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "push") return null;
          const p = pushPreview();
          return (
            <View class="flex-col gap-3">
              <View class="flex-row items-center gap-2">
                <Input
                  class={`w-32 h-[30px] px-2 ${palette().inputClass}`}
                  placeholder="Remote (origin)"
                  value={pushRemoteName()}
                  onChange={({ value }: { value: string }) => pushRemoteName.set(value)}
                />
                <Input
                  class={`flex-1 h-[30px] px-2 ${palette().inputClass}`}
                  placeholder="Remote branch"
                  value={pushRemoteBranch()}
                  onChange={({ value }: { value: string }) => pushRemoteBranch.set(value)}
                />
                <Button
                  label="Preview"
                  size="xs"
                  onPress={() => void loadPushPreview(d.repoId, pushRemoteName(), pushRemoteBranch())}
                />
              </View>

              {p &&
              ((pushRemoteName().trim() !== "" && pushRemoteName().trim() !== p.remoteName) ||
                (pushRemoteBranch().trim() !== "" && pushRemoteBranch().trim() !== p.remoteBranch)) ? (
                <Text class={`text-[12px] ${palette().warningText}`}>
                  Target changed — click Preview to refresh safety lease before pushing.
                </Text>
              ) : null}

              {pushLoading() ? (
                <Text class={`text-xs ${palette().textMuted}`}>Loading push preflight...</Text>
              ) : pushError() ? (
                <Text class={`text-[12px] ${palette().dangerText}`}>{pushError()}</Text>
              ) : p ? (
                <View class="flex-col gap-2">
                  <View class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}>
                    <Text class={`text-xs font-medium ${palette().text}`}>
                      {p.localBranch} → {p.remoteName}/{p.remoteBranch}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      Ahead {p.ahead} · Behind {p.behind} · {p.changedPathCount} changed file(s)
                      {p.setUpstream ? " · Sets upstream" : ""}
                    </Text>
                  </View>

                  {p.commitsToPush.length > 0 ? (
                    <Scroll smoothWheel class="max-h-32">
                      <View class="flex-col gap-1">
                        {p.commitsToPush.slice(0, 12).map((c) => (
                          <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                            {c.oid.slice(0, 7)} {c.subject}
                          </Text>
                        ))}
                      </View>
                    </Scroll>
                  ) : null}

                  <View class="flex-row items-center justify-between">
                    <Text class={`text-xs ${palette().textSecondary}`}>Push Tags</Text>
                    <View class="flex-row items-center gap-1">
                      {(["none", "followTags", "all"] as const).map((tm) => (
                        <Button
                          label={tm === "none" ? "None" : tm === "followTags" ? "Follow Tags" : "All Tags"}
                          size="xs"
                          active={() => pushTagsMode() === tm}
                          onPress={() => pushTagsMode.set(tm)}
                        />
                      ))}
                    </View>
                  </View>

                  <View class="flex-row items-center justify-between">
                    <Text class={`text-xs ${palette().textSecondary}`}>
                      Force with Lease (--force-with-lease)
                    </Text>
                    <Button
                      label={() => (pushForceWithLease() ? "Enabled" : "Disabled")}
                      size="xs"
                      variant={pushForceWithLease() ? "danger" : "ghost"}
                      onPress={() => pushForceWithLease.set(!pushForceWithLease())}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 6. RemoteManagerDialog */}
      <Dialog
        open={() => activeDialog()?.kind === "remotes"}
        title={() => uiText("管理远程仓库", "Manage Remotes")}
        subtitle={() =>
          uiText(
            "添加、修改地址、设为默认或移除当前仓库的 Git 远端",
            "Add, edit URL, set default, or remove Git remotes for this repository",
          )
        }
        widthClass="w-[580px]"
        onClose={closeDialog}
        footer={<Button label="Done" variant="primary" onPress={closeDialog} />}
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "remotes") return null;
          const list = remList();
          return (
            <View class="flex-col gap-3">
              {remError() ? <Text class={`text-[12px] ${palette().dangerText}`}>{remError()}</Text> : null}

              <Scroll smoothWheel class="max-h-56">
                <View class="flex-col gap-1.5">
                  {list?.remotes.map((r) => (
                    <View
                      class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1.5`
                      }
                    >
                      <View class="flex-row items-center justify-between gap-2 min-w-0">
                        <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                          <Text class={`text-[12px] font-semibold truncate ${palette().text}`}>{r.name}</Text>
                          {r.isDefault ? <Badge label={() => uiText("默认", "Default")} tone="accent" /> : null}
                        </View>
                        <View class="shrink-0 flex-row items-center gap-1">
                          {!r.isDefault ? (
                            <Button
                              label={() => uiText("设为默认", "Set Default")}
                              size="xs"
                              variant="ghost"
                              onPress={async () => {
                                try {
                                  const task = await GitCrest.setDefaultRemote(d.repoId, r.name);
                                  upsertTask(task);
                                  const done = await waitForTaskCompletion(task.taskId);
                                  if (done?.status === "succeeded") {
                                    pushNotice(
                                      "success",
                                      uiText(`已将默认远端设为 ${r.name}`, `Default remote set to ${r.name}`),
                                    );
                                    await loadRemotes(d.repoId);
                                  } else {
                                    pushNotice(
                                      "error",
                                      uiText("设置默认远端失败", "Failed to set default"),
                                      done?.message || undefined,
                                    );
                                  }
                                } catch (err) {
                                  pushNotice("error", uiText("设置默认远端失败", "Failed to set default"), formatCoreError(err));
                                }
                              }}
                            />
                          ) : null}
                          <Button
                            label={() => uiText("编辑地址", "Edit URL")}
                            size="xs"
                            variant="ghost"
                            onPress={() => {
                              editingRemote.set(r.name);
                              editRemoteUrl.set(r.fetchUrl);
                            }}
                          />
                          <Button
                            label={() => uiText("删除", "Delete")}
                            size="xs"
                            variant="danger"
                            onPress={() => {
                              const repoId = d.repoId;
                              const remoteName = r.name;
                              openDialog({
                                kind: "confirmAction",
                                title: uiText(`删除远端 ${remoteName}`, `Delete remote "${remoteName}"`),
                                subtitle: uiText(
                                  "仅移除本地 Git 远端配置与跟踪引用，不会删除远端服务器仓库。",
                                  "Removes the local remote configuration and tracking refs; does not delete the remote server repository.",
                                ),
                                detail: r.fetchUrl,
                                confirmLabel: uiText("确认删除", "Delete Remote"),
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    const task = await GitCrest.deleteRemote(repoId, remoteName);
                                    upsertTask(task);
                                    const done = await waitForTaskCompletion(task.taskId);
                                    if (done?.status === "succeeded") {
                                      pushNotice(
                                        "success",
                                        uiText(`已移除远端 ${remoteName}`, `Removed remote ${remoteName}`),
                                      );
                                      await loadRemotes(repoId);
                                    } else {
                                      pushNotice(
                                        "error",
                                        uiText("删除远端失败", "Failed to delete remote"),
                                        done?.message || undefined,
                                      );
                                    }
                                  } catch (err) {
                                    pushNotice(
                                      "error",
                                      "Failed to delete remote",
                                      formatCoreError(err),
                                    );
                                  }
                                },
                              });
                            }}
                          />
                        </View>
                      </View>
                      <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                        {r.fetchUrl}
                      </Text>
                      {editingRemote() === r.name ? (
                        <View class="flex-row items-center gap-1.5 pt-1">
                          <Input
                            class={`flex-1 h-[30px] px-2 ${palette().inputClass}`}
                            value={editRemoteUrl()}
                            onChange={({ value }: { value: string }) => editRemoteUrl.set(value)}
                          />
                          <Button
                            label="Save"
                            size="xs"
                            variant="primary"
                            onPress={async () => {
                              try {
                                const task = await GitCrest.setRemoteUrl(
                                  d.repoId,
                                  r.name,
                                  editRemoteUrl().trim(),
                                );
                                upsertTask(task);
                                const done = await waitForTaskCompletion(task.taskId);
                                if (done?.status === "succeeded") {
                                  editingRemote.set(null);
                                  pushNotice(
                                    "success",
                                    uiText(`已更新远端 ${r.name} 地址`, `Updated ${r.name} URL`),
                                  );
                                  await loadRemotes(d.repoId);
                                } else {
                                  pushNotice(
                                    "error",
                                    uiText("更新远端地址失败", "Update failed"),
                                    done?.message || undefined,
                                  );
                                }
                              } catch (err) {
                                pushNotice("error", "Update failed", formatCoreError(err));
                              }
                            }}
                          />
                        </View>
                      ) : null}
                    </View>
                  ))}
                </View>
              </Scroll>

              {/* Add Remote Form */}
              <View class={`pt-2 border-t ${palette().border} flex-col gap-1.5`}>
                <Text class={`text-[12px] font-semibold ${palette().text}`}>
                  {() => uiText("添加远程仓库", "Add New Remote")}
                </Text>
                <View class="flex-row items-center gap-1.5">
                  <Input
                    class={`w-28 h-[30px] px-2 ${palette().inputClass}`}
                    placeholder="upstream"
                    value={newRemoteName()}
                    onChange={({ value }: { value: string }) => newRemoteName.set(value)}
                  />
                  <Input
                    class={`flex-1 h-[30px] px-2 ${palette().inputClass}`}
                    placeholder="https://github.com/org/repo.git"
                    value={newRemoteUrl()}
                    onChange={({ value }: { value: string }) => newRemoteUrl.set(value)}
                  />
                  <Button
                    label={() => uiText("添加", "Add")}
                    size="xs"
                    variant="primary"
                    disabled={() => !newRemoteName().trim() || !newRemoteUrl().trim()}
                    onPress={async () => {
                      try {
                        const task = await GitCrest.addRemote(
                          d.repoId,
                          newRemoteName().trim(),
                          newRemoteUrl().trim(),
                        );
                        upsertTask(task);
                        const done = await waitForTaskCompletion(task.taskId);
                        if (done?.status === "succeeded") {
                          newRemoteName.set("");
                          newRemoteUrl.set("");
                          pushNotice("success", uiText("已添加远程仓库", "Remote added"));
                          await loadRemotes(d.repoId);
                        } else {
                          pushNotice(
                            "error",
                            uiText("添加远程仓库失败", "Add remote failed"),
                            done?.message || undefined,
                          );
                        }
                      } catch (err) {
                        pushNotice("error", uiText("添加远程仓库失败", "Add remote failed"), formatCoreError(err));
                      }
                    }}
                  />
                </View>
              </View>
            </View>
          );
        }}
      </Dialog>

      {/* 7. CloneDialog */}
      <Dialog
        open={() => activeDialog()?.kind === "clone"}
        title={() => uiText("克隆远程仓库", "Clone Remote Repository")}
        subtitle={() =>
          uiText(
            "通过 HTTPS 或 SSH 克隆到本地目录并自动添加到 GitCrest",
            "Clone via HTTPS or SSH directly into a local folder and add it to GitCrest",
          )
        }
        widthClass="w-[520px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label={() => uiText("取消", "Cancel")} variant="ghost" onPress={closeDialog} />
            <Button
              label={() =>
                cloneBusy()
                  ? uiText("正在克隆…", "Cloning...")
                  : uiText("克隆仓库", "Clone Repository")
              }
              variant="primary"
              disabled={() =>
                cloneBusy() || !cloneUrl().trim() || !cloneParent().trim() || !cloneDir().trim()
              }
              onPress={async () => {
                cloneBusy.set(true);
                try {
                  const task = await GitCrest.cloneRepository(
                    cloneUrl().trim(),
                    cloneParent().trim(),
                    cloneDir().trim(),
                  );
                  closeDialog();
                  pushNotice("success", uiText("克隆任务已入队", "Clone queued"), cloneDir().trim());
                  void refreshTasks();
                  openTaskCenterForTask(task.taskId);
                } catch (err) {
                  pushNotice("error", uiText("克隆失败", "Clone failed"), formatCoreError(err));
                } finally {
                  cloneBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-3">
          <View class="flex-col gap-1">
            <Text class={`text-[12px] ${palette().textSecondary}`}>
              {() => uiText("远程仓库地址 (URL)", "Remote URL")}
            </Text>
            <Input
              class={`h-[32px] px-2.5 ${palette().inputClass}`}
              placeholder="https://github.com/owner/repository.git"
              value={cloneUrl()}
              onChange={({ value }: { value: string }) => {
                cloneUrl.set(value);
                const derived = deriveDirFromUrl(value);
                if (derived) cloneDir.set(derived);
              }}
            />
          </View>
          <View class="flex-col gap-1">
            <Text class={`text-[12px] ${palette().textSecondary}`}>
              {() => uiText("目标父目录", "Parent Folder")}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <Input
                class={`flex-1 h-[32px] px-2.5 ${palette().inputClass}`}
                placeholder={uiText("选择克隆目标父目录…", "Choose destination parent folder...")}
                value={cloneParent()}
                onChange={({ value }: { value: string }) => cloneParent.set(value)}
              />
              <Button
                label={() => uiText("浏览…", "Browse...")}
                size="sm"
                onPress={async () => {
                  const chosen = await GitCrest.chooseFolder(
                    uiText("选择克隆目标父目录", "Select Parent Folder for Clone"),
                  );
                  if (chosen) cloneParent.set(chosen);
                }}
              />
            </View>
          </View>
          <View class="flex-col gap-1">
            <Text class={`text-[12px] ${palette().textSecondary}`}>
              {() => uiText("目录名称", "Directory Name")}
            </Text>
            <Input
              class={`h-[32px] px-2.5 ${palette().inputClass}`}
              placeholder="repository-name"
              value={cloneDir()}
              onChange={({ value }: { value: string }) => cloneDir.set(value)}
            />
          </View>
        </View>
      </Dialog>

      {/* 8. CreateStashDialog (supports selecting specific files to stash) */}
      <Dialog
        open={() => activeDialog()?.kind === "createStash"}
        title={() => uiText("创建 Git 储藏", "Create Git Stash")}
        subtitle={() =>
          uiText(
            "选择要临时保存的变更文件，未勾选的文件将留在当前工作区。",
            "Select files to tuck away into Git's stash stack; unchecked files stay in your working tree.",
          )
        }
        widthClass="w-[520px]"
        preventClose={() => stashBusy()}
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => uiText("取消", "Cancel")}
              variant="ghost"
              disabled={() => stashBusy()}
              onPress={closeDialog}
            />
            <Button
              label={() => {
                if (stashBusy()) return uiText("正在储藏…", "Stashing…");
                const count = stashSelected().length;
                return count > 0
                  ? uiText(`创建储藏 (${count})`, `Create Stash (${count})`)
                  : uiText("创建储藏", "Create Stash");
              }}
              variant="primary"
              disabled={() => stashBusy() || stashLoading() || stashSelected().length === 0}
              onPress={async () => {
                const d = activeDialog();
                if (d?.kind !== "createStash") return;
                const selectedSet = new Set(stashSelected());
                const chosenFiles = stashFiles().filter((f) => selectedSet.has(f.path));
                if (chosenFiles.length === 0) return;
                const includeUntracked = chosenFiles.some((f) => f.untracked);
                stashBusy.set(true);
                try {
                  const task = await GitCrest.createStash(
                    d.repoId,
                    stashMsg().trim(),
                    includeUntracked,
                    chosenFiles.map((f) => f.path),
                  );
                  upsertTask(task);
                  const done = await waitForTaskCompletion(task.taskId);
                  void refreshTasks();
                  if (done?.status === "succeeded") {
                    closeDialog();
                    pushNotice(
                      "success",
                      uiText("已创建储藏", "Stash created"),
                      uiText(
                        `已储藏 ${chosenFiles.length} 个文件`,
                        `Stashed ${chosenFiles.length} file(s)`,
                      ),
                    );
                    d.onCreated?.();
                  } else {
                    pushNotice(
                      "error",
                      uiText("创建储藏失败", "Create stash failed"),
                      done?.message || undefined,
                    );
                  }
                } catch (err) {
                  pushNotice(
                    "error",
                    uiText("创建储藏失败", "Create stash failed"),
                    formatCoreError(err),
                  );
                } finally {
                  stashBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "createStash") return null;
          const files = stashFiles();
          const selectedSet = new Set(stashSelected());
          const selectedCount = files.filter((f) => selectedSet.has(f.path)).length;
          const hasSelectedUntracked = files.some((f) => f.untracked && selectedSet.has(f.path));
          const togglePath = (path: string) => {
            const next = new Set(stashSelected());
            if (next.has(path)) next.delete(path);
            else next.add(path);
            stashSelected.set(Array.from(next));
          };
          return (
            <View class="flex-col gap-3">
              <View class="flex-col gap-1">
                <Text class={`text-xs ${palette().textSecondary}`}>
                  {() => uiText("储藏说明（可选）", "Message (optional)")}
                </Text>
                <Input
                  class={`h-[32px] px-2.5 ${palette().inputClass}`}
                  placeholder={uiText("WIP: 说明本次储藏内容…", "WIP: description...")}
                  value={stashMsg()}
                  onChange={({ value }: { value: string }) => stashMsg.set(value)}
                />
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class={`text-xs font-semibold ${palette().textSecondary}`}>
                  {() =>
                    uiText(
                      `选择文件（已选 ${selectedCount} / ${files.length}）`,
                      `Select files (${selectedCount} / ${files.length} selected)`,
                    )
                  }
                </Text>
                <View class="flex-row items-center gap-1">
                  <Button
                    label={() => uiText("全选", "Select All")}
                    size="xs"
                    variant="ghost"
                    disabled={() =>
                      stashBusy() || files.length === 0 || selectedCount === files.length
                    }
                    onPress={() => stashSelected.set(files.map((f) => f.path))}
                  />
                  <Button
                    label={() => uiText("清空", "Clear")}
                    size="xs"
                    variant="ghost"
                    disabled={() => stashBusy() || selectedCount === 0}
                    onPress={() => stashSelected.set([])}
                  />
                </View>
              </View>

              {stashLoading() ? (
                <Text class={`text-xs ${palette().textMuted}`}>
                  {() => uiText("正在加载可储藏文件…", "Loading stashable files…")}
                </Text>
              ) : files.length === 0 ? (
                <View
                  class={`p-3 rounded-[6px] border ${palette().border} ${palette().surfaceSoft}`}
                >
                  <Text class={`text-xs ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        "当前没有可加入储藏的本地变更文件。",
                        "There are no local changes available to stash.",
                      )
                    }
                  </Text>
                </View>
              ) : (
                <Scroll
                  smoothWheel
                  class={`max-h-[240px] rounded-[6px] border ${palette().border} ${palette().canvas} p-1.5`}
                >
                  <View class="flex-col gap-0.5">
                    {files.map((file) => {
                      const checked = selectedSet.has(file.path);
                      const code = file.untracked ? "?" : file.statusCode || "M";
                      return (
                        <View
                          onPress={() => {
                            if (!stashBusy()) togglePath(file.path);
                          }}
                          class={`flex-row items-center gap-2 px-2 py-1.5 rounded-[5px] cursor-pointer ${
                            checked ? palette().accentSoftBg : palette().hoverSoft
                          }`}
                        >
                          <View
                            class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center shrink-0 ${
                              checked
                                ? `${palette().accentBg} ${palette().accentBorder}`
                                : `${palette().borderStrong} ${palette().canvas}`
                            }`}
                          >
                            {checked ? <Icon name="check" size={10} tone="onAccent" /> : null}
                          </View>
                          <View
                            class={`w-[18px] h-[18px] rounded-[4px] items-center justify-center shrink-0 ${gitStatusChipClasses(code)}`}
                          >
                            <Text
                              class={`text-[12px] leading-none font-bold ${gitStatusTextColor(code)}`}
                            >
                              {code}
                            </Text>
                          </View>
                          <Text class={`text-[12px] font-mono truncate flex-1 ${palette().text}`}>
                            {file.path}
                          </Text>
                          {file.untracked ? (
                            <Badge label={uiText("未跟踪", "untracked")} tone="neutral" />
                          ) : file.staged && !file.unstaged ? (
                            <Badge label={uiText("已暂存", "staged")} tone="accent" />
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                </Scroll>
              )}

              {hasSelectedUntracked ? (
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() =>
                    uiText(
                      "已包含未跟踪文件，将自动启用 --include-untracked (-u) 保存它们。",
                      "Selected untracked files will automatically be saved with --include-untracked (-u).",
                    )
                  }
                </Text>
              ) : null}
            </View>
          );
        }}
      </Dialog>

      {/* 9. StashRestoreDialog (preview diff + restore selected partial files to working tree) */}
      <Dialog
        open={() => activeDialog()?.kind === "stashRestore"}
        title={() => {
          const d = activeDialog();
          if (d?.kind !== "stashRestore") return uiText("储藏预览与恢复", "Stash Preview & Restore");
          return uiText(
            `stash@{${d.index}} — 预览与部分恢复`,
            `stash@{${d.index}} — Preview & Selective Restore`,
          );
        }}
        subtitle={() => {
          const d = activeDialog();
          return d?.kind === "stashRestore" ? d.message : "";
        }}
        widthClass="w-[680px]"
        preventClose={() => srBusy()}
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => uiText("关闭", "Close")}
              variant="ghost"
              disabled={() => srBusy()}
              onPress={closeDialog}
            />
            <Button
              label={() => {
                if (srBusy()) return uiText("正在恢复…", "Restoring…");
                const p = srPreview();
                const sel = srSelected();
                const overlapSet = new Set(p?.overlappingDirtyPaths ?? []);
                const hasOverlap = sel.some((path) => overlapSet.has(path));
                if (sel.length === 0) {
                  return uiText("恢复选中文件", "Restore Selected");
                }
                return hasOverlap
                  ? uiText(
                      `合并恢复选中的 ${sel.length} 个文件`,
                      `Merge & Restore ${sel.length} File(s)`,
                    )
                  : uiText(
                      `恢复选中的 ${sel.length} 个文件到工作区`,
                      `Restore ${sel.length} File(s) to Working Tree`,
                    );
              }}
              variant="primary"
              disabled={() =>
                srBusy() || srLoading() || !srPreview()?.canApply || srSelected().length === 0
              }
              onPress={async () => {
                const d = activeDialog();
                const p = srPreview();
                if (d?.kind !== "stashRestore" || !p) return;
                const selSet = new Set(srSelected());
                const paths = p.paths.filter((path) => selSet.has(path));
                if (paths.length === 0) return;
                srBusy.set(true);
                try {
                  const task = await GitCrest.applyStash(d.repoId, d.oid, false, paths);
                  upsertTask(task);
                  const done = await waitForTaskCompletion(task.taskId);
                  void refreshTasks();
                  if (done?.status === "succeeded") {
                    closeDialog();
                    pushNotice(
                      "success",
                      uiText("已恢复选中文件", "Selective stash restore completed"),
                      uiText(
                        `已将 ${paths.length} 个文件恢复到工作区（原储藏记录已保留）`,
                        `Restored ${paths.length} file(s) to working tree (stash entry kept)`,
                      ),
                    );
                    d.onRestored?.();
                  } else if (done?.status === "waitingForInput") {
                    closeDialog();
                    pushNotice(
                      "warning",
                      uiText("恢复储藏产生冲突", "Stash restore has conflicts"),
                      done.message || undefined,
                    );
                    d.onRestored?.();
                  } else {
                    pushNotice(
                      "error",
                      uiText("恢复选中文件失败", "Selective stash restore failed"),
                      done?.message || undefined,
                    );
                  }
                } catch (err) {
                  pushNotice(
                    "error",
                    uiText("恢复选中文件失败", "Selective stash restore failed"),
                    formatCoreError(err),
                  );
                } finally {
                  srBusy.set(false);
                }
              }}
            />
          </View>
        }
      >
        {() => {
          const d = activeDialog();
          if (d?.kind !== "stashRestore") return null;
          if (srLoading()) {
            return (
              <Text class={`text-xs ${palette().textMuted}`}>
                {() => uiText("正在加载储藏内容与差异…", "Loading stash files and diff…")}
              </Text>
            );
          }
          if (srError()) {
            return <Text class={`text-[12px] ${palette().dangerText}`}>{srError()}</Text>;
          }
          const p = srPreview();
          if (!p) return null;

          const selectedSet = new Set(srSelected());
          const overlapSet = new Set(p.overlappingDirtyPaths);
          const selectedOverlaps = p.paths.filter(
            (path) => selectedSet.has(path) && overlapSet.has(path),
          );
          const patchMap = splitPatchByPath(p.patch, p.paths);
          const focused = srFocusPath();
          const displayedPatch = focused ? (patchMap.get(focused) ?? "") : p.patch;
          const allLines = displayedPatch ? displayedPatch.split(/\r?\n/) : [];
          const maxLines = 450;
          const visibleLines = allLines.slice(0, maxLines);
          const truncated = allLines.length > maxLines;

          const toggleRestorePath = (path: string) => {
            const next = new Set(srSelected());
            if (next.has(path)) next.delete(path);
            else next.add(path);
            srSelected.set(Array.from(next));
          };

          return (
            <View class="flex-col gap-3">
              {p.operationInProgress ? (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().warningBorder} ${palette().warningBg}`}
                >
                  <Text class={`text-[12px] ${palette().warningText}`}>
                    {() =>
                      uiText(
                        "当前仓库存在进行中的操作或未解决冲突，暂时无法恢复此储藏。",
                        "An operation or conflict is currently in progress; this stash cannot be restored yet.",
                      )
                    }
                  </Text>
                </View>
              ) : selectedOverlaps.length > 0 ? (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().warningBorder} ${palette().warningBg}`}
                >
                  <Text class={`text-[12px] ${palette().warningText}`}>
                    {() =>
                      uiText(
                        `已选中的 ${selectedOverlaps.length} 个文件在当前工作区已有本地改动，恢复时将执行三方合并（冲突时保留储藏）：${selectedOverlaps.slice(0, 6).join(", ")}`,
                        `${selectedOverlaps.length} selected file(s) already have local edits and will be 3-way merged (stash entry kept on conflict): ${selectedOverlaps.slice(0, 6).join(", ")}`,
                      )
                    }
                  </Text>
                </View>
              ) : null}

              <View class="flex-col gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                    {() =>
                      uiText(
                        `选择要恢复的文件（已选 ${selectedSet.size} / ${p.paths.length}，点击文件名可查看单文件差异）`,
                        `Select files to restore (${selectedSet.size} / ${p.paths.length} selected; click a file name to filter diff)`,
                      )
                    }
                  </Text>
                  <View class="flex-row items-center gap-1">
                    {focused ? (
                      <Button
                        label={() => uiText("查看全部差异", "All Diff")}
                        size="xs"
                        variant="ghost"
                        onPress={() => srFocusPath.set("")}
                      />
                    ) : null}
                    <Button
                      label={() => uiText("全选", "Select All")}
                      size="xs"
                      variant="ghost"
                      disabled={() => srBusy() || selectedSet.size === p.paths.length}
                      onPress={() => srSelected.set([...p.paths])}
                    />
                    <Button
                      label={() => uiText("清空", "Clear")}
                      size="xs"
                      variant="ghost"
                      disabled={() => srBusy() || selectedSet.size === 0}
                      onPress={() => srSelected.set([])}
                    />
                  </View>
                </View>

                <Scroll
                  smoothWheel
                  class={`max-h-[190px] rounded-[6px] border ${palette().border} ${palette().canvas} p-1.5`}
                >
                  <View class="flex-col gap-0.5">
                    {p.paths.map((path) => {
                      const checked = selectedSet.has(path);
                      const isDirty = overlapSet.has(path);
                      const isFocused = focused === path;
                      return (
                        <View
                          class={`flex-row items-center gap-2 px-2 py-1 rounded-[5px] ${
                            isFocused ? palette().accentSoftBg : palette().hoverSoft
                          }`}
                        >
                          <View
                            onPress={() => {
                              if (!srBusy()) toggleRestorePath(path);
                            }}
                            class="w-[20px] h-[20px] items-center justify-center cursor-pointer shrink-0"
                          >
                            <View
                              class={`w-[14px] h-[14px] rounded-[3px] border items-center justify-center ${
                                checked
                                  ? `${palette().accentBg} ${palette().accentBorder}`
                                  : `${palette().borderStrong} ${palette().canvas}`
                              }`}
                            >
                              {checked ? <Icon name="check" size={10} tone="onAccent" /> : null}
                            </View>
                          </View>
                          <View
                            onPress={() => srFocusPath.set(isFocused ? "" : path)}
                            class="flex-1 min-w-0 flex-row items-center gap-1.5 cursor-pointer py-0.5"
                          >
                            <Text
                              class={`text-[12px] font-mono truncate flex-1 ${
                                isFocused ? `font-semibold ${palette().accentStrongText}` : palette().text
                              }`}
                            >
                              {path}
                            </Text>
                            {isDirty ? (
                              <Badge label={uiText("有本地改动", "dirty")} tone="warning" />
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </Scroll>

                {p.omittedPathCount > 0 ? (
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        `另有 ${p.omittedPathCount} 个文件未在此列出；若需恢复全部文件，请直接使用储藏卡片上的「应用」或「弹出」。`,
                        `${p.omittedPathCount} additional file(s) omitted; use Apply or Pop on the stash card to restore everything.`,
                      )
                    }
                  </Text>
                ) : null}
              </View>

              <View class="flex-col gap-1">
                <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                  {() =>
                    focused
                      ? uiText(`差异预览：${focused}`, `Diff preview: ${focused}`)
                      : uiText("完整差异预览", "Full diff preview")
                  }
                </Text>
                <View
                  class={`rounded-[6px] border ${palette().border} ${palette().canvas} p-2.5 flex-col gap-0.5`}
                >
                  {visibleLines.length === 0 ? (
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() =>
                        uiText(
                          "该条目没有可展示的文本差异内容。",
                          "No textual diff content available.",
                        )
                      }
                    </Text>
                  ) : (
                    visibleLines.map((line) => {
                      const colorClass =
                        line.startsWith("+++") ||
                        line.startsWith("---") ||
                        line.startsWith("diff --git")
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

              <Text class={`text-[12px] ${palette().textMuted}`}>
                {() =>
                  uiText(
                    "部分文件恢复只会将所选文件应用到工作区，原储藏记录仍会保留在列表中。",
                    "Selective restore applies only the checked files to your working tree and keeps the stash entry intact.",
                  )
                }
              </Text>
            </View>
          );
        }}
      </Dialog>
    </>
  );
}
