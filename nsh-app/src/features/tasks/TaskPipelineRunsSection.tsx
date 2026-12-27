// Pipeline runs ledger inside Task Center, faithfully aligned with v0.1.13
// (`src/features/pipelines/ui/PipelineRunList.tsx`).

import { effect, signal, Text, View } from "nsh";
import { GitCrest, type PipelineRunDto, type PipelineStepDto } from "../../api/native";
import { Button, Icon, makeTooltip, type IconName, type IconTone } from "../../components";
import { formatCoreError, t, type MessageKey } from "../../domain/i18n";
import { mix } from "../../theme/color";
import { palette } from "../../theme/tokens";
import { formatTaskDuration, isRealisticTimestamp, taskRelativeTime } from "./taskPresentation";

const ACTIVE_RUN_STATUSES = new Set([
  "pendingConfirmation",
  "running",
  "waitingForConflicts",
  "interrupted",
]);

const COMPLETED_STEP_STATES = new Set(["done", "upToDate"]);

const COLLAPSE_THRESHOLD = 4;
const COLLAPSED_RECENT_LIMIT = 3;

const RUN_STATUS_KEYS: Record<string, MessageKey> = {
  pendingConfirmation: "pl.runs.status.pendingConfirmation",
  running: "pl.runs.status.running",
  waitingForConflicts: "pl.runs.status.waitingForConflicts",
  interrupted: "pl.runs.status.interrupted",
  succeeded: "pl.runs.status.succeeded",
  partiallySucceeded: "pl.runs.status.partiallySucceeded",
  failed: "pl.runs.status.failed",
  cancelled: "pl.runs.status.cancelled",
  stopped: "pl.runs.status.cancelled",
};

const STEP_STATE_KEYS: Record<string, MessageKey> = {
  pending: "pl.runs.step.pending",
  preparing: "pl.runs.step.preparing",
  merging: "pl.runs.step.merging",
  waitingForConflicts: "pl.runs.step.waitingForConflicts",
  pushing: "pl.runs.step.pushing",
  finishing: "pl.runs.step.finishing",
  cleanupRequired: "pl.runs.step.cleanupRequired",
  done: "pl.runs.step.done",
  upToDate: "pl.runs.step.upToDate",
  skipped: "pl.runs.step.skipped",
  failed: "pl.runs.step.failed",
};

function runStatusLabel(status: string): string {
  return Object.prototype.hasOwnProperty.call(RUN_STATUS_KEYS, status)
    ? t(RUN_STATUS_KEYS[status])
    : status;
}

function stepStateLabel(state: string): string {
  return Object.prototype.hasOwnProperty.call(STEP_STATE_KEYS, state)
    ? t(STEP_STATE_KEYS[state])
    : state;
}

function runGlyph(status: string): { name: IconName; tone: IconTone } {
  switch (status) {
    case "running":
      return { name: "refresh", tone: "accentStrong" };
    case "succeeded":
      return { name: "check", tone: "success" };
    case "failed":
      return { name: "error", tone: "danger" };
    case "cancelled":
    case "stopped":
      return { name: "minus", tone: "muted" };
    default:
      return { name: "warning", tone: "warning" };
  }
}

function stepGlyph(state: string): { name: IconName; tone: IconTone } {
  switch (state) {
    case "done":
      return { name: "check", tone: "success" };
    case "upToDate":
      return { name: "circleCheck", tone: "success" };
    case "failed":
      return { name: "error", tone: "danger" };
    case "waitingForConflicts":
    case "cleanupRequired":
      return { name: "warning", tone: "warning" };
    case "skipped":
      return { name: "minus", tone: "muted" };
    case "preparing":
    case "merging":
    case "pushing":
    case "finishing":
      return { name: "more", tone: "accentStrong" };
    default:
      return { name: "circle", tone: "muted" };
  }
}

export interface TaskPipelineRunsSectionProps {
  repoId: () => string;
  refreshTick: () => number;
  now: () => number;
  onOpenConflicts: (repoContext: string) => void;
}

