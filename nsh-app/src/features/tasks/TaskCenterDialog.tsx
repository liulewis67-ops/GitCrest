// Task Center Dialog faithfully restored and optimized from Electron v0.1.13
// (`src/features/tasks/ui/TaskCenter.tsx` & `src/styles/globals.css`).

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type TaskDto, type WorkflowRecoveryDto } from "../../api/native";
import {
  Button,
  Icon,
  IconButton,
  makeTooltip,
  SegmentedControl,
  type IconName,
  type IconTone,
} from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  activateRepoTab,
  activeRepoId,
  highlightedTaskId,
  openDialog,
  openSettingsSection,
  pushNotice,
  refreshTasks,
  repositories,
  taskDrawerOpen,
  tasks,
  tasksLoading,
  toggleTaskDrawer,
  windowBounds,
} from "../../stores";
import { mix } from "../../theme/color";
import { palette } from "../../theme/tokens";
import { filterTaskHistory, hasInvalidDateRange, type TaskHistoryRange } from "./taskHistoryFilter";
import {
  isAuthenticationFailure,
  isFailedPush,
  isSigningFailure,
  supportsWorkflowRecovery,
} from "./taskOperations";
import {
  classifyLogLine,
  formatTaskDuration,
  groupTasksByRepository,
  isRealisticTimestamp,
  taskFailureHint,
  taskOperationLabel,
  taskOutcome,
  taskPhaseLabel,
  taskRelativeTime,
  taskStatusLabel,
} from "./taskPresentation";
import { TaskOperationsSection } from "./TaskOperationsSection";
import { TaskPipelineRunsSection } from "./TaskPipelineRunsSection";

interface RecoveryEntry {
  loading: boolean;
  snapshot?: WorkflowRecoveryDto;
  error?: string;
}

const DEFAULT_LOG_LINE_CAP = 250;

function taskStatusGlyph(status: string): { name: IconName; tone: IconTone } {
  switch (status) {
    case "running":
      return { name: "refresh", tone: "accentStrong" };
    case "succeeded":
      return { name: "check", tone: "success" };
    case "failed":
      return { name: "error", tone: "danger" };
    case "waitingForInput":
      return { name: "warning", tone: "warning" };
    case "cancelled":
      return { name: "minus", tone: "muted" };
    default:
      return { name: "circle", tone: "muted" };
  }
}

