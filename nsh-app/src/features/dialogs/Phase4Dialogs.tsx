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
  type WorkflowPreflightDto,
} from "../../api/native";
import { Badge, Button, Dialog } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeDialog,
  closeDialog,
  openDialog,
  openTaskCenterForTask,
  pushNotice,
  refreshTasks,
} from "../../stores";
import { palette } from "../../theme/tokens";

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
  const stashUntracked = signal(true);
  const stashBusy = signal(false);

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
        stashUntracked.set(true);
        stashBusy.set(false);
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
                if (d?.kind !== "workflow" || !p) return;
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
                  closeDialog();
                  pushNotice("success", `Started ${d.action}`, p.targetSubject);
                  void refreshTasks();
                  if (task.status === "waitingForInput") {
                    GitCrest.openConflictWindow(d.repoId, task.taskId, "");
                  }
                } catch (err) {
                  pushNotice("error", `Failed to start ${d.action}`, formatCoreError(err));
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

              {p.dirtyPaths.length > 0 ? (
                <View class={`p-2.5 rounded-[5px] border ${palette().warningBorder} ${palette().warningBg}`}>
                  <Text class={`text-[12px] ${palette().warningText}`}>
                    Working tree has {p.dirtyPaths.length} modified file(s):{" "}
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

              <Scroll class="max-h-64">
                <View class="flex-col gap-1.5">
                  {items.map((item, idx) => (
                    <View
                      class={`p-2 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1.5`
                      }
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                          <Text class={`text-[12px] font-mono ${palette().accentText}`}>
                            {item.oid.slice(0, 7)}
                          </Text>
                          <Text class={`text-xs ${palette().text}`}>{item.subject}</Text>
                        </View>
                        <View class="flex-row items-center gap-1">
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
                          class={`px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                          }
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
                  await GitCrest.startReset(
                    d.repoId,
                    p.targetOid,
                    rstMode(),
                    p.expectedHeadOid,
                    p.previewRevision,
                    rstMode() === "hard" ? rstConfirmHard() : true,
                  );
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
                    <Scroll class="max-h-36">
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
                return pullStrategy() === "merge" ? !p.canPullMerge : !p.canPullRebase;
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
                  );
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
          return (
            <View class="flex-col gap-3">
              <View class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}>
                <Text class={`text-xs font-medium ${palette().text}`}>
                  {p.remoteName}/{p.remoteBranch} → {p.localBranch}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  Ahead {p.ahead} · Behind {p.behind} · Worktree {p.isClean ? "Clean" : `${p.dirtyPaths.length} dirty`}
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
              {!p.isClean ? (
                <Text class={`text-[12px] ${palette().warningText}`}>
                  Local changes detected ({p.dirtyPaths.length} file(s)). Rebase requires a clean worktree.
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
                  await GitCrest.pushWithOptions(
                    d.repoId,
                    p.remoteName,
                    p.remoteBranch,
                    p.localOid,
                    p.expectedRemoteOid,
                    pushForceWithLease(),
                    pushTagsMode(),
                  );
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
                  class={`w-32 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="Remote (origin)"
                  value={pushRemoteName()}
                  onChange={({ value }: { value: string }) => pushRemoteName.set(value)}
                />
                <Input
                  class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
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
                    <Scroll class="max-h-32">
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

              <Scroll class="max-h-56">
                <View class="flex-col gap-1.5">
                  {list?.remotes.map((r) => (
                    <View
                      class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1.5`
                      }
                    >
                      <View class="flex-row items-center justify-between">
                        <View class="flex-row items-center gap-1.5">
                          <Text class={`text-xs font-semibold ${palette().text}`}>{r.name}</Text>
                          {r.isDefault ? <Badge label="Default" tone="accent" /> : null}
                        </View>
                        <View class="flex-row items-center gap-1">
                          {!r.isDefault ? (
                            <Button
                              label="Set Default"
                              size="xs"
                              variant="ghost"
                              onPress={async () => {
                                try {
                                  await GitCrest.setDefaultRemote(d.repoId, r.name);
                                  pushNotice("success", `Default remote set to ${r.name}`);
                                  await loadRemotes(d.repoId);
                                } catch (err) {
                                  pushNotice("error", "Failed to set default", formatCoreError(err));
                                }
                              }}
                            />
                          ) : null}
                          <Button
                            label="Edit URL"
                            size="xs"
                            variant="ghost"
                            onPress={() => {
                              editingRemote.set(r.name);
                              editRemoteUrl.set(r.fetchUrl);
                            }}
                          />
                          <Button
                            label="Delete"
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
                                    await GitCrest.deleteRemote(repoId, remoteName);
                                    pushNotice("success", `Removed remote ${remoteName}`);
                                    await loadRemotes(repoId);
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
                            class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                            }
                            value={editRemoteUrl()}
                            onChange={({ value }: { value: string }) => editRemoteUrl.set(value)}
                          />
                          <Button
                            label="Save"
                            size="xs"
                            variant="primary"
                            onPress={async () => {
                              try {
                                await GitCrest.setRemoteUrl(d.repoId, r.name, editRemoteUrl().trim());
                                editingRemote.set(null);
                                pushNotice("success", `Updated ${r.name} URL`);
                                await loadRemotes(d.repoId);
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
                <Text class={`text-xs font-semibold ${palette().text}`}>Add New Remote</Text>
                <View class="flex-row items-center gap-1.5">
                  <Input
                    class={`w-28 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                    }
                    placeholder="upstream"
                    value={newRemoteName()}
                    onChange={({ value }: { value: string }) => newRemoteName.set(value)}
                  />
                  <Input
                    class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                    }
                    placeholder="https://github.com/org/repo.git"
                    value={newRemoteUrl()}
                    onChange={({ value }: { value: string }) => newRemoteUrl.set(value)}
                  />
                  <Button
                    label="Add"
                    size="xs"
                    variant="primary"
                    disabled={() => !newRemoteName().trim() || !newRemoteUrl().trim()}
                    onPress={async () => {
                      try {
                        await GitCrest.addRemote(d.repoId, newRemoteName().trim(), newRemoteUrl().trim());
                        newRemoteName.set("");
                        newRemoteUrl.set("");
                        pushNotice("success", "Remote added");
                        await loadRemotes(d.repoId);
                      } catch (err) {
                        pushNotice("error", "Add remote failed", formatCoreError(err));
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
        title="Clone Remote Repository"
        subtitle="Clone via HTTPS or SSH directly into a local folder and add it to GitCrest"
        widthClass="w-[520px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label={() => (cloneBusy() ? "Cloning..." : "Clone Repository")}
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
                  pushNotice("success", "Clone queued", cloneDir().trim());
                  void refreshTasks();
                  openTaskCenterForTask(task.taskId);
                } catch (err) {
                  pushNotice("error", "Clone failed", formatCoreError(err));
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
            <Text class={`text-xs ${palette().textSecondary}`}>Remote URL</Text>
            <Input
              class={`px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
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
            <Text class={`text-xs ${palette().textSecondary}`}>Parent Folder</Text>
            <View class="flex-row items-center gap-1.5">
              <Input
                class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                }
                placeholder="Choose destination parent folder..."
                value={cloneParent()}
                onChange={({ value }: { value: string }) => cloneParent.set(value)}
              />
              <Button
                label="Browse..."
                size="sm"
                onPress={async () => {
                  const chosen = await GitCrest.chooseFolder("Select Parent Folder for Clone");
                  if (chosen) cloneParent.set(chosen);
                }}
              />
            </View>
          </View>
          <View class="flex-col gap-1">
            <Text class={`text-xs ${palette().textSecondary}`}>Directory Name</Text>
            <Input
              class={`px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
              }
              placeholder="repository-name"
              value={cloneDir()}
              onChange={({ value }: { value: string }) => cloneDir.set(value)}
            />
          </View>
        </View>
      </Dialog>

      {/* 8. CreateStashDialog */}
      <Dialog
        open={() => activeDialog()?.kind === "createStash"}
        title="Create Git Stash"
        subtitle="Temporarily tuck away local modifications into Git's stash stack"
        widthClass="w-[460px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Cancel" variant="ghost" onPress={closeDialog} />
            <Button
              label={() => (stashBusy() ? "Stashing..." : "Create Stash")}
              variant="primary"
              disabled={() => stashBusy()}
              onPress={async () => {
                const d = activeDialog();
                if (d?.kind !== "createStash") return;
                stashBusy.set(true);
                try {
                  await GitCrest.createStash(
                    d.repoId,
                    stashMsg().trim(),
                    stashUntracked(),
                    d.paths ?? [],
                  );
                  closeDialog();
                  pushNotice("success", "Stash created");
                  void refreshTasks();
                } catch (err) {
                  pushNotice("error", "Create stash failed", formatCoreError(err));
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
          return (
            <View class="flex-col gap-3">
              <View class="flex-col gap-1">
                <Text class={`text-xs ${palette().textSecondary}`}>Message (optional)</Text>
                <Input
                  class={`px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                  }
                  placeholder="WIP: description..."
                  value={stashMsg()}
                  onChange={({ value }: { value: string }) => stashMsg.set(value)}
                />
              </View>
              <View class="flex-row items-center justify-between">
                <Text class={`text-xs ${palette().textSecondary}`}>
                  Include untracked files (-u)
                </Text>
                <Button
                  label={() => (stashUntracked() ? "Included" : "Tracked Only")}
                  size="xs"
                  active={() => stashUntracked()}
                  onPress={() => stashUntracked.set(!stashUntracked())}
                />
              </View>
              {d.paths && d.paths.length > 0 ? (
                <Badge label={`Selective stash (${d.paths.length} paths)`} tone="accent" />
              ) : null}
            </View>
          );
        }}
      </Dialog>
    </>
  );
}