export function TaskPipelineRunsSection(props: TaskPipelineRunsSectionProps) {
  const runs = signal<PipelineRunDto[]>([]);
  const error = signal("");
  const busyRunId = signal("");
  const showAllRuns = signal(false);
  const expandedSteps = signal<Record<string, boolean>>({});

  let loadRunsSeq = 0;

  async function loadRuns(repoId: string) {
    const reqId = ++loadRunsSeq;
    if (!repoId) {
      runs.set([]);
      return;
    }
    try {
      const loaded = await GitCrest.listPipelineRuns(repoId, 24);
      if (reqId !== loadRunsSeq || props.repoId() !== repoId) return;
      loaded.sort((a, b) => b.createdAtMs - a.createdAtMs);
      runs.set(loaded);
      error.set("");
    } catch {
      // Quietly ignore if repository has no pipeline state yet.
    }
  }

  effect(() => {
    const rid = props.repoId();
    void props.refreshTick();
    queueMicrotask(() => void loadRuns(rid));
  });

  function toggleSteps(runId: string) {
    const cur = expandedSteps();
    expandedSteps.set({ ...cur, [runId]: !cur[runId] });
  }

  async function act(run: PipelineRunDto, action: string) {
    busyRunId.set(run.runId);
    error.set("");
    try {
      await GitCrest.actPipelineRun(run.repoId, run.runId, action);
      await loadRuns(run.repoId);
    } catch (reason) {
      error.set(formatCoreError(reason) || t("pl.actionFailed"));
    } finally {
      busyRunId.set("");
    }
  }

  async function runAgain(run: PipelineRunDto) {
    busyRunId.set(run.runId);
    error.set("");
    try {
      await GitCrest.startPipelineRun(
        run.repoId,
        run.ruleId,
        run.sourceBranch,
        run.sourceOid,
        run.executionMode || "",
      );
      await loadRuns(run.repoId);
    } catch (reason) {
      error.set(formatCoreError(reason) || t("pl.actionFailed"));
    } finally {
      busyRunId.set("");
    }
  }

  return (
    <>
      {() => {
        const list = runs();
        if (list.length === 0) return null;

        const p = palette();
        const canCollapse = list.length > COLLAPSE_THRESHOLD;
        const visibleRuns =
          canCollapse && !showAllRuns()
            ? list.filter(
                (run, index) => ACTIVE_RUN_STATUSES.has(run.status) || index < COLLAPSED_RECENT_LIMIT,
              )
            : list;
        const hiddenCount = list.length - visibleRuns.length;

        return (
          <View class="flex-col gap-2 min-w-0">
            {/* Section heading */}
            <View class="flex-row items-center justify-between gap-2 px-0.5">
              <View class="flex-row items-center gap-1.5">
                <Icon name="merge" size={13} tone="muted" />
                <Text class={`text-[12px] font-semibold ${p.textMuted}`}>
                  {() => t("pl.runs.title")}
                </Text>
                <View class={`shrink-0 px-1.5 py-[1px] rounded-full ${p.mutedChipBg}`}>
                  <Text class={`text-[12px] font-medium leading-tight ${p.textMuted}`}>
                    {String(list.length)}
                  </Text>
                </View>
              </View>
              {canCollapse && (hiddenCount > 0 || showAllRuns()) ? (
                <Button
                  label={() =>
                    showAllRuns()
                      ? t("pl.runs.showLess")
                      : t("pl.runs.showMore", { count: hiddenCount })
                  }
                  variant="ghost"
                  size="xs"
                  onPress={() => showAllRuns.set(!showAllRuns())}
                />
              ) : null}
            </View>

            {error() ? (
              <View class={`px-3 py-2 rounded-[6px] border ${p.dangerBorder} ${p.dangerBg}`}>
                <Text class={`text-[12px] ${p.dangerText}`}>{error()}</Text>
              </View>
            ) : null}

            <View class={`rounded-[8px] border ${p.border} ${p.surfaceRaised} overflow-hidden flex-col`}>
              {visibleRuns.map((run, idx) => {
                const glyph = runGlyph(run.status);
                const waiting = run.steps.find((s) => s.state === "waitingForConflicts");
                const problemStep = run.steps.find(
                  (s) =>
                    (s.state === "failed" ||
                      s.state === "cleanupRequired" ||
                      s.state === "waitingForConflicts") &&
                    s.message,
                );
                const doneCount = run.steps.filter((s) => COMPLETED_STEP_STATES.has(s.state)).length;
                const busy = busyRunId() === run.runId;
                const ts = isRealisticTimestamp(run.updatedAtMs)
                  ? run.updatedAtMs
                  : isRealisticTimestamp(run.createdAtMs)
                    ? run.createdAtMs
                    : undefined;
                const duration = !ACTIVE_RUN_STATUSES.has(run.status)
                  ? formatTaskDuration(run.createdAtMs, run.updatedAtMs)
                  : undefined;
                const shortOid =
                  run.sourceOid && run.sourceOid.length >= 7 ? run.sourceOid.slice(0, 7) : "";
                const stepsOpen = Boolean(expandedSteps()[run.runId]);

                const rowTint =
                  run.status === "failed"
                    ? mix(p.fullHex.surfaceRaised, p.fullHex.danger, 0.045)
                    : run.status === "waitingForConflicts" ||
                        run.status === "interrupted" ||
                        run.status === "pendingConfirmation"
                      ? mix(p.fullHex.surfaceRaised, p.fullHex.amber, 0.05)
                      : run.status === "running"
                        ? mix(p.fullHex.surfaceRaised, p.fullHex.accent, 0.045)
                        : p.fullHex.surfaceRaised;

                const statusChipBg =
                  run.status === "succeeded"
                    ? p.successBg
                    : run.status === "failed"
                      ? p.dangerBg
                      : run.status === "running"
                        ? p.accentSoftBg
                        : run.status === "cancelled" || run.status === "stopped"
                          ? p.mutedChipBg
                          : p.warningBg;
                const statusChipText =
                  run.status === "succeeded"
                    ? p.successText
                    : run.status === "failed"
                      ? p.dangerText
                      : run.status === "running"
                        ? p.accentStrongText
                        : run.status === "cancelled" || run.status === "stopped"
                          ? p.textMuted
                          : p.warningText;

                const metaParts = [
                  run.executionMode === "temporaryWorktree"
                    ? t("pl.runs.worktree")
                    : t("pl.runs.inPlace"),
                  shortOid,
                  duration ?? "",
                ].filter(Boolean);

                return (
                  <View
                    style={{ backgroundColor: rowTint }}
                    class={`px-3.5 py-2.5 flex-col gap-1.5 ${idx > 0 ? `border-t ${p.border}` : ""}`}
                  >
                    {/* Heading */}
                    <View class="flex-row items-center justify-between gap-2.5">
                      <View class="flex-row items-center gap-2 flex-1 min-w-0 flex-wrap">
                        <Icon name={glyph.name} size={14} tone={glyph.tone} />
                        <Text class={`text-[13px] font-semibold ${p.text}`}>{run.ruleName}</Text>
                        <Text class={`text-[12px] ${p.textMuted}`}>{metaParts.join(" · ")}</Text>
                      </View>
                      <View class="flex-row items-center gap-2 flex-none">
                        <View class={`shrink-0 px-2 py-[2px] rounded-full ${statusChipBg}`}>
                          <Text class={`text-[12px] font-medium leading-tight ${statusChipText}`}>
                            {runStatusLabel(run.status)}
                          </Text>
                        </View>
                        {ts !== undefined ? (
                          <View tooltip={makeTooltip(new Date(ts).toLocaleString())}>
                            <Text class={`text-[12px] ${p.textMuted}`}>
                              {taskRelativeTime(ts, props.now())}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>

                    {/* Route line */}
                    <View class="ml-[22px] flex-col gap-1.5 min-w-0">
                      <View class="flex-row items-center flex-wrap gap-1.5">
                        <Icon name="branch" size={12} tone="muted" />
                        <Text class={`text-[12px] font-mono font-medium ${p.text}`}>
                          {run.sourceBranch}
                        </Text>
                        {run.steps.length > 0 ? (
                          <>
                            <Icon name="arrowRight" size={12} tone="muted" />
                            {run.steps.map((step: PipelineStepDto) => {
                              const sg = stepGlyph(step.state);
                              return (
                                <View
                                  tooltip={makeTooltip(stepStateLabel(step.state))}
                                  class={`flex-row items-center gap-1 px-1.5 py-[2px] rounded-[4px] border ${p.border} ${p.surfaceSoft}`}
                                >
                                  <Text class={`text-[12px] font-mono ${p.textSecondary}`}>
                                    {step.targetBranch}
                                  </Text>
                                  <Icon name={sg.name} size={11} tone={sg.tone} />
                                </View>
                              );
                            })}
                          </>
                        ) : null}
                      </View>

                      {run.shelfPending ? (
                        <View class="flex-row items-start gap-1.5">
                          <View class="pt-0.5">
                            <Icon name="warning" size={13} tone="warning" />
                          </View>
                          <Text class={`text-[12px] flex-1 ${p.warningText}`}>
                            {() => t("pl.runs.shelfPending")}
                          </Text>
                        </View>
                      ) : null}

                      {problemStep?.message ? (
                        <View class="flex-row items-start gap-1.5">
                          <View class="pt-0.5">
                            <Icon
                              name={problemStep.state === "failed" ? "error" : "warning"}
                              size={13}
                              tone={problemStep.state === "failed" ? "danger" : "warning"}
                            />
                          </View>
                          <Text
                            class={`text-[12px] flex-1 ${
                              problemStep.state === "failed" ? p.dangerText : p.warningText
                            }`}
                          >
                            {problemStep.message}
                          </Text>
                        </View>
                      ) : null}

                      {/* Collapsible steps */}
                      <View
                        onPress={() => toggleSteps(run.runId)}
                        class={`flex-row items-center gap-1.5 self-start px-1.5 py-0.5 -ml-1.5 rounded-[4px] cursor-pointer ${p.hoverSoft}`}
                      >
                        <Icon
                          name={stepsOpen ? "chevronDown" : "chevronRight"}
                          size={12}
                          tone="muted"
                        />
                        <Text class={`text-[12px] ${p.textSecondary}`}>
                          {() => t("pl.runs.steps", { count: run.steps.length })}
                        </Text>
                        {run.steps.length > 0 ? (
                          <Text class={`text-[12px] ${p.textMuted}`}>
                            {() =>
                              t("pl.runs.stepProgress", {
                                done: doneCount,
                                total: run.steps.length,
                              })
                            }
                          </Text>
                        ) : null}
                      </View>

                      {stepsOpen ? (
                        <View
                          class={`rounded-[6px] border ${p.border} ${p.canvas} px-2.5 py-1.5 flex-col gap-1`}
                        >
                          {run.steps.map((step) => {
                            const sg = stepGlyph(step.state);
                            const mergeSha =
                              step.mergeOid && step.mergeOid.length >= 7
                                ? step.mergeOid.slice(0, 7)
                                : "";
                            return (
                              <View class="flex-col gap-0.5 py-0.5">
                                <View class="flex-row items-center justify-between gap-2">
                                  <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                                    <Icon name={sg.name} size={12} tone={sg.tone} />
                                    <Text class={`text-[12px] font-mono truncate ${p.text}`}>
                                      {step.remote ? `${step.remote}/` : ""}
                                      {step.targetBranch}
                                    </Text>
                                    {mergeSha ? (
                                      <Text class={`text-[12px] font-mono ${p.textMuted}`}>
                                        {mergeSha}
                                      </Text>
                                    ) : null}
                                  </View>
                                  <Text class={`text-[12px] ${p.textMuted}`}>
                                    {stepStateLabel(step.state)}
                                  </Text>
                                </View>
                                {step.message ? (
                                  <Text class={`text-[12px] pl-4 ${p.textSecondary}`}>
                                    {step.message}
                                  </Text>
                                ) : null}
                              </View>
                            );
                          })}
                        </View>
                      ) : null}

                      {/* Run actions */}
                      <View class="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                        {run.status === "pendingConfirmation" ? (
                          <Button
                            label={() => t("pl.runs.run")}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "resume")}
                          />
                        ) : null}
                        {run.status === "waitingForConflicts" && waiting?.repoContext ? (
                          <Button
                            label={() => t("pl.runs.resolve")}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => props.onOpenConflicts(waiting.repoContext)}
                          />
                        ) : null}
                        {run.status === "waitingForConflicts" ? (
                          <>
                            <Button
                              label={() => t("pl.runs.skipTarget")}
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              onPress={() => void act(run, "skipTarget")}
                            />
                            <Button
                              label={() => t("pl.runs.stop")}
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              onPress={() => void act(run, "stop")}
                            />
                          </>
                        ) : null}
                        {run.status === "interrupted" && run.recovery === "resumePush" ? (
                          <Button
                            label={() => t("pl.runs.pushMerge")}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "resume")}
                          />
                        ) : null}
                        {run.status === "interrupted" && run.recovery === "restartStep" ? (
                          <Button
                            label={() => t("pl.runs.restartStep")}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "resume")}
                          />
                        ) : null}
                        {run.status === "interrupted" && run.recovery === "returnToSource" ? (
                          <Button
                            label={() => t("pl.runs.returnToSource", { branch: run.sourceBranch })}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "returnToSource")}
                          />
                        ) : null}
                        {run.status === "interrupted" && run.recovery === "cleanupRequired" ? (
                          <Button
                            label={() => t("pl.runs.cleanupAndStop")}
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "returnToSource")}
                          />
                        ) : null}
                        {run.status === "interrupted" && run.recovery !== "cleanupRequired" ? (
                          <Button
                            label={() =>
                              run.recovery === "returnToSource"
                                ? t("pl.runs.stay")
                                : t("pl.runs.discard")
                            }
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            onPress={() => void act(run, "discard")}
                          />
                        ) : null}
                        {!ACTIVE_RUN_STATUSES.has(run.status) && run.status !== "succeeded" ? (
                          <Button
                            label={() => t("pl.runs.again")}
                            variant="secondary"
                            size="xs"
                            disabled={busy}
                            onPress={() => void runAgain(run)}
                          />
                        ) : null}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        );
      }}
    </>
  );
}