export function TaskCenterDialog() {
  const now = signal(Date.now());
  const query = signal("");
  const range = signal<TaskHistoryRange>("recent");
  const fromDate = signal("");
  const toDate = signal("");
  const errorMessage = signal("");
  const actionId = signal("");
  const copiedId = signal("");
  const confirmAbortId = signal("");
  const expandedLogs = signal<Record<string, boolean>>({});
  const showFullLogs = signal<Record<string, boolean>>({});
  const recoveryMap = signal<Record<string, RecoveryEntry>>({});
  const sectionRefreshTick = signal(0);

  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryGeneration = 0;

  function setCopiedFeedback(taskId: string) {
    copiedId.set(taskId);
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = undefined;
      copiedId.set("");
    }, 1800);
  }

  function closeTaskCenter() {
    confirmAbortId.set("");
    toggleTaskDrawer(false);
  }

  function toggleTaskLogs(taskId: string) {
    const cur = expandedLogs();
    expandedLogs.set({ ...cur, [taskId]: !cur[taskId] });
  }

  async function handleRefresh() {
    errorMessage.set("");
    sectionRefreshTick.set(sectionRefreshTick() + 1);
    try {
      await refreshTasks();
    } catch (reason) {
      errorMessage.set(formatCoreError(reason) || t("err.taskHistory"));
    }
  }

  function handleCopyLog(task: TaskDto) {
    const payload = (task.logs.length > 0 ? task.logs : task.message ? [task.message] : []).join(
      "\n",
    );
    if (!payload) return;
    try {
      const ok = GitCrest.copyToClipboard(payload);
      if (!ok) {
        errorMessage.set(t("err.clipboardCopy"));
        return;
      }
      errorMessage.set("");
      setCopiedFeedback(task.taskId);
    } catch {
      errorMessage.set(t("err.clipboardCopy"));
    }
  }

  async function handleCancelTask(taskId: string) {
    actionId.set(taskId);
    errorMessage.set("");
    try {
      if (!(await GitCrest.cancelTask(taskId))) {
        errorMessage.set(uiText(
          "任务无法直接取消。如果 Git 操作仍在进行，请在冲突处理中选择继续或中止。",
          "This task cannot be cancelled directly. Continue or abort any active Git operation in conflict recovery.",
        ));
      }
      await refreshTasks();
    } catch (reason) {
      errorMessage.set(formatCoreError(reason) || t("err.cancelTask"));
    } finally {
      actionId.set("");
    }
  }

  function handleRetryClone(task: TaskDto) {
    closeTaskCenter();
    openDialog({
      kind: "clone",
      targetPath: task.targetPath || undefined,
    });
  }

  function handleConfigureCredentials() {
    closeTaskCenter();
    openSettingsSection("accounts");
  }

  function handleOpenSigningSettings() {
    closeTaskCenter();
    openSettingsSection("general");
  }

  async function handleRetryFetch(task: TaskDto) {
    if (!task.repoId) return;
    actionId.set(task.taskId);
    errorMessage.set("");
    try {
      await GitCrest.fetchRepo(task.repoId, false, false);
      await refreshTasks();
    } catch (reason) {
      errorMessage.set(formatCoreError(reason) || t("tk.retryFetchFailed"));
    } finally {
      actionId.set("");
    }
  }

  function handleReviewPush(task: TaskDto) {
    const repoId = task.repoId || activeRepoId();
    if (!repoId) return;
    activateRepoTab(repoId);
    closeTaskCenter();
    openDialog({ kind: "push", repoId });
  }

  function handleOpenConflictWindow(task: TaskDto) {
    if (!task.repoId) return;
    GitCrest.openConflictWindow(task.repoId, task.taskId, "");
    closeTaskCenter();
  }

  function refreshRecoveryPreview(task: TaskDto) {
    if (!task.repoId) return;
    const gen = ++recoveryGeneration;
    recoveryMap.set({ ...recoveryMap(), [task.taskId]: { loading: true } });
    void GitCrest.readWorkflowRecoveryPreflight(task.repoId, task.taskId, false)
      .then((snapshot) => {
        if (!taskDrawerOpen()) return;
        const stillWaiting = tasks().some(
          (item) => item.taskId === task.taskId && item.status === "waitingForInput",
        );
        if (!stillWaiting) return;
        recoveryMap.set({
          ...recoveryMap(),
          [task.taskId]: { loading: false, snapshot },
        });
      })
      .catch((reason) => {
        if (!taskDrawerOpen() || gen > recoveryGeneration) return;
        const message = formatCoreError(reason) || t("tk.recoveryFailed");
        recoveryMap.set({
          ...recoveryMap(),
          [task.taskId]: {
            loading: false,
            error: message,
          },
        });
        const lower = message.toLowerCase();
        if (
          lower.includes("no longer") ||
          lower.includes("no active conflict") ||
          lower.includes("already been resolved")
        ) {
          void refreshTasks();
        }
      });
  }

  async function handleRecoverWorkflow(
    task: TaskDto,
    snapshot: WorkflowRecoveryDto,
    action: "continue" | "skip" | "abort",
  ) {
    if (!task.repoId) return;
    actionId.set(task.taskId);
    errorMessage.set("");
    try {
      await GitCrest.recoverWorkflow(
        task.repoId,
        task.taskId,
        action,
        snapshot.operation,
        snapshot.headOid,
        snapshot.conflictedPaths,
        false,
      );
      confirmAbortId.set("");
      await refreshTasks();
      pushNotice("success", taskOperationLabel(task.operation), t(`tk.${action}` as "tk.continue"));
    } catch (reason) {
      errorMessage.set(formatCoreError(reason));
      refreshRecoveryPreview(task);
    } finally {
      actionId.set("");
    }
  }

  // Refresh tasks, reset relative clock, and auto-expand highlighted target when opened.
  effect(() => {
    if (!taskDrawerOpen()) return;
    queueMicrotask(() => {
      now.set(Date.now());
      errorMessage.set("");
      sectionRefreshTick.set(sectionRefreshTick() + 1);
      void refreshTasks();
      const targetId = highlightedTaskId();
      if (targetId) {
        expandedLogs.set({ ...expandedLogs(), [targetId]: true });
      }
    });
    const timer = setInterval(() => now.set(Date.now()), 30_000);
    return () => {
      clearInterval(timer);
    };
  });

  // Load workflow recovery preflights for all waiting tasks while the dialog is open.
  let lastRecoveryKey = "";
  effect(() => {
    if (!taskDrawerOpen()) {
      lastRecoveryKey = "";
      return;
    }
    const waiting = tasks().filter(
      (task) =>
        task.status === "waitingForInput" && supportsWorkflowRecovery(task.operation) && task.repoId,
    );
    const key = waiting
      .map((item) => `${item.taskId}:${item.repoId}:${item.updatedAtMs}`)
      .sort()
      .join("|");
    if (key === lastRecoveryKey) return;
    lastRecoveryKey = key;

    queueMicrotask(() => {
      if (waiting.length === 0) {
        recoveryMap.set({});
        return;
      }
      const prev = recoveryMap();
      const seeded: Record<string, RecoveryEntry> = {};
      for (const item of waiting) {
        seeded[item.taskId] = prev[item.taskId] ?? { loading: true };
      }
      recoveryMap.set(seeded);
      for (const item of waiting) {
        refreshRecoveryPreview(item);
      }
    });
  });

  return (
    <>
      {() => {
        if (!taskDrawerOpen()) return null;

        const p = palette();
        const bounds = windowBounds();
        const maxDialogH = Math.min(760, Math.max(420, Math.round(bounds.height * 0.86)));
        const allTasks = tasks();
        const repoList = repositories();
        const currentRange = range();
        const currentQuery = query();
        const currentFrom = fromDate();
        const currentTo = toDate();
        const targetId = highlightedTaskId();
        const invalidDates = hasInvalidDateRange(currentRange, currentFrom, currentTo);
        const visibleTasks = invalidDates
          ? []
          : filterTaskHistory(allTasks, repoList, {
              query: currentQuery,
              range: currentRange,
              from: currentFrom,
              to: currentTo,
              now: now(),
              targetId,
            });
        const targetMissing = Boolean(
          targetId && allTasks.length > 0 && !allTasks.some((item) => item.taskId === targetId),
        );
        const groups = groupTasksByRepository(visibleTasks, repoList);
        const currentRepoId = activeRepoId();
        const opRefreshToken = allTasks
          .filter((item) => item.operation === "operationAction" && item.repoId === currentRepoId)
          .map((item) => `${item.taskId}:${item.status}`)
          .join(",");

        const runningCount = allTasks.filter(
          (item) => item.status === "running" || item.status === "queued",
        ).length;
        const waitingCount = allTasks.filter((item) => item.status === "waitingForInput").length;

        const rangeOptions: ReadonlyArray<{ id: TaskHistoryRange; label: string }> = [
          { id: "recent", label: t("tk.lastDay") },
          { id: "all", label: t("tk.allRetained") },
          { id: "custom", label: t("tk.customDates") },
        ];

        return (
          <View class="absolute inset-0 z-50 items-center justify-center p-5">
            {/* Click-outside backdrop */}
            <View onPress={closeTaskCenter} class={`absolute inset-0 ${p.scrimBg}`} />

            {/* Modal shell matching v0.1.13 `.taskCenter` */}
            <View
              style={{ maxHeight: maxDialogH, height: maxDialogH }}
              class={`relative w-[780px] max-w-full ${p.radiusDialog} border ${p.borderStrong} ${p.surfaceRaised} ${p.shadowOverlay} flex-col overflow-hidden`}
            >
              {/* Header (`.taskCenterHeader`) */}
              <View
                class={`flex-row items-center justify-between gap-3 px-[18px] py-3 border-b ${p.border} ${p.surfaceRaised}`}
              >
                <View class="flex-row items-center gap-2 min-w-0">
                  <Text class={`text-[16px] font-semibold leading-tight ${p.text}`}>
                    {() => t("tk.title")}
                  </Text>
                  {runningCount > 0 ? (
                    <View class={`shrink-0 px-2 py-[2px] rounded-full ${p.accentSoftBg}`}>
                      <Text class={`text-[12px] font-medium leading-tight ${p.accentStrongText}`}>
                        {`${runningCount} ${t("tk.status.running")}`}
                      </Text>
                    </View>
                  ) : null}
                  {waitingCount > 0 ? (
                    <View class={`shrink-0 px-2 py-[2px] rounded-full ${p.warningBg}`}>
                      <Text class={`text-[12px] font-medium leading-tight ${p.warningText}`}>
                        {`${waitingCount} ${t("tk.status.waitingForInput")}`}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View class="flex-row items-center gap-1.5">
                  <Button
                    label={() => t("tk.refresh")}
                    icon="refresh"
                    variant="ghost"
                    size="xs"
                    disabled={() => tasksLoading()}
                    onPress={() => void handleRefresh()}
                  />
                  <IconButton
                    svgIcon="close"
                    iconSize={15}
                    size="sm"
                    tooltip={() => t("tk.closeAria")}
                    onPress={closeTaskCenter}
                  />
                </View>
              </View>

              {/* Filter Bar (`.taskHistoryFilters`) */}
              <View class={`flex-col gap-2 px-[18px] py-2.5 border-b ${p.border} ${p.surface}`}>
                <View class="flex-row items-center gap-2 min-w-0">
                  {/* Search field */}
                  <View
                    class={`flex-1 min-w-0 h-[30px] flex-row items-center gap-2 px-2.5 rounded-[6px] border ${p.border} ${p.surfaceRaised}`}
                  >
                    <Icon name="search" size={14} tone="muted" />
                    <Input
                      class={`flex-1 min-w-0 h-[26px] bg-transparent border-0 text-[12px] ${p.text} placeholder:text-[${p.hex.textMuted}]`}
                      placeholder={t("tk.searchPlaceholder")}
                      value={currentQuery}
                      onChange={({ value }: { value: string }) => query.set(value)}
                    />
                    {currentQuery ? (
                      <View
                        tooltip={makeTooltip(() => t("tk.clearSearch"))}
                        onPress={() => query.set("")}
                        class={`w-[20px] h-[20px] items-center justify-center rounded-[4px] cursor-pointer ${p.hoverSoft}`}
                      >
                        <Icon name="close" size={11} tone="muted" />
                      </View>
                    ) : null}
                  </View>

                  {/* Unified borderless date range segmented control */}
                  <SegmentedControl<TaskHistoryRange>
                    surface="canvas"
                    size="xs"
                    options={rangeOptions.map((opt) => ({
                      value: opt.id,
                      label: opt.label,
                    }))}
                    value={() => range()}
                    onChange={(next) => range.set(next)}
                  />
                </View>

                {/* Custom date inputs when `range === "custom"` */}
                {currentRange === "custom" ? (
                  <View class="flex-row items-center gap-3 pt-0.5">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <Text class={`text-[12px] font-medium flex-none ${p.textMuted}`}>
                        {() => t("tk.fromDate")}
                      </Text>
                      <Input
                        class={`flex-1 min-w-0 h-[28px] px-2.5 text-[12px] font-mono ${p.inputClass}`}
                        placeholder="YYYY-MM-DD"
                        value={currentFrom}
                        onChange={({ value }: { value: string }) => fromDate.set(value)}
                      />
                    </View>
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <Text class={`text-[12px] font-medium flex-none ${p.textMuted}`}>
                        {() => t("tk.toDate")}
                      </Text>
                      <Input
                        class={`flex-1 min-w-0 h-[28px] px-2.5 text-[12px] font-mono ${p.inputClass}`}
                        placeholder="YYYY-MM-DD"
                        value={currentTo}
                        onChange={({ value }: { value: string }) => toDate.set(value)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>

              {/* Scrollable Task Body (`.taskCenterScroll`) */}
              <Scroll smoothWheel class={`flex-1 min-h-0 ${p.surface}`}>
                <View class="flex-col gap-4 px-[18px] py-[14px] pb-5 min-w-0">
                  {errorMessage() ? (
                    <View
                      class={`px-3 py-2 rounded-[6px] border ${p.dangerBorder} ${p.dangerBg}`}
                    >
                      <Text class={`text-[12px] ${p.dangerText}`}>{errorMessage()}</Text>
                    </View>
                  ) : null}

                  {invalidDates ? (
                    <View
                      class={`px-3 py-2 rounded-[6px] border ${p.dangerBorder} ${p.dangerBg}`}
                    >
                      <Text class={`text-[12px] ${p.dangerText}`}>
                        {() => t("tk.invalidDates")}
                      </Text>
                    </View>
                  ) : null}

                  {targetMissing ? (
                    <View
                      class={`px-3 py-2 rounded-[6px] border ${p.border} ${p.surfaceRaised}`}
                    >
                      <Text class={`text-[12px] ${p.textSecondary}`}>
                        {() => t("tk.targetMissing")}
                      </Text>
                    </View>
                  ) : null}

                  {/* Active repository Durable Operations & Pipeline Runs (v0.1.13 `extra`) */}
                  {currentRepoId ? (
                    <>
                      <TaskOperationsSection
                        repoId={() => activeRepoId()}
                        refreshToken={() => `${sectionRefreshTick()}:${opRefreshToken}`}
                      />
                      <TaskPipelineRunsSection
                        repoId={() => activeRepoId()}
                        refreshTick={() => sectionRefreshTick()}
                        now={() => now()}
                        onOpenConflicts={(repoContext) => {
                          const waiting = tasks().find(
                            (item) =>
                              item.repoId === repoContext && item.status === "waitingForInput",
                          );
                          if (waiting) handleOpenConflictWindow(waiting);
                        }}
                      />
                    </>
                  ) : null}

                  {/* Empty state or repository-grouped task ledger */}
                  {visibleTasks.length === 0 ? (
                    <View
                      class={`py-10 px-5 ${p.radiusDialog} border ${p.border} ${p.surfaceSoft} items-center flex-col gap-2.5`}
                    >
                      <View
                        class={`w-[34px] h-[34px] rounded-full ${p.surfaceRaised} border ${p.border} items-center justify-center`}
                      >
                        <Icon name="tasks" size={16} tone="muted" />
                      </View>
                      <Text class={`text-[13px] text-center ${p.textMuted}`}>
                        {() => (allTasks.length === 0 ? t("tk.empty") : t("tk.noMatches"))}
                      </Text>
                      {allTasks.length > 0 && (currentQuery || currentRange !== "all") ? (
                        <View class="flex-row items-center gap-2">
                          {currentQuery ? (
                            <Button
                              label={() => t("tk.clearSearch")}
                              variant="ghost"
                              size="xs"
                              onPress={() => query.set("")}
                            />
                          ) : null}
                          {currentRange !== "all" ? (
                            <Button
                              label={() => t("tk.allRetained")}
                              variant="secondary"
                              size="xs"
                              onPress={() => range.set("all")}
                            />
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  ) : (
                    <View class="flex-col gap-4 min-w-0">
                      {groups.map((group) => (
                        <View class="flex-col gap-1.5 min-w-0">
                          {/* Repository group header */}
                          <View class="flex-row items-center gap-2 px-0.5">
                            <Text class={`text-[12px] font-semibold ${p.textMuted}`}>
                              {group.name}
                            </Text>
                            <View class={`shrink-0 px-1.5 py-[1px] rounded-full ${p.mutedChipBg}`}>
                              <Text class={`text-[12px] font-medium leading-tight ${p.textMuted}`}>
                                {String(group.tasks.length)}
                              </Text>
                            </View>
                          </View>

                          {/* Task Ledger (`.taskLedger`) */}
                          <View
                            class={`rounded-[8px] border ${p.border} ${p.surfaceRaised} overflow-hidden flex-col min-w-0`}
                          >
                            {group.tasks.map((task, idx) => {
                              const isActive =
                                task.status === "running" || task.status === "queued";
                              const showPhase = isActive || task.status === "waitingForInput";
                              const duration = !showPhase
                                ? formatTaskDuration(task.createdAtMs, task.updatedAtMs)
                                : undefined;
                              const failureHint = taskFailureHint(task);
                              const rawEntries = [task.message, ...task.logs].filter(
                                (entry): entry is string => Boolean(entry),
                              );
                              const logLines = rawEntries.flatMap((entry) => entry.split(/\r?\n/));
                              const logSummaryText =
                                task.logs.length > 0
                                  ? t("tk.logSummary", { count: task.logs.length })
                                  : rawEntries.length > 0
                                    ? t("tk.logSummary", { count: rawEntries.length })
                                    : t("tk.logEmptyTrigger");
                              const logsOpen = Boolean(expandedLogs()[task.taskId]);
                              const showingAll = Boolean(showFullLogs()[task.taskId]);
                              const displayLines =
                                !showingAll && logLines.length > DEFAULT_LOG_LINE_CAP
                                  ? logLines.slice(0, DEFAULT_LOG_LINE_CAP)
                                  : logLines;
                              const hiddenLineCount = logLines.length - displayLines.length;
                              const isCopied = copiedId() === task.taskId;
                              const isTarget = targetId === task.taskId;
                              const glyph = taskStatusGlyph(task.status);
                              const rec = recoveryMap()[task.taskId];

                              const cardBg =
                                task.status === "failed"
                                  ? mix(p.fullHex.surfaceRaised, p.fullHex.danger, 0.045)
                                  : task.status === "waitingForInput"
                                    ? mix(p.fullHex.surfaceRaised, p.fullHex.amber, 0.05)
                                    : task.status === "running"
                                      ? mix(p.fullHex.surfaceRaised, p.fullHex.accent, 0.045)
                                      : p.fullHex.surfaceRaised;

                              const statusPillBg =
                                task.status === "succeeded"
                                  ? p.successBg
                                  : task.status === "failed"
                                    ? p.dangerBg
                                    : task.status === "running"
                                      ? p.accentSoftBg
                                      : task.status === "waitingForInput"
                                        ? p.warningBg
                                        : p.mutedChipBg;
                              const statusPillText =
                                task.status === "succeeded"
                                  ? p.successText
                                  : task.status === "failed"
                                    ? p.dangerText
                                    : task.status === "running"
                                      ? p.accentStrongText
                                      : task.status === "waitingForInput"
                                        ? p.warningText
                                        : p.textMuted;

                              const metaItems: string[] = [];
                              if (showPhase) metaItems.push(taskPhaseLabel(task.phase));
                              if (isActive && task.hasProgress) metaItems.push(`${task.progress}%`);
                              if (duration) metaItems.push(duration);

                              return (
                                <View
                                  style={{
                                    backgroundColor: cardBg,
                                    borderLeftWidth: isTarget ? 2 : 0,
                                    borderLeftColor: isTarget ? p.hex.accent : "transparent",
                                  }}
                                  class={`px-3.5 py-2.5 flex-col min-w-0 ${
                                    idx > 0 ? `border-t ${p.border}` : ""
                                  }`}
                                >
                                  {/* Card Heading Row */}
                                  <View class="flex-row items-center justify-between gap-2.5 min-w-0">
                                    <View class="flex-row items-center flex-wrap gap-x-2 gap-y-1 flex-1 min-w-0">
                                      <Icon name={glyph.name} size={14} tone={glyph.tone} />
                                      <Text class={`text-[13px] font-semibold ${p.text}`}>
                                        {taskOperationLabel(task.operation)}
                                      </Text>
                                      {task.status === "failed" && task.hasExitCode ? (
                                        <View
                                          class={`px-1.5 py-[1px] rounded-[4px] border ${p.dangerBorder} ${p.dangerBg}`}
                                        >
                                          <Text
                                            class={`text-[12px] font-mono leading-tight ${p.dangerText}`}
                                          >
                                            {`exit ${task.commandExitCode}`}
                                          </Text>
                                        </View>
                                      ) : null}
                                    </View>

                                    <View class="flex-row items-center gap-2 flex-none">
                                      <View class={`shrink-0 px-2 py-[2px] rounded-full ${statusPillBg}`}>
                                        <Text class={`text-[12px] font-medium leading-tight ${statusPillText}`}>
                                          {taskStatusLabel(task.status)}
                                        </Text>
                                      </View>
                                      {isRealisticTimestamp(task.updatedAtMs) ? (
                                        <View
                                          tooltip={makeTooltip(
                                            new Date(task.updatedAtMs).toLocaleString(),
                                          )}
                                        >
                                          <Text class={`text-[12px] ${p.textMuted}`}>
                                            {taskRelativeTime(task.updatedAtMs, now())}
                                          </Text>
                                        </View>
                                      ) : null}
                                    </View>
                                  </View>

                                  {/* Inset Body (`.taskCardInset`) */}
                                  <View class="ml-[22px] mt-0.5 flex-col gap-1.5 min-w-0">
                                    <View class="flex-row items-baseline justify-between gap-2.5 min-w-0">
                                      <Text class={`text-[12px] flex-1 min-w-0 ${p.textSecondary}`}>
                                        {taskOutcome(task)}
                                      </Text>
                                      {metaItems.length > 0 ? (
                                        <View class="flex-row items-center gap-2 flex-none">
                                          {metaItems.map((m) => (
                                            <Text class={`text-[12px] font-mono ${p.textMuted}`}>
                                              {m}
                                            </Text>
                                          ))}
                                        </View>
                                      ) : null}
                                    </View>

                                    {/* Active Progress Bar */}
                                    {isActive && task.hasProgress ? (
                                      <View
                                        style={{
                                          backgroundColor: mix(
                                            p.fullHex.lineStrong,
                                            p.fullHex.canvas,
                                            0.55,
                                          ),
                                        }}
                                        class="w-full h-[4px] rounded-full overflow-hidden mt-0.5"
                                      >
                                        <View
                                          style={{
                                            width: `${Math.min(100, Math.max(0, task.progress))}%`,
                                            backgroundColor: p.hex.accent,
                                          }}
                                          class="h-full rounded-full"
                                        />
                                      </View>
                                    ) : null}

                                    {/* Failure Hint */}
                                    {failureHint ? (
                                      <View class="flex-row items-start gap-1.5 mt-0.5">
                                        <View class="pt-[2px]">
                                          <Icon
                                            name="warning"
                                            size={13}
                                            tone={task.status === "failed" ? "danger" : "warning"}
                                          />
                                        </View>
                                        <Text
                                          class={`text-[12px] font-medium flex-1 ${
                                            task.status === "failed" ? p.dangerText : p.warningText
                                          }`}
                                        >
                                          {failureHint}
                                        </Text>
                                      </View>
                                    ) : null}

                                    {/* 1. Clone Retry Recovery */}
                                    {task.operation === "clone" &&
                                    (task.status === "failed" || task.status === "cancelled") ? (
                                      <View
                                        class={`mt-1 p-2.5 rounded-[6px] border ${p.border} ${p.surfaceSoft} flex-col gap-2 items-start`}
                                      >
                                        <Text class={`text-[12px] ${p.textSecondary}`}>
                                          {() => t("tk.cloneHelp")}
                                        </Text>
                                        <Button
                                          label={() => t("tk.retryClone")}
                                          variant="secondary"
                                          size="xs"
                                          onPress={() => handleRetryClone(task)}
                                        />
                                      </View>
                                    ) : null}

                                    {/* 2. Authentication Failure Recovery */}
                                    {isAuthenticationFailure(task) ? (
                                      <View
                                        class={`mt-1 p-2.5 rounded-[6px] border ${p.border} ${p.surfaceSoft} flex-col gap-2 items-start`}
                                      >
                                        <Text class={`text-[12px] ${p.textSecondary}`}>
                                          {() => t("tk.updateCred")}
                                        </Text>
                                        <View class="flex-row flex-wrap items-center gap-1.5">
                                          <Button
                                            label={() => t("tk.configCred")}
                                            variant="secondary"
                                            size="xs"
                                            onPress={handleConfigureCredentials}
                                          />
                                          {task.repoId && task.operation.startsWith("fetch") ? (
                                            <Button
                                              label={() => t("tk.retryFetch")}
                                              variant="ghost"
                                              size="xs"
                                              disabled={() => actionId() === task.taskId}
                                              onPress={() => void handleRetryFetch(task)}
                                            />
                                          ) : null}
                                        </View>
                                      </View>
                                    ) : null}

                                    {/* 3. Commit Signing Failure Recovery */}
                                    {isSigningFailure(task) ? (
                                      <View
                                        class={`mt-1 p-2.5 rounded-[6px] border ${p.border} ${p.surfaceSoft} flex-col gap-2 items-start`}
                                      >
                                        <Text class={`text-[12px] ${p.textSecondary}`}>
                                          {() => t("tk.signingFailed")}
                                        </Text>
                                        <Button
                                          label={() => t("tk.signingSettings")}
                                          variant="secondary"
                                          size="xs"
                                          onPress={handleOpenSigningSettings}
                                        />
                                      </View>
                                    ) : null}

                                    {/* 4. Failed Push Recovery */}
                                    {isFailedPush(task) ? (
                                      <View
                                        class={`mt-1 p-2.5 rounded-[6px] border ${p.border} ${p.surfaceSoft} flex-col gap-2 items-start`}
                                      >
                                        <Text class={`text-[12px] ${p.textSecondary}`}>
                                          {() =>
                                            `${
                                              task.errorCategory === "pushRejected"
                                                ? t("tk.pushRejected")
                                                : t("tk.commitSaved")
                                            } ${t("tk.forceNote")}`
                                          }
                                        </Text>
                                        <Button
                                          label={() => t("tk.reviewPush")}
                                          variant="secondary"
                                          size="xs"
                                          onPress={() => handleReviewPush(task)}
                                        />
                                      </View>
                                    ) : null}

                                    {/* 5. Workflow Recovery (Merge / Cherry-pick / Revert / Rebase / Pull / Shelf / Stash) */}
                                    {task.status === "waitingForInput" &&
                                    supportsWorkflowRecovery(task.operation) &&
                                    task.repoId ? (
                                      <View
                                        class={`mt-1 p-2.5 rounded-[6px] border ${p.border} ${p.surfaceSoft} flex-col gap-2 items-start`}
                                      >
                                        {rec?.loading ? (
                                          <Text class={`text-[12px] ${p.textSecondary}`}>
                                            {() => t("tk.inspecting")}
                                          </Text>
                                        ) : null}

                                        {rec?.error ? (
                                          <View
                                            class={`w-full px-2.5 py-1.5 rounded-[5px] border ${p.dangerBorder} ${p.dangerBg}`}
                                          >
                                            <Text class={`text-[12px] ${p.dangerText}`}>
                                              {rec.error}
                                            </Text>
                                          </View>
                                        ) : null}

                                        {rec?.snapshot ? (
                                          <>
                                            {rec.snapshot.conflictedPaths.length > 0 ? (
                                              <Button
                                                label={() => t("tk.openResolver")}
                                                icon="external"
                                                variant="primary"
                                                size="xs"
                                                onPress={() => handleOpenConflictWindow(task)}
                                              />
                                            ) : null}

                                            {rec.snapshot.conflictedPaths.length > 0 ? (
                                              <View class="flex-col gap-0.5 w-full min-w-0">
                                                {rec.snapshot.conflictedPaths.map((path) => (
                                                  <Text
                                                    class={`text-[12px] font-mono truncate ${p.textSecondary}`}
                                                  >
                                                    {`• ${path}`}
                                                  </Text>
                                                ))}
                                              </View>
                                            ) : (
                                              <Text class={`text-[12px] ${p.textSecondary}`}>
                                                {() => t("tk.noneLeft")}
                                              </Text>
                                            )}

                                            {rec.snapshot.omittedConflictedPathCount > 0 ? (
                                              <Text class={`text-[12px] ${p.textMuted}`}>
                                                {() =>
                                                  t("tk.andMore", {
                                                    count: rec.snapshot!.omittedConflictedPathCount,
                                                  })
                                                }
                                              </Text>
                                            ) : null}

                                            <View class="flex-row flex-wrap items-center gap-1.5">
                                              <Button
                                                label={() => t("tk.refreshPreview")}
                                                variant="ghost"
                                                size="xs"
                                                onPress={() => refreshRecoveryPreview(task)}
                                              />
                                              <Button
                                                label={() => t("tk.continue")}
                                                variant={
                                                  rec.snapshot.canContinue ? "primary" : "secondary"
                                                }
                                                size="xs"
                                                disabled={
                                                  !rec.snapshot.canContinue ||
                                                  actionId() === task.taskId
                                                }
                                                onPress={() =>
                                                  void handleRecoverWorkflow(
                                                    task,
                                                    rec.snapshot!,
                                                    "continue",
                                                  )
                                                }
                                              />
                                              {task.operation === "cherryPick" ||
                                              task.operation === "revert" ||
                                              task.operation === "rebase" ? (
                                                <Button
                                                  label={() => t("tk.skip")}
                                                  variant="secondary"
                                                  size="xs"
                                                  disabled={
                                                    !rec.snapshot.canSkip ||
                                                    actionId() === task.taskId
                                                  }
                                                  onPress={() =>
                                                    void handleRecoverWorkflow(
                                                      task,
                                                      rec.snapshot!,
                                                      "skip",
                                                    )
                                                  }
                                                />
                                              ) : null}

                                              {confirmAbortId() === task.taskId ? (
                                                <>
                                                  <Text class={`text-[12px] ${p.textSecondary}`}>
                                                    {() => t("tk.abortQ")}
                                                  </Text>
                                                  <Button
                                                    label={() => t("tk.confirmAbort")}
                                                    variant="danger"
                                                    size="xs"
                                                    disabled={
                                                      !rec.snapshot.canAbort ||
                                                      actionId() === task.taskId
                                                    }
                                                    onPress={() =>
                                                      void handleRecoverWorkflow(
                                                        task,
                                                        rec.snapshot!,
                                                        "abort",
                                                      )
                                                    }
                                                  />
                                                  <Button
                                                    label={() => t("tk.keepResolving")}
                                                    variant="ghost"
                                                    size="xs"
                                                    onPress={() => confirmAbortId.set("")}
                                                  />
                                                </>
                                              ) : (
                                                <Button
                                                  label={() => t("tk.abort")}
                                                  variant="ghost"
                                                  size="xs"
                                                  disabled={
                                                    !rec.snapshot.canAbort ||
                                                    actionId() === task.taskId
                                                  }
                                                  onPress={() => confirmAbortId.set(task.taskId)}
                                                />
                                              )}
                                            </View>
                                          </>
                                        ) : null}
                                      </View>
                                    ) : null}

                                    {/* Collapsible Sanitized Log Console (`.taskLogs` + `.taskLogConsole`) */}
                                    <View class="flex-col min-w-0 mt-0.5">
                                      <View
                                        onPress={() => toggleTaskLogs(task.taskId)}
                                        class={`flex-row items-center gap-1.5 self-start px-1.5 py-0.5 -ml-1.5 rounded-[4px] cursor-pointer ${p.hoverSoft}`}
                                      >
                                        <Icon
                                          name={logsOpen ? "chevronDown" : "chevronRight"}
                                          size={12}
                                          tone="muted"
                                        />
                                        <Text
                                          class={`text-[12px] ${
                                            logLines.length === 0 ? p.textMuted : p.textSecondary
                                          }`}
                                        >
                                          {logSummaryText}
                                        </Text>
                                      </View>

                                      {logsOpen ? (
                                        <View
                                          class={`mt-1.5 rounded-[6px] border ${p.border} ${p.canvas} overflow-hidden flex-col min-w-0`}
                                        >
                                          {/* Console header */}
                                          <View
                                            class={`min-h-[30px] px-2.5 py-1 border-b ${p.border} ${p.surfaceSoft} flex-row items-center justify-between gap-2`}
                                          >
                                            <View class="flex-row items-center gap-1.5 min-w-0">
                                              <Text
                                                class={`text-[12px] font-medium ${p.textSecondary}`}
                                              >
                                                {() => t("tk.logConsoleTitle")}
                                              </Text>
                                              <View
                                                class={`px-1.5 py-[1px] rounded-full border ${p.border} ${p.surfaceRaised}`}
                                              >
                                                <Text class={`text-[12px] leading-tight ${p.textMuted}`}>
                                                  {() => t("tk.logSanitized")}
                                                </Text>
                                              </View>
                                              {task.diagnosticsTruncated ? (
                                                <View
                                                  class={`px-1.5 py-[1px] rounded-full border ${p.warningBorder} ${p.warningBg}`}
                                                >
                                                  <Text
                                                    class={`text-[12px] leading-tight ${p.warningText}`}
                                                  >
                                                    {() => t("tk.logTruncated")}
                                                  </Text>
                                                </View>
                                              ) : null}
                                            </View>

                                            <Button
                                              label={() =>
                                                isCopied ? t("tk.logCopied") : t("tk.copyLog")
                                              }
                                              icon={isCopied ? "check" : "copy"}
                                              variant="ghost"
                                              size="xs"
                                              disabled={logLines.length === 0}
                                              onPress={() => handleCopyLog(task)}
                                            />
                                          </View>

                                          {/* Console body */}
                                          {logLines.length === 0 ? (
                                            <View class="px-3 py-2.5">
                                              <Text class={`text-[12px] ${p.textMuted}`}>
                                                {() => t("tk.noLog")}
                                              </Text>
                                            </View>
                                          ) : (
                                            <Scroll smoothWheel class="max-h-[220px]">
                                              <View class="flex-col py-1.5 min-w-0">
                                                {displayLines.map((line, lineIndex) => {
                                                  const kind = classifyLogLine(line);
                                                  const lineBg =
                                                    kind === "error"
                                                      ? mix(p.fullHex.canvas, p.fullHex.danger, 0.09)
                                                      : kind === "warning"
                                                        ? mix(p.fullHex.canvas, p.fullHex.amber, 0.08)
                                                        : "transparent";
                                                  const numColor =
                                                    kind === "error"
                                                      ? mix(
                                                          p.fullHex.danger,
                                                          p.fullHex.textMuted,
                                                          0.25,
                                                        )
                                                      : kind === "warning"
                                                        ? mix(
                                                            p.fullHex.amber,
                                                            p.fullHex.textMuted,
                                                            0.25,
                                                          )
                                                        : mix(
                                                            p.fullHex.textMuted,
                                                            p.fullHex.canvas,
                                                            0.3,
                                                          );
                                                  const textClass =
                                                    kind === "command"
                                                      ? `font-medium ${p.text}`
                                                      : kind === "error"
                                                        ? p.dangerText
                                                        : kind === "warning"
                                                          ? p.warningText
                                                          : kind === "remote"
                                                            ? p.textMuted
                                                            : p.textSecondary;

                                                  return (
                                                    <View
                                                      style={{ backgroundColor: lineBg }}
                                                      class="flex-row items-start pr-3 min-w-0"
                                                    >
                                                      <View class="w-[36px] flex-none pr-2 items-end">
                                                        <Text
                                                          style={{ color: numColor }}
                                                          class="text-[12px] font-mono leading-[18px]"
                                                        >
                                                          {String(lineIndex + 1)}
                                                        </Text>
                                                      </View>
                                                      <View
                                                        class={`flex-1 min-w-0 pl-2.5 border-l ${p.border}`}
                                                      >
                                                        <Text
                                                          class={`text-[12px] font-mono leading-[18px] ${textClass}`}
                                                        >
                                                          {line || " "}
                                                        </Text>
                                                      </View>
                                                    </View>
                                                  );
                                                })}

                                                {hiddenLineCount > 0 ? (
                                                  <View class="px-3 pt-2 pb-1">
                                                    <Button
                                                      label={() =>
                                                        uiText(
                                                          `显示剩余 ${hiddenLineCount} 行日志`,
                                                          `Show ${hiddenLineCount} more log lines`,
                                                        )
                                                      }
                                                      variant="ghost"
                                                      size="xs"
                                                      onPress={() =>
                                                        showFullLogs.set({
                                                          ...showFullLogs(),
                                                          [task.taskId]: true,
                                                        })
                                                      }
                                                    />
                                                  </View>
                                                ) : null}
                                              </View>
                                            </Scroll>
                                          )}
                                        </View>
                                      ) : null}
                                    </View>

                                    {/* Cancel Button for Active & Waiting Tasks */}
                                    {isActive || task.status === "waitingForInput" ? (
                                      <View class="mt-0.5 flex-row items-center">
                                        <Button
                                          label={() =>
                                            task.cancelRequested
                                              ? t("tk.stopping")
                                              : actionId() === task.taskId
                                                ? t("tk.requesting")
                                                : t("tk.cancel")
                                          }
                                          variant="ghost"
                                          size="xs"
                                          disabled={
                                            task.cancelRequested || actionId() === task.taskId
                                          }
                                          onPress={() => void handleCancelTask(task.taskId)}
                                        />
                                      </View>
                                    ) : null}
                                  </View>
                                </View>
                              );
                            })}
                          </View>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </Scroll>
            </View>
          </View>
        );
      }}
    </>
  );
}
