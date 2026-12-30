// Standalone GPUI ConflictWindow bound to `WindowCapability::ConflictSession { repo_id, task_id }`.
// Integrates <NativeConflictView />, ConflictSuggestionPanel (AI + Rust SmartMerge fallback),
// unsaved-switch confirmation guard, binary conflict side picker, Mark Resolved + Continue/Skip/Abort,
// and Return to Task Center.

import { computed, effect, host, keymap, Scroll, reduceMotion, signal, Text, View } from "nsh";
import {
  GitCrest,
  NativeConflictView,
  type ConflictSessionMetaDto,
  type ConflictSuggestionDto,
  type TaskDto,
  type WorkflowRecoveryDto,
} from "../../api/native";
import {
  Badge,
  BrandMark,
  Button,
  Dialog,
  IconButton,
  ToastHost,
  WindowCaptionControls,
} from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import { aiConfigured, cycleThemeMode, isMacPlatform, pushNotice, refreshAiConfigured, themeMode } from "../../stores";
import { palette } from "../../theme/tokens";
import { ConflictSuggestionPanel } from "./ConflictSuggestionPanel";

export interface ConflictWindowParams {
  repoId: string;
  taskId: string;
  path: string;
}

export function ConflictWindowApp(props: { initial: ConflictWindowParams }) {
  const repoId = props.initial.repoId;
  const taskId = props.initial.taskId;

  const recovery = signal<WorkflowRecoveryDto | null>(null);
  const selectedPath = signal(props.initial.path || "");
  const meta = signal<ConflictSessionMetaDto | null>(null);
  const revision = signal(1);
  const remainingBlocks = signal(0);
  const activeBlockIndex = signal(0);
  const dirty = signal(false);
  const eolSummary = signal("LF");
  const busy = signal(false);
  const errorBanner = signal("");

  // Unsaved-changes guard when switching conflicted files & abort confirmation.
  const pendingSwitchPath = signal<string | null>(null);
  const confirmAbortOpen = signal(false);
  const fileRailVisible = signal(true);

  effect(() => {
    try {
      GitCrest.setOverlayActiveFor("conflict", pendingSwitchPath() !== null || confirmAbortOpen());
    } catch {
      // Ignore if native bridge is not ready
    }
  });

  // AI / SmartMerge suggestion side panel.
  const suggestionOpen = signal(false);
  const suggestionLoading = signal(false);
  const suggestionData = signal<ConflictSuggestionDto | null>(null);
  const suggestionError = signal("");

  const conflictedPaths = computed(() => recovery()?.conflictedPaths ?? []);

  function isConflictAlreadyResolvedError(err: unknown): boolean {
    const text = formatCoreError(err).toLowerCase();
    return (
      text.includes("no longer has a merge") ||
      text.includes("no active conflict workflow") ||
      text.includes("no longer matches the waiting task") ||
      text.includes("no longer available") ||
      text.includes("already been resolved") ||
      text.includes("workflownoactiveoperation")
    );
  }

  function closeSelfWindow() {
    try {
      GitCrest.closeConflictWindow(repoId, taskId);
    } catch {
      // Non-fatal if host command channel is unavailable
    }
  }

  async function refreshRecovery(autoSelectPath?: string) {
    try {
      const preflight = await GitCrest.readWorkflowRecoveryPreflight(repoId, taskId, true);
      recovery.set(preflight);
      errorBanner.set("");
      const desired = autoSelectPath ?? selectedPath();
      if (desired && preflight.conflictedPaths.includes(desired)) {
        await loadConflictFile(desired);
      } else if (preflight.conflictedPaths.length > 0) {
        await loadConflictFile(preflight.conflictedPaths[0]);
      } else {
        meta.set(null);
        selectedPath.set("");
        dirty.set(false);
        remainingBlocks.set(0);
      }
    } catch (err) {
      if (isConflictAlreadyResolvedError(err)) {
        recovery.set(null);
        meta.set(null);
        selectedPath.set("");
        dirty.set(false);
        remainingBlocks.set(0);
        errorBanner.set("");
        closeSelfWindow();
        return;
      }
      errorBanner.set(formatCoreError(err));
    }
  }

  let loadFileSeq = 0;
  let suggestionSeq = 0;

  async function loadConflictFile(path: string) {
    if (!path) return;
    const reqId = ++loadFileSeq;
    suggestionSeq++;
    suggestionLoading.set(false);
    busy.set(true);
    try {
      const loaded = await GitCrest.openConflictSessionScoped(repoId, taskId, path, true);
      if (reqId !== loadFileSeq) return;
      selectedPath.set(path);
      meta.set(loaded);
      remainingBlocks.set(loaded.remainingBlocks);
      activeBlockIndex.set(0);
      dirty.set(loaded.dirty);
      eolSummary.set(loaded.eolSummary);
      revision.set(revision() + 1);
      suggestionData.set(null);
      suggestionError.set("");
      errorBanner.set("");
    } catch (err) {
      if (reqId !== loadFileSeq) return;
      errorBanner.set(formatCoreError(err));
    } finally {
      if (reqId === loadFileSeq) {
        busy.set(false);
      }
    }
  }

  function requestSelectFile(path: string) {
    if (path === selectedPath()) return;
    if (dirty()) {
      pendingSwitchPath.set(path);
      return;
    }
    void loadConflictFile(path);
  }

  function runBufferAction(action: "ours" | "theirs" | "both" | "smartMerge" | "undo" | "redo") {
    const current = meta();
    if (!current) return;
    try {
      const next = GitCrest.conflictSessionAction(current.sessionId, action, activeBlockIndex());
      remainingBlocks.set(next.remainingBlocks);
      if (next.remainingBlocks === 0 || activeBlockIndex() >= next.remainingBlocks) {
        activeBlockIndex.set(Math.max(0, next.remainingBlocks - 1));
      }
      dirty.set(next.dirty);
      eolSummary.set(next.eolSummary);
      revision.set(revision() + 1);
    } catch (err) {
      pushNotice("error", uiText("冲突操作失败", "Conflict action failed"), formatCoreError(err));
    }
  }

  async function awaitConflictAction(
    submitted: TaskDto,
    allowWaitingForInput = false,
  ): Promise<TaskDto> {
    const settled = await GitCrest.waitConflictTask(repoId, taskId, submitted.taskId, 30_000);
    if (
      settled.status === "succeeded" ||
      (allowWaitingForInput && settled.status === "waitingForInput")
    ) {
      return settled;
    }
    if (settled.status === "queued" || settled.status === "running") {
      throw new Error(
        uiText("冲突操作超时，请刷新状态后重试。", "Conflict action timed out. Refresh state and retry."),
      );
    }
    throw new Error(
      settled.message ||
        uiText("冲突操作未能成功完成。", "Conflict action did not succeed."),
    );
  }

  async function saveCurrentFile(): Promise<boolean> {
    const current = meta();
    if (!current) return false;
    busy.set(true);
    try {
      const task = await GitCrest.saveConflictSession(
        repoId,
        taskId,
        current.path,
        current.sessionId,
        current.operation,
        current.headOid,
        current.resultRevision,
        true,
      );
      await awaitConflictAction(task);
      dirty.set(false);
      pushNotice("success", "Saved conflict result", current.path);
      // Re-open to refresh resultRevision after disk write completes.
      await loadConflictFile(current.path);
      return true;
    } catch (err) {
      pushNotice("error", "Save failed", formatCoreError(err));
      return false;
    } finally {
      busy.set(false);
    }
  }

  async function markCurrentResolved() {
    const current = meta();
    if (!current) return;
    if (dirty()) {
      const ok = await saveCurrentFile();
      if (!ok) return;
    }
    const latest = meta();
    if (!latest) return;
    if (remainingBlocks() > 0) {
      pushNotice(
        "warning",
        "Conflict markers still present",
        `Resolve the remaining ${remainingBlocks()} block(s) before marking resolved.`,
      );
      return;
    }
    busy.set(true);
    try {
      const task = await GitCrest.markConflictResolved(
        repoId,
        taskId,
        latest.path,
        latest.operation,
        latest.headOid,
        latest.resultRevision,
        true,
      );
      await awaitConflictAction(task);
      dirty.set(false);
      pushNotice("success", "Marked resolved", latest.path);
      await refreshRecovery();
    } catch (err) {
      pushNotice("error", "Mark resolved failed", formatCoreError(err));
    } finally {
      busy.set(false);
    }
  }

  async function chooseBinarySide(side: "ours" | "theirs") {
    const current = meta();
    if (!current) return;
    busy.set(true);
    try {
      const task = await GitCrest.chooseConflictSide(
        repoId,
        taskId,
        current.path,
        current.operation,
        current.headOid,
        current.resultRevision,
        side,
        true,
      );
      await awaitConflictAction(task);
      pushNotice("success", `Resolved binary conflict (${side})`, current.path);
      await refreshRecovery();
    } catch (err) {
      pushNotice("error", "Failed to choose conflict side", formatCoreError(err));
    } finally {
      busy.set(false);
    }
  }

  async function requestSuggestion() {
    const current = meta();
    if (!current || !current.isText) return;
    const reqId = ++suggestionSeq;
    const targetSessionId = current.sessionId;
    suggestionOpen.set(true);
    suggestionLoading.set(true);
    suggestionError.set("");
    try {
      const result = await GitCrest.requestConflictSuggestion(
        repoId,
        taskId,
        current.path,
        current.sessionId,
        current.operation,
        current.headOid,
        current.resultRevision,
        true,
      );
      if (reqId !== suggestionSeq || meta()?.sessionId !== targetSessionId) return;
      suggestionData.set(result);
    } catch (err) {
      if (reqId !== suggestionSeq || meta()?.sessionId !== targetSessionId) return;
      suggestionError.set(formatCoreError(err));
    } finally {
      if (reqId === suggestionSeq) {
        suggestionLoading.set(false);
      }
    }
  }

  function applySuggestionText(text: string) {
    const current = meta();
    if (!current) return;
    try {
      const next = GitCrest.applyConflictSessionText(current.sessionId, text);
      remainingBlocks.set(next.remainingBlocks);
      dirty.set(next.dirty);
      eolSummary.set(next.eolSummary);
      revision.set(revision() + 1);
      pushNotice("success", "Applied suggestion into merged editor");
    } catch (err) {
      pushNotice("error", "Failed to apply suggestion", formatCoreError(err));
    }
  }

  async function runWorkflowRecovery(action: "continue" | "skip" | "abort") {
    const rec = recovery();
    if (!rec) return;
    busy.set(true);
    try {
      const task = await GitCrest.recoverWorkflow(
        repoId,
        taskId,
        action,
        rec.operation,
        rec.headOid,
        rec.conflictedPaths,
        true,
      );
      const settled = await awaitConflictAction(task, true);
      if (settled.status === "waitingForInput") {
        pushNotice(
          "warning",
          uiText("仍有后续冲突待处理", "More conflicts require resolution"),
          settled.message || rec.operation,
        );
        await refreshRecovery();
      } else {
        pushNotice("success", `Workflow ${action} completed`, rec.operation);
        try {
          const next = await GitCrest.readWorkflowRecoveryPreflight(repoId, taskId, true);
          recovery.set(next);
          if (next.conflictedPaths.length > 0) {
            await loadConflictFile(next.conflictedPaths[0]);
          } else if (!next.canContinue) {
            closeSelfWindow();
          } else {
            meta.set(null);
            selectedPath.set("");
            dirty.set(false);
            remainingBlocks.set(0);
          }
        } catch {
          // Waiting conflict task has completed cleanly; close the conflict window automatically.
          recovery.set(null);
          meta.set(null);
          selectedPath.set("");
          dirty.set(false);
          remainingBlocks.set(0);
          errorBanner.set("");
          closeSelfWindow();
        }
      }
    } catch (err) {
      pushNotice("error", `Workflow ${action} failed`, formatCoreError(err));
    } finally {
      busy.set(false);
    }
  }

  function returnToMainTaskCenter() {
    try {
      GitCrest.returnToTaskCenter(repoId, taskId);
    } catch (err) {
      pushNotice("error", "Could not focus main window", formatCoreError(err));
    }
  }

  // Listen for live file selection pushes when main window re-opens this ConflictWindow.
  host.on("conflictFile", (payload: unknown) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    const incomingPath = String(p.path ?? "");
    if (incomingPath) {
      requestSelectFile(incomingPath);
    } else {
      void refreshRecovery();
    }
  });

  // Keyboard shortcuts inside ConflictWindow (normalized lowercase with `when: "always"`).
  keymap.bind("mod+s", () => void saveCurrentFile(), { when: "always" });
  keymap.bind("mod+shift+enter", () => void markCurrentResolved(), { when: "always" });
  keymap.bind("mod+z", () => runBufferAction("undo"), { when: "always" });
  keymap.bind("mod+shift+z", () => runBufferAction("redo"), { when: "always" });
  keymap.bind(
    "escape",
    () => {
      if (confirmAbortOpen()) {
        confirmAbortOpen.set(false);
      } else if (pendingSwitchPath() !== null) {
        pendingSwitchPath.set(null);
      } else if (suggestionOpen()) {
        suggestionOpen.set(false);
      }
    },
    { when: "always" },
  );

  // Initial load.
  void refreshAiConfigured();
  void refreshRecovery(props.initial.path || undefined);

  return (
    <View class={`relative flex-1 flex-col min-h-0 ${palette().canvas} ${palette().text}`}>
      {/* Self-Drawn Frameless Header Bar (aligned to 40px Main Titlebar + canvas + macOS inset) */}
      <View
        desktop={{ windowDrag: true }}
        class={`h-[40px] flex-row items-center justify-between gap-2 ${isMacPlatform() ? "pl-[76px]" : "pl-3.5"} pr-0 border-t ${palette().border} border-b ${palette().border} ${palette().canvas}`}
      >
        <View class="flex-row items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
          <BrandMark size={20} />
          <Text class={`text-[13px] font-semibold truncate ${palette().text}`}>
            {() => uiText("解决冲突", "Resolve conflicts")}
          </Text>
          <Badge label={() => recovery()?.operation || "conflict"} tone="conflicted" />
          {() =>
            dirty() ? <Badge label={() => uiText("未保存", "Unsaved")} tone="warning" /> : null
          }
        </View>

        <View desktop={{ windowDrag: false }} class="shrink-0 flex-row items-center h-full gap-1.5">
          <IconButton
            svgIcon="sidebar"
            iconSize={14}
            size="xs"
            active={() => fileRailVisible()}
            tooltip={() => uiText("切换冲突文件列表", "Toggle conflicted files list")}
            onPress={() => fileRailVisible.set(!fileRailVisible())}
          />
          <IconButton
            svgIcon="refresh"
            iconSize={14}
            size="xs"
            tooltip={() => uiText("刷新冲突状态", "Refresh conflict state")}
            onPress={() => void refreshRecovery()}
          />
          <IconButton
            svgIcon={() => (themeMode() === "dark" ? "moon" : "sun")}
            iconSize={14}
            size="xs"
            tooltip={() => t("titlebar.theme")}
            onPress={cycleThemeMode}
          />
          <Button
            label={() => uiText("返回任务中心", "Return to Task Center")}
            size="xs"
            variant="secondary"
            onPress={returnToMainTaskCenter}
          />
          <WindowCaptionControls />
        </View>
      </View>

      {() =>
        errorBanner() ? (
          <View class={`px-4 py-2 border-b ${palette().dangerBg} ${palette().dangerBorder} flex-row items-center justify-between`}>
            <Text class={`text-[12px] ${palette().dangerText}`}>{() => errorBanner()}</Text>
            <Button label={() => uiText("关闭", "Dismiss")} size="xs" variant="ghost" onPress={() => errorBanner.set("")} />
          </View>
        ) : null
      }

      {/* Main Split: Conflicted Files Rail + 3-Pane NativeConflictView + Suggestion Panel */}
      <View class="flex-1 flex-row min-h-0 min-w-0">
        {/* Left Conflicted Files Rail */}
        {() =>
          fileRailVisible() ? (
            <View
              class={`w-[220px] shrink-0 flex-col border-r ${palette().border} ${palette().surfaceSoft} min-h-0`
              }
            >
          <View
            class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border}`
            }
          >
            <Text class={`text-[12px] font-semibold ${palette().textMuted}`}>
              {() => uiText("冲突文件", "Conflicted Files")}
            </Text>
            <Badge
              label={() => `${conflictedPaths().length}`}
              tone={conflictedPaths().length > 0 ? "warning" : "success"}
            />
          </View>
          <Scroll smoothWheel class="flex-1 min-h-0">
            {() => {
              const paths = conflictedPaths();
              if (paths.length === 0) {
                return (
                  <View class="p-4 items-center gap-2">
                    <Text class={`text-[13px] font-medium ${palette().successText}`}>
                      {() => uiText("所有冲突已解决！", "All conflicts resolved!")}
                    </Text>
                    <Text class={`text-[12px] text-center ${palette().textMuted}`}>
                      {() => uiText("点击下方“继续流程”完成当前 Git 操作。", "Use Continue below to finish the Git operation.")}
                    </Text>
                  </View>
                );
              }
              return paths.map((p) => {
                const active = p === selectedPath();
                return (
                  <View
                    onPress={() => requestSelectFile(p)}
                    class={`px-3 py-2 border-b cursor-pointer min-w-0 ${palette().border} ${
                        active ? palette().surfaceRaised : palette().hoverSoft
                      }`
                    }
                  >
                    <Text
                      class={`text-[13px] font-mono truncate ${active ? palette().accentText : palette().text}`
                      }
                    >
                      {p.split("/").pop() || p}
                    </Text>
                    <Text class={`text-[12px] font-mono truncate ${palette().textMuted}`}>
                      {p}
                    </Text>
                  </View>
                );
              });
            }}
          </Scroll>
            </View>
          ) : null
        }

        {/* Center Resolver Surface */}
        <View class="flex-1 flex-col min-h-0 min-w-0">
          {() => {
            const current = meta();
            if (!current) {
              return (
                <View class="flex-1 items-center justify-center p-6 gap-2">
                  <Text class={`text-[13px] font-medium ${palette().text}`}>
                    {conflictedPaths().length === 0
                      ? uiText("当前工作流中的所有冲突均已解决。", "All conflicts in this workflow are resolved.")
                      : uiText("请从左侧列表选择一个冲突文件。", "Select a conflicted file from the left sidebar.")}
                  </Text>
                  {recovery()?.canContinue ? (
                    <Button
                      label={() =>
                        uiText(
                          `继续 ${recovery()?.operation ?? "流程"}`,
                          `Continue ${recovery()?.operation ?? "Workflow"}`,
                        )
                      }
                      variant="primary"
                      onPress={() => void runWorkflowRecovery("continue")}
                    />
                  ) : null}
                </View>
              );
            }

            if (!current.isText) {
              return (
                <View class="flex-1 items-center justify-center p-8">
                  <View
                    class={`w-[460px] p-6 ${palette().radiusDialog} border ${palette().border} ${palette().surface} flex-col gap-4`
                    }
                  >
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-[14px] font-semibold ${palette().text}`}>
                        {() => uiText("二进制 / 非文本冲突", "Binary / Non-Text Conflict")}
                      </Text>
                      <Badge label={() => uiText("二进制", "Binary")} tone="warning" />
                    </View>
                    <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>
                      {current.path}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() =>
                        uiText(
                          "二进制文件无法逐行合并。请选择要保留的版本并标记为已解决：",
                          "Binary files cannot be merged line-by-line. Choose which version to keep and stage as resolved:",
                        )
                      }
                    </Text>
                    <View class="flex-row items-center gap-2 pt-2">
                      <Button
                        label={() =>
                          current.oursPresent
                            ? uiText("保留当前版本 (Ours)", "Keep Ours (Current)")
                            : uiText("保留当前（删除文件）", "Keep Ours (Delete File)")
                        }
                        variant="primary"
                        disabled={() => busy()}
                        onPress={() => void chooseBinarySide("ours")}
                      />
                      <Button
                        label={() =>
                          current.theirsPresent
                            ? uiText("采用传入版本 (Theirs)", "Take Theirs (Incoming)")
                            : uiText("采用传入（删除文件）", "Take Theirs (Delete File)")
                        }
                        disabled={() => busy()}
                        onPress={() => void chooseBinarySide("theirs")}
                      />
                    </View>
                  </View>
                </View>
              );
            }

            return (
              <View class="flex-1 flex-col min-h-0">
                {/* Streamlined Text Conflict Toolbar (Ours/Theirs/Both/Auto live in native gutters; Undo/Redo in Result header) */}
                <View
                  class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft} gap-2 min-w-0`}
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                    <Button
                      label={() =>
                        aiConfigured()
                          ? uiText("AI 建议", "AI Suggest")
                          : uiText("智能建议", "Smart Suggest")
                      }
                      icon="sparkles"
                      size="xs"
                      variant="ghost"
                      class={`shrink-0 ${palette().surfaceRaised}`}
                      active={() => suggestionOpen()}
                      onPress={() => void requestSuggestion()}
                    />
                    <Text class={`text-[12px] flex-1 min-w-0 truncate ${palette().textMuted}`}>
                      {() =>
                        uiText(
                          "使用中槽快捷应用当前/传入/双方，或在结果栏直接编辑",
                          "Use gutter rails to accept Ours/Theirs/Both, or edit Result directly",
                        )
                      }
                    </Text>
                  </View>

                  <View class="shrink-0 flex-row items-center gap-1.5">
                    <Badge
                      label={() =>
                        uiText(
                          `剩余 ${remainingBlocks()} 处 · ${eolSummary()}`,
                          `${remainingBlocks()} blocks · ${eolSummary()}`,
                        )
                      }
                      tone={remainingBlocks() === 0 ? "success" : "warning"}
                    />
                    <Button
                      label={() => uiText("保存草稿", "Save Draft")}
                      size="xs"
                      disabled={() => busy() || !dirty()}
                      onPress={() => void saveCurrentFile()}
                    />
                    <Button
                      label={() =>
                        dirty()
                          ? uiText("保存并标记已解决", "Save & mark resolved")
                          : uiText("标记已解决", "Mark resolved")
                      }
                      size="xs"
                      variant="primary"
                      disabled={() => busy() || remainingBlocks() > 0}
                      onPress={() => void markCurrentResolved()}
                    />
                  </View>
                </View>

                <NativeConflictView
                  reduceMotion={reduceMotion()}
                  class="flex-1 min-h-0"
                  sessionId={current.sessionId}
                  revision={revision()}
                  onDirtyChange={(ev: { dirty: boolean; remainingBlocks: number }) => {
                    dirty.set(ev.dirty);
                    remainingBlocks.set(ev.remainingBlocks);
                  }}
                  onActiveBlockChange={(ev: { blockIndex: number }) => {
                    activeBlockIndex.set(ev.blockIndex);
                  }}
                />
              </View>
            );
          }}
        </View>

        {/* Right AI / SmartMerge Suggestion Drawer */}
        {() =>
          suggestionOpen() ? (
            <ConflictSuggestionPanel
              loading={() => suggestionLoading()}
              suggestion={() => suggestionData()}
              error={() => suggestionError()}
              onRequest={() => void requestSuggestion()}
              onApply={applySuggestionText}
              onDismiss={() => suggestionOpen.set(false)}
            />
          ) : null
        }
      </View>

      {/* Footer Workflow Recovery Bar */}
      <View
        class={`flex-row items-center justify-between gap-2 px-3 py-2 border-t ${palette().border} ${palette().surface} min-w-0`
        }
      >
        <Text class={`text-[12px] font-mono flex-1 min-w-0 truncate ${palette().textMuted}`}>
          {() =>
            recovery()
              ? uiText(
                  `HEAD ${recovery()!.headOid.slice(0, 7) || "unborn"} · 剩余 ${recovery()!.conflictedPaths.length} 个文件`,
                  `HEAD ${recovery()!.headOid.slice(0, 7) || "unborn"} · ${recovery()!.conflictedPaths.length} remaining`,
                )
              : errorBanner()
                ? uiText("冲突状态已不可用", "Conflict state unavailable")
                : uiText("正在加载冲突状态…", "Loading conflict state...")
          }
        </Text>
        <View class="shrink-0 flex-row items-center gap-2">
          {() =>
            !recovery() && errorBanner() ? (
              <Button
                label={() => uiText("关闭窗口", "Close Window")}
                size="xs"
                variant="secondary"
                onPress={closeSelfWindow}
              />
            ) : null
          }
          {() =>
            recovery()?.canAbort ? (
              <Button
                label={() => uiText("中止操作", "Abort Operation")}
                size="xs"
                variant="danger"
                disabled={() => busy()}
                onPress={() => confirmAbortOpen.set(true)}
              />
            ) : null
          }
          {() =>
            recovery()?.canSkip ? (
              <Button
                label={() => uiText("跳过提交", "Skip Commit")}
                size="xs"
                disabled={() => busy()}
                onPress={() => void runWorkflowRecovery("skip")}
              />
            ) : null
          }
          <Button
            label={() => uiText("继续流程", "Continue Workflow")}
            size="xs"
            variant="primary"
            disabled={() => busy() || !recovery()?.canContinue}
            onPress={() => void runWorkflowRecovery("continue")}
          />
        </View>
      </View>

      {/* Confirm Abort Operation Dialog */}
      <Dialog
        open={() => confirmAbortOpen()}
        title={() => uiText("确认中止当前 Git 操作", "Confirm Abort Operation")}
        subtitle={() =>
          uiText(
            "中止将丢弃当前冲突解决进度并恢复到操作前状态。",
            "Aborting discards in-progress conflict resolutions and restores the pre-operation state.",
          )
        }
        widthClass="w-[420px]"
        onClose={() => confirmAbortOpen.set(false)}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => uiText("取消", "Cancel")}
              variant="ghost"
              onPress={() => confirmAbortOpen.set(false)}
            />
            <Button
              label={() => uiText("确认中止", "Abort Operation")}
              variant="danger"
              disabled={() => busy()}
              onPress={async () => {
                confirmAbortOpen.set(false);
                await runWorkflowRecovery("abort");
              }}
            />
          </View>
        }
      >
        <Text class={`text-[12.5px] ${palette().textSecondary}`}>
          {() =>
            uiText(
              `确定要中止正在进行的 ${recovery()?.operation ?? "Git"} 操作吗？`,
              `Are you sure you want to abort the active ${recovery()?.operation ?? "Git"} operation?`,
            )
          }
        </Text>
      </Dialog>

      {/* Unsaved Changes Guard Dialog */}
      <Dialog
        open={() => pendingSwitchPath() !== null}
        title={() => uiText("未保存的冲突编辑", "Unsaved Conflict Changes")}
        subtitle={() =>
          uiText("当前冲突文件存在未保存的修改。", "You have unsaved edits in the current conflict file.")
        }
        widthClass="w-[420px]"
        onClose={() => pendingSwitchPath.set(null)}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => uiText("取消", "Cancel")}
              variant="ghost"
              onPress={() => pendingSwitchPath.set(null)}
            />
            <Button
              label={() => uiText("放弃并切换", "Discard & Switch")}
              variant="danger"
              onPress={() => {
                const target = pendingSwitchPath();
                pendingSwitchPath.set(null);
                dirty.set(false);
                if (target) void loadConflictFile(target);
              }}
            />
            <Button
              label={() => uiText("保存并切换", "Save & Switch")}
              variant="primary"
              onPress={async () => {
                const target = pendingSwitchPath();
                pendingSwitchPath.set(null);
                const ok = await saveCurrentFile();
                if (ok && target) {
                  await loadConflictFile(target);
                }
              }}
            />
          </View>
        }
      >
        <Text class={`text-[12px] ${palette().textSecondary}`}>
          {() =>
            uiText(
              `未保存即切换到 ${pendingSwitchPath() ?? ""} 将丢弃 ${selectedPath()} 的本地合并修改。`,
              `Switching to ${pendingSwitchPath() ?? ""} without saving will discard your local merge edits for ${selectedPath()}.`,
            )
          }
        </Text>
      </Dialog>

      <ToastHost />
    </View>
  );
}
