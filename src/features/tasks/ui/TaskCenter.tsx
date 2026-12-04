import { Button } from "../../../shared/ui/Button";
import { Dialog, DialogHeader } from "../../../shared/ui/Dialog";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { Icon } from "../../../shared/ui/Icon";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { useI18n } from "../../../shared/i18n";
import { getGitCrestBridge } from "../../../api/bridge";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { GitCrestApiClient, RepositoryResponse, TaskSnapshotResponse, WorkflowRecoveryPreflightResponse } from "../../../api/client";
import { isAuthenticationFailure, isFailedPush, isSigningFailure, supportsWorkflowRecovery } from "../model/task-operations";
import { groupTasksByRepository, taskFailureHint, taskOperationLabel, taskOutcome, taskPhaseLabel, taskRelativeTime } from "../model/task-presentation";
import { filterTaskHistory, type TaskHistoryRange } from "../model/task-history-filter";

interface TaskCenterProps {
  target?: { requestId: string; repoId: string; taskId: string; missing: boolean };
  tasks: TaskSnapshotResponse[];
  repositories?: RepositoryResponse[];
  error: DisplayError;
  actionId: string;
  onClose: () => void;
  onRefresh: () => void;
  onCancel: (taskId: string) => void;
  onCopy: (task: TaskSnapshotResponse) => void;
  onRetryClone: (task: TaskSnapshotResponse) => void;
  onConfigureCredentials: (task: TaskSnapshotResponse) => void;
  /** Starts the fetch again after the user fixed the credentials; only offered for fetch tasks. */
  onRetryFetch?: (task: TaskSnapshotResponse) => void;
  /** Opens the signing section of Settings; absent when it cannot be shown. */
  onOpenSigningSettings?: () => void;
  onReviewPush: (task: TaskSnapshotResponse) => void;
  api?: GitCrestApiClient;
  onRecoverWorkflow: (task: TaskSnapshotResponse, preflight: WorkflowRecoveryPreflightResponse, action: "continue" | "skip" | "abort") => void;
  onOpenConflictWindow: (task: TaskSnapshotResponse) => void;
  /** Extra content shown above the task list, such as pipeline runs. */
  extra?: ReactNode;
}

