import { useEffect, useState } from "react";
import {
  type GitCrestApiClient,
  type PipelineRunActionKind,
  type PipelineRunResponse,
  type PipelineRunStepResponse,
} from "../../../api/client";
import { useI18n } from "../../../shared/i18n";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { Button } from "../../../shared/ui/Button";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { Icon as UiIcon, type IconName } from "../../../shared/ui/Icon";
import { MetaList } from "../../../shared/ui/MetaList";
import { formatTaskDuration, isRealisticTimestamp, taskRelativeTime } from "../../tasks";
import { replacePipelineRuns, usePipelineState } from "../model/pipeline-store";

/** Each step's state as an icon next to its target branch. The state is also spelled out in the step list. */
const STEP_MARK: Record<PipelineRunStepResponse["state"], IconName> = {
  pending: "circle",
  preparing: "more",
  merging: "more",
  waitingForConflicts: "warning",
  pushing: "more",
  finishing: "more",
  cleanupRequired: "warning",
  done: "check",
  upToDate: "circleCheck",
  skipped: "minus",
  failed: "error",
};

const ACTIVE_STEP_STATES: ReadonlySet<PipelineRunStepResponse["state"]> = new Set([
  "preparing",
  "merging",
  "pushing",
  "finishing",
]);

const COMPLETED_STEP_STATES: ReadonlySet<PipelineRunStepResponse["state"]> = new Set([
  "done",
  "upToDate",
]);

const ACTIVE: ReadonlySet<PipelineRunResponse["status"]> = new Set([
  "pendingConfirmation",
  "running",
  "waitingForConflicts",
  "interrupted",
]);

const COLLAPSE_THRESHOLD = 4;
const COLLAPSED_RECENT_LIMIT = 3;

function renderRunGlyph(status: PipelineRunResponse["status"]) {
  if (status === "running") {
    return <span className="loadingSpinner small taskRowSpinner" aria-hidden="true" />;
  }
  const iconName: IconName =
    status === "succeeded" ? "check"
      : status === "failed" ? "error"
      : status === "cancelled" ? "minus"
      : "warning";
  return <UiIcon name={iconName} className={`taskRowGlyph taskGlyph-${status}`} />;
}

function renderStepIndicator(state: PipelineRunStepResponse["state"], className: string) {
  if (ACTIVE_STEP_STATES.has(state)) {
    return <span className={`loadingSpinner small ${className} is-active`.trim()} aria-hidden="true" />;
  }
  return <UiIcon name={STEP_MARK[state]} className={className} />;
}