export function TaskCenter({ target, tasks, repositories = [], error, actionId, onClose, onRefresh, onCancel, onCopy, onRetryClone, onConfigureCredentials, onRetryFetch, onOpenSigningSettings, onReviewPush, api, onRecoverWorkflow, onOpenConflictWindow, extra }: TaskCenterProps) {
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now);
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<TaskHistoryRange>("recent");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalidDates = range === "custom" && Boolean(from && to && from > to);
  const visibleTasks = invalidDates ? [] : filterTaskHistory(tasks, repositories, { query, range, from, to, now, targetId: target?.taskId });
  useEffect(() => {
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const card = [...document.querySelectorAll<HTMLElement>('.taskCard[data-task-id]')].find((element) => element.dataset.taskId === target.taskId);
      const node = target.missing ? document.getElementById("task-center-title") : card;
      if (!node) return;
      node.tabIndex = -1;
      node.focus(); node.scrollIntoView?.({ block: "nearest" });
      void getGitCrestBridge()?.acknowledgeTaskCenter?.(target.requestId);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [recovery, setRecovery] = useState<Record<string, { loading: boolean; snapshot?: WorkflowRecoveryPreflightResponse; error?: DisplayError }>>({});
  const [confirmAbortId, setConfirmAbortId] = useState("");

  const recoveryControllers = useRef(new Map<string, AbortController>());
  const waitingTaskIds = useRef(new Set<string>());
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const waitingTasks = tasks.filter((task) => task.status === "waitingForInput" && supportsWorkflowRecovery(task.operation) && task.repoId);
  const recoveryKey = waitingTasks.map((task) => `${task.taskId}:${task.repoId}`).sort().join("|");
  waitingTaskIds.current = new Set(waitingTasks.map((task) => task.taskId));

  function refreshRecoveryPreview(task: TaskSnapshotResponse) {
    if (!api || !task.repoId) return;
    recoveryControllers.current.get(task.taskId)?.abort();
    const controller = new AbortController();
    recoveryControllers.current.set(task.taskId, controller);
    setRecovery((current) => ({ ...current, [task.taskId]: { loading: true } }));
    void api.withSignal(controller.signal).preflightRepositoryWorkflowRecovery(task.repoId, task.taskId).then((snapshot) => {
      if (!controller.signal.aborted && waitingTaskIds.current.has(task.taskId)) {
        setRecovery((current) => ({ ...current, [task.taskId]: { loading: false, snapshot } }));
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted && waitingTaskIds.current.has(task.taskId)) {
        setRecovery((current) => ({ ...current, [task.taskId]: { loading: false, error: describeApiError(reason, t("tk.recoveryFailed")) } }));
      }
    }).finally(() => {
      if (recoveryControllers.current.get(task.taskId) === controller) recoveryControllers.current.delete(task.taskId);
    });
  }

  // A refused or failed action means what the previews show may no longer hold, for example when the recheck at
  // click time found the repository in another state. Read them again so the buttons match what the app just found.
  useEffect(() => {
    if (!error) return;
    tasksRef.current
      .filter((task) => task.status === "waitingForInput" && supportsWorkflowRecovery(task.operation) && task.repoId)
      .forEach(refreshRecoveryPreview);
  }, [error]);

  useEffect(() => {
    const currentWaitingTasks = tasksRef.current.filter((task) => task.status === "waitingForInput" && supportsWorkflowRecovery(task.operation) && task.repoId);
    if (!api || currentWaitingTasks.length === 0) {
      setRecovery({});
      return;
    }
    setRecovery((current) => Object.fromEntries(currentWaitingTasks.map((task) => [task.taskId, current[task.taskId] || { loading: true }])));
    currentWaitingTasks.forEach(refreshRecoveryPreview);
    const refreshAfterWindowFocus = () => currentWaitingTasks.forEach(refreshRecoveryPreview);
    window.addEventListener("focus", refreshAfterWindowFocus);
    return () => {
      window.removeEventListener("focus", refreshAfterWindowFocus);
      for (const controller of recoveryControllers.current.values()) controller.abort();
      recoveryControllers.current.clear();
    };
  }, [api, recoveryKey]);
  return (
    <Dialog className="taskCenter" role="dialog" aria-labelledby="task-center-title" onClose={onClose} busy={false} closeLabel={t("tk.closeAria")} backdropClassName="taskBackdrop">
        <DialogHeader className="taskCenterHeader">
          <div><h2 id="task-center-title">{t("tk.title")}</h2></div>
          <div className="taskCenterActions">
            <Button variant="quiet" size="compact" type="button" onClick={onRefresh}><Icon name="refresh" />{t("tk.refresh")}</Button>
          </div>
        </DialogHeader>
        {error && <p role="alert" className="taskCenterError"><ErrorMessage error={error} /></p>}
        {target?.missing && <p role="status" className="taskCenterEmpty">{t("tk.targetMissing")}</p>}
        {extra}
        <div className="taskHistoryFilters" role="search" aria-label={t("tk.historyFilters")}>
          <label className="taskHistorySearch"><span>{t("tk.search")}</span><div className="taskSearchField"><Icon name="search" className="taskSearchIcon" /><input type="search" value={query} placeholder={t("tk.searchPlaceholder")} onChange={(event) => setQuery(event.target.value)} /></div></label>
          <label className="taskHistoryRange"><span>{t("tk.dateRange")}</span><select value={range} onChange={(event) => setRange(event.target.value as TaskHistoryRange)}>
            <option value="recent">{t("tk.lastDay")}</option><option value="all">{t("tk.allRetained")}</option><option value="custom">{t("tk.customDates")}</option>
          </select></label>
          {range === "custom" && <div className="taskHistoryDates">
            <label><span>{t("tk.fromDate")}</span><input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
            <label><span>{t("tk.toDate")}</span><input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
          </div>}
        </div>
        {invalidDates && <p role="alert" className="taskCenterError">{t("tk.invalidDates")}</p>}
        {visibleTasks.length === 0 ? <p className="taskCenterEmpty" role="status">{tasks.length === 0 ? t("tk.empty") : t("tk.noMatches")}</p> : (
          <div className="taskList">
            {groupTasksByRepository(visibleTasks, repositories).map((group) => <section className="taskRepositoryGroup" key={group.key} aria-label={group.name}>
              <h3>{group.name}</h3>
              {group.tasks.map((task) => (
              <article className="taskCard" key={task.taskId} data-task-id={task.taskId}>
                <div className="taskCardHeading"><strong data-operation={task.operation}>{taskOperationLabel(task.operation)}</strong><span className={`taskStatus task-${task.status}`} data-status={task.status} role={task.status === "running" ? "status" : undefined}>{t(`tk.status.${task.status}`)}</span></div>
                <div className="taskCardBody">
                  <p className="taskOutcome">{taskOutcome(task)}</p>
                  <div className="taskCardMeta">{(task.status === "running" || task.status === "queued" || task.status === "waitingForInput") && <span>{taskPhaseLabel(task.phase)}</span>}{(task.status === "running" || task.status === "queued") && task.progress !== null && <span>{task.progress}%</span>}<time dateTime={new Date(task.updatedAtMs).toISOString()} title={new Date(task.updatedAtMs).toLocaleString()}>{taskRelativeTime(task.updatedAtMs, now)}</time></div>
                </div>
                {(task.status === "running" || task.status === "queued") && task.progress !== null && <progress max={100} value={task.progress} aria-label={t("tk.progressAria", { op: taskOperationLabel(task.operation) })} />}
                {taskFailureHint(task) && <p className="taskMessage">{taskFailureHint(task)}</p>}
                {task.operation === "clone" && (task.status === "failed" || task.status === "cancelled") && <><p className="cloneHelp">{t("tk.cloneHelp")}</p><Button variant="quiet" className="taskCancelButton" type="button" onClick={() => onRetryClone(task)}>{t("tk.retryClone")}</Button></>}
                {isAuthenticationFailure(task) && <div className="taskCredentialRecovery"><p className="cloneHelp">{t("tk.updateCred")}</p><Button variant="secondary" type="button" onClick={() => onConfigureCredentials(task)}>{t("tk.configCred")}</Button>{onRetryFetch && task.repoId && task.operation.startsWith("fetch") && <Button variant="quiet" type="button" onClick={() => onRetryFetch(task)}>{t("tk.retryFetch")}</Button>}</div>}
                {isSigningFailure(task) && <div className="taskCredentialRecovery"><p className="cloneHelp">{t("tk.signingFailed")}</p>{onOpenSigningSettings && <Button variant="secondary" type="button" onClick={onOpenSigningSettings}>{t("tk.signingSettings")}</Button>}</div>}
                {isFailedPush(task) && <div className="taskCredentialRecovery"><p className="cloneHelp">{task.errorCategory === "pushRejected" ? t("tk.pushRejected") : t("tk.commitSaved")} {t("tk.forceNote")}</p><Button variant="secondary" type="button" onClick={() => onReviewPush(task)}>{t("tk.reviewPush")}</Button></div>}
                {task.status === "waitingForInput" && supportsWorkflowRecovery(task.operation) && <div className="taskCredentialRecovery workflowRecovery">
                  {recovery[task.taskId]?.loading && <p role="status">{t("tk.inspecting")}</p>}
                  {recovery[task.taskId]?.error && <p className="taskCenterError" role="alert"><ErrorMessage error={recovery[task.taskId]?.error} /></p>}
                  {recovery[task.taskId]?.snapshot && <>
                    {recovery[task.taskId]!.snapshot!.conflictedPaths.length > 0 && <Button variant="primary" type="button" onClick={() => onOpenConflictWindow(task)}>{t("tk.openResolver")}</Button>}
                    {recovery[task.taskId]!.snapshot!.conflictedPaths.length > 0 ? <ul className="workflowPathList" aria-label={t("tk.conflictedFiles")}>{recovery[task.taskId]!.snapshot!.conflictedPaths.map((path) => <li key={path} title={path}>{path}</li>)}</ul> : <p className="cloneHelp">{t("tk.noneLeft")}</p>}
                    {recovery[task.taskId]!.snapshot!.omittedConflictedPathCount > 0 && <p className="cloneHelp">{t("tk.andMore", { count: recovery[task.taskId]!.snapshot!.omittedConflictedPathCount })}</p>}
                    <div className="taskCenterActions"><Button variant="quiet" size="compact" type="button" onClick={() => refreshRecoveryPreview(task)}>{t("tk.refreshPreview")}</Button>
                      <Button variant={recovery[task.taskId]!.snapshot!.canContinue ? "primary" : "secondary"} type="button" disabled={!recovery[task.taskId]!.snapshot!.canContinue || actionId === task.taskId} onClick={() => onRecoverWorkflow(task, recovery[task.taskId]!.snapshot!, "continue")}>{t("tk.continue")}</Button>
                      {(task.operation === "cherryPick" || task.operation === "revert" || task.operation === "rebase") && <Button variant="secondary" type="button" disabled={!recovery[task.taskId]!.snapshot!.canSkip || actionId === task.taskId} onClick={() => onRecoverWorkflow(task, recovery[task.taskId]!.snapshot!, "skip")}>{t("tk.skip")}</Button>}
                      {confirmAbortId === task.taskId ? <><span className="cloneHelp">{t("tk.abortQ")}</span><Button variant="danger" type="button" disabled={!recovery[task.taskId]!.snapshot!.canAbort || actionId === task.taskId} onClick={() => { onRecoverWorkflow(task, recovery[task.taskId]!.snapshot!, "abort"); setConfirmAbortId(""); }}>{t("tk.confirmAbort")}</Button><Button variant="quiet" type="button" onClick={() => setConfirmAbortId("")}>{t("tk.keepResolving")}</Button></> : <Button variant="quiet" type="button" disabled={!recovery[task.taskId]!.snapshot!.canAbort || actionId === task.taskId} onClick={() => setConfirmAbortId(task.taskId)}>{t("tk.abort")}</Button>}</div>
                  </>}
                </div>}
                <details className="taskLogs"><summary>{t("tk.logSummary", { count: task.logs.length })}</summary><pre>{[task.message, ...task.logs].filter(Boolean).join("\n") || t("tk.noLog")}</pre><Button variant="quiet" type="button" disabled={task.logs.length === 0} onClick={() => onCopy(task)}>{t("tk.copyLog")}</Button></details>
                {(task.status === "queued" || task.status === "running") && <Button variant="quiet" className="taskCancelButton" type="button" disabled={task.cancelRequested || actionId === task.taskId} onClick={() => onCancel(task.taskId)}>{task.cancelRequested ? t("tk.stopping") : actionId === task.taskId ? t("tk.requesting") : t("tk.cancel")}</Button>}
              </article>
            ))}</section>)}
          </div>
        )}
      </Dialog>
  );
}