/** Pipeline runs of the open repository as a structured ledger, with the actions their state allows. */
export function PipelineRunList({ api, repoId, onOpenConflicts }: {
  api: GitCrestApiClient;
  repoId: string;
  /** Opens the conflict window of the step whose hidden context is `repoContext`. */
  onOpenConflicts: (repoContext: string) => void;
}) {
  const { t } = useI18n();
  const state = usePipelineState();
  const [busyRun, setBusyRun] = useState("");
  const [error, setError] = useState<DisplayError>("");
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [now, setNow] = useState(Date.now);
  const runs = Object.values(state.runs)
    .filter((run) => run.repoId === repoId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setShowAllRuns(false);
  }, [repoId]);

  useEffect(() => {
    let cancelled = false;
    void api.listPipelineRuns(repoId).then((loaded) => { if (!cancelled && Array.isArray(loaded)) replacePipelineRuns(repoId, loaded); }, () => {});
    return () => { cancelled = true; };
  }, [api, repoId]);

  async function act(run: PipelineRunResponse, action: PipelineRunActionKind) {
    setBusyRun(run.runId);
    setError("");
    try {
      await api.actOnPipelineRun(repoId, run.runId, action);
    } catch (reason) {
      setError(describeApiError(reason, t("pl.actionFailed")));
    } finally {
      setBusyRun("");
    }
  }

  async function runAgain(run: PipelineRunResponse) {
    setBusyRun(run.runId);
    setError("");
    try {
      await api.startPipelineRun(repoId, { ruleId: run.ruleId, sourceBranch: run.sourceBranch, sourceOid: run.sourceOid });
    } catch (reason) {
      setError(describeApiError(reason, t("pl.actionFailed")));
    } finally {
      setBusyRun("");
    }
  }

  if (runs.length === 0) return null;

  const canCollapse = runs.length > COLLAPSE_THRESHOLD;
  const visibleRuns = canCollapse && !showAllRuns
    ? runs.filter((run, index) => ACTIVE.has(run.status) || index < COLLAPSED_RECENT_LIMIT)
    : runs;
  const hiddenCount = runs.length - visibleRuns.length;

  return <section className="pipelineRuns" aria-label={t("pl.runs.title")}>
    <div className="pipelineRunsHeader">
      <div className="pipelineRunsHeading">
        <UiIcon name="merge" className="pipelineRunsIcon" />
        <h3>{t("pl.runs.title")}</h3>
        <span className="taskSectionCount">{runs.length}</span>
      </div>
      {canCollapse && (hiddenCount > 0 || showAllRuns) && (
        <Button variant="quiet" size="compact" className="pipelineRunsToggle" type="button" onClick={() => setShowAllRuns((open) => !open)}>
          {showAllRuns ? t("pl.runs.showLess") : t("pl.runs.showMore", { count: hiddenCount })}
        </Button>
      )}
    </div>
    {error && <p className="taskCenterError" role="alert"><ErrorMessage error={error} /></p>}
    <div className="taskLedger pipelineRunLedger">
      {visibleRuns.map((run) => {
        const waiting = run.steps.find((step) => step.state === "waitingForConflicts");
        const problemStep = run.steps.find((step) => (step.state === "failed" || step.state === "cleanupRequired" || step.state === "waitingForConflicts") && step.message);
        const doneCount = run.steps.filter((step) => COMPLETED_STEP_STATES.has(step.state)).length;
        const busy = busyRun === run.runId;
        const timestamp = isRealisticTimestamp(run.updatedAtMs) ? run.updatedAtMs : isRealisticTimestamp(run.createdAtMs) ? run.createdAtMs : undefined;
        const duration = !ACTIVE.has(run.status) ? formatTaskDuration(run.createdAtMs, run.updatedAtMs) : undefined;
        const shortOid = run.sourceOid && run.sourceOid.length >= 7 ? run.sourceOid.slice(0, 7) : undefined;
        const button = (label: string, action: PipelineRunActionKind, primary = false) => (
          <Button key={action} variant={primary ? "primary" : "quiet"} size="compact" type="button" disabled={busy} onClick={() => void act(run, action)}>{label}</Button>
        );
        return <article className={`taskCard pipelineRun taskRow-${run.status}`} key={run.runId} aria-label={run.ruleName}>
          <div className="taskCardHeading pipelineRunHeading">
            <div className="taskCardTitleGroup">
              {renderRunGlyph(run.status)}
              <span className="pipelineRunName" title={run.ruleName}>{run.ruleName}</span>
              <span className="pipelineRunSubtitle">
                <MetaList items={[
                  run.executionMode === "temporaryWorktree" ? t("pl.runs.worktree") : t("pl.runs.inPlace"),
                  shortOid ? <code className="pipelineRunSha" title={run.sourceOid}>{shortOid}</code> : null,
                  duration,
                ]} />
              </span>
            </div>
            <div className="taskRowRight">
              <span className={`taskStatus task-${run.status}`} role="status">{t(`pl.runs.status.${run.status}`)}</span>
              {timestamp !== undefined && (
                <time className="taskRowTime" dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString()}>
                  {taskRelativeTime(timestamp, now)}
                </time>
              )}
            </div>
          </div>

          <div className="pipelineRunFlow">
            <strong className="pipelineRunRoute">
              <UiIcon name="branch" className="pipelineRunBranchIcon" />
              <span className="pipelineRunRef pipelineRunSource" title={run.sourceBranch}>{run.sourceBranch}</span>
              {run.steps.length > 0 && <>
                <span className="srOnly"> → </span><UiIcon name="arrowRight" className="pipelineRunArrow" />
                <span className="pipelineRunTargets">
                  {run.steps.map((step, index) => <span key={step.position} className={`pipelineRunTarget step-${step.state}`} title={t(`pl.runs.step.${step.state}`)}>
                    {index > 0 && <span className="srOnly">, </span>}
                    <span className="pipelineRunRef" title={step.targetBranch}>{step.targetBranch}</span>
                    {renderStepIndicator(step.state, "pipelineStepMark")}
                    <span className="srOnly"> ({t(`pl.runs.step.${step.state}`)})</span>
                  </span>)}
                </span>
              </>}
            </strong>
          </div>

          {run.shelfPending && (
            <p className="pipelineInlineNotice is-warning" role="note">
              <UiIcon name="warning" />
              <span>{t("pl.runs.shelfPending")}</span>
            </p>
          )}
          {problemStep?.message && (
            <p className={`pipelineInlineNotice is-diagnostic ${problemStep.state === "failed" ? "is-danger" : "is-warning"}`}>
              <UiIcon name={problemStep.state === "failed" ? "error" : "warning"} />
              <span>{problemStep.message}</span>
            </p>
          )}

          <details className="pipelineRunDetails">
            <summary>
              <UiIcon name="chevronRight" className="disclosureChevron" />
              <span>{t("pl.runs.steps", { count: run.steps.length })}</span>
              {run.steps.length > 0 && (
                <span className="pipelineRunStepRatio">{t("pl.runs.stepProgress", { done: doneCount, total: run.steps.length })}</span>
              )}
            </summary>
            <ol className="pipelineRunSteps">
              {run.steps.map((step) => {
                const mergeSha = step.mergeOid && step.mergeOid.length >= 7 ? step.mergeOid.slice(0, 7) : undefined;
                return <li key={step.position} className={`pipelineRunStep step-${step.state}`}>
                  <div className="pipelineStepRow">
                    {renderStepIndicator(step.state, "pipelineStepIcon")}
                    <span className="pipelineStepTarget monoText">{step.remote ? `${step.remote}/` : ""}{step.targetBranch}</span>
                    {mergeSha && <code className="pipelineStepOid" title={step.mergeOid ?? undefined}>{mergeSha}</code>}
                    <span className="pipelineStepState">{t(`pl.runs.step.${step.state}`)}</span>
                  </div>
                  {step.message && <p className="pipelineStepMessage">{step.message}</p>}
                </li>;
              })}
            </ol>
          </details>

          <div className="taskCenterActions pipelineRunActions">
            {run.status === "pendingConfirmation" && button(t("pl.runs.run"), "resume", true)}
            {run.status === "waitingForConflicts" && waiting?.repoContext && <Button variant="primary" size="compact" type="button" onClick={() => onOpenConflicts(waiting.repoContext!)}>{t("pl.runs.resolve")}</Button>}
            {run.status === "waitingForConflicts" && button(t("pl.runs.skipTarget"), "skipTarget")}
            {run.status === "waitingForConflicts" && button(t("pl.runs.stop"), "stop")}
            {run.status === "interrupted" && run.recovery === "resumePush" && button(t("pl.runs.pushMerge"), "resume", true)}
            {run.status === "interrupted" && run.recovery === "restartStep" && button(t("pl.runs.restartStep"), "resume", true)}
            {run.status === "interrupted" && run.recovery === "returnToSource" && button(t("pl.runs.returnToSource", { branch: run.sourceBranch }), "returnToSource", true)}
            {run.status === "interrupted" && run.recovery === "cleanupRequired" && button(t("pl.runs.cleanupAndStop"), "returnToSource", true)}
            {run.status === "interrupted" && run.recovery !== "cleanupRequired" && button(run.recovery === "returnToSource" ? t("pl.runs.stay") : t("pl.runs.discard"), "discard")}
            {!ACTIVE.has(run.status) && run.status !== "succeeded" && <Button variant="secondary" size="compact" type="button" disabled={busy} onClick={() => void runAgain(run)}>{t("pl.runs.again")}</Button>}
          </div>
        </article>;
      })}
    </div>
  </section>;
}
