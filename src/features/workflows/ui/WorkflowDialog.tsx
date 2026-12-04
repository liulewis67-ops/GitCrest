import { MetaList } from "../../../shared/ui/MetaList";
import { Button } from "../../../shared/ui/Button";
import { Dialog, DialogHeader, DialogFooter } from "../../../shared/ui/Dialog";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { useI18n } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { type GitCrestApiClient, type WorkflowPreflightResponse } from "../../../api/client";
import type { WorkflowHeadIdentity } from "../model/use-workflow-dialog-session";
import type { WorkflowAction } from "../model/workflow-action";

function headIdentitiesMatch(
  expected: WorkflowHeadIdentity | undefined,
  actual: WorkflowHeadIdentity | undefined,
): boolean {
  if (!expected || !actual) return true;
  if (expected.kind !== actual.kind) return false;
  if (expected.kind === "branch" && actual.kind === "branch") {
    return expected.fullRef === actual.fullRef;
  }
  return true;
}

export function WorkflowDialog({ api, repoId, targetOid, action, targetLabel, expectedHeadIdentity, expectedHeadOid, autoStart = false, onCompareParent, onClose, onStarted }: {
  api: GitCrestApiClient;
  repoId: string;
  targetOid: string;
  action: WorkflowAction;
  /** Human name of the target, such as a branch; shown instead of the generic "commit". */
  targetLabel?: string;
  /** Branch or detached identity captured when the user triggered the action. */
  expectedHeadIdentity?: WorkflowHeadIdentity;
  /** HEAD OID captured when the user triggered the action. */
  expectedHeadOid?: string;
  /** Execute after a clean preflight; only show review for exceptions. */
  autoStart?: boolean;
  /** Opens a comparison between a chosen merge parent and the merge commit. */
  onCompareParent?: (parentOid: string, targetOid: string) => void;
  onClose: () => void;
  onStarted: (task: Awaited<ReturnType<GitCrestApiClient["startRepositoryWorkflow"]>>) => void;
}) {
  const { t } = useI18n();
  const labels: Record<WorkflowAction, string> = { merge: t("wf.merge"), cherryPick: t("wf.cherryPick"), revert: t("wf.revert") };
  const startLabels: Record<WorkflowAction, string> = { merge: t("wf.startMerge"), cherryPick: t("wf.startCherryPick"), revert: t("wf.startRevert") };
  const [state, setState] = useState<{ key: string; loading: boolean; snapshot?: WorkflowPreflightResponse; error?: DisplayError }>({ key: "", loading: false });
  const [busy, setBusy] = useState(false);
  const [noFastForward, setNoFastForward] = useState(false);
  const [mainline, setMainline] = useState<number>();

  const [error, setError] = useState<DisplayError>("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [identityAcknowledged, setIdentityAcknowledged] = useState(false);
  const key = `${repoId}:${action}:${targetOid}`;
  const [showReview, setShowReview] = useState(!autoStart);
  const autoAttempts = useRef(new Set<string>());
  const callbacks = useRef({ onClose, onStarted });
  callbacks.current = { onClose, onStarted };

  useEffect(() => {
    setIdentityAcknowledged(false);
    setMainline(undefined);
  }, [key, expectedHeadIdentity, expectedHeadOid]);

  useEffect(() => {
    const controller = new AbortController();
    setState({ key, loading: true });
    setBusy(false);
    setError("");
    setShowReview(!autoStart || autoAttempts.current.has(key));
    void api.withSignal(controller.signal).preflightRepositoryWorkflow(repoId, action, targetOid).then(async (snapshot) => {
      if (controller.signal.aborted) return;
      setState({ key, loading: false, snapshot });
      const identityChanged = !identityAcknowledged && (
        !headIdentitiesMatch(expectedHeadIdentity, snapshot.headIdentity)
        || (Boolean(expectedHeadOid) && snapshot.headOid !== expectedHeadOid)
      );
      if (!autoStart || autoAttempts.current.has(key)) return;
      autoAttempts.current.add(key);
      if (identityChanged) {
        setShowReview(true);
        return;
      }
      if (snapshot.mergeKind === "upToDate" && !snapshot.operationInProgress && snapshot.conflictedPaths.length === 0 && !snapshot.omittedConflictedPathCount) {
        callbacks.current.onClose();
        return;
      }
      if (!snapshot.canStart || !snapshot.headOid || !snapshot.isClean || snapshot.operationInProgress
        || snapshot.requiresMainline
        || snapshot.conflictedPaths.length > 0 || snapshot.omittedConflictedPathCount > 0) {
        setShowReview(true);
        return;
      }
      setBusy(true);
      try {
        const task = await api.startRepositoryWorkflow(repoId, {
          action,
          targetOid,
          expectedHeadOid: snapshot.headOid,
          ...(snapshot.headIdentity ? { expectedHeadIdentity: snapshot.headIdentity } : {}),
        });
        if (!controller.signal.aborted) callbacks.current.onStarted(task);
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(describeApiError(reason, t("wf.startFailed")));
          setShowReview(true);
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }).catch((reason: unknown) => {
      const message = describeApiError(reason, t("wf.inspectFailed"));
      if (!controller.signal.aborted) {
        autoAttempts.current.add(key);
        setState({ key, loading: false, error: message });
        setShowReview(true);
      }
    });
    return () => controller.abort();
  }, [api, repoId, action, targetOid, key, refreshKey, autoStart, expectedHeadIdentity, expectedHeadOid, identityAcknowledged]);

  const snapshot = state.key === key ? state.snapshot : undefined;
  const identityMismatch = Boolean(snapshot && !identityAcknowledged && (
    !headIdentitiesMatch(expectedHeadIdentity, snapshot.headIdentity)
    || (Boolean(expectedHeadOid) && snapshot.headOid !== expectedHeadOid)
  ));

  const mainlineMissing = Boolean(snapshot?.requiresMainline && (!mainline || mainline < 1 || mainline > snapshot.targetParentCount));

  async function confirm() {
    if (!snapshot?.canStart || !snapshot.headOid || busy || identityMismatch || mainlineMissing) return;
    setBusy(true);
    setError("");
    try {
      onStarted(await api.startRepositoryWorkflow(repoId, {
        action,
        targetOid,
        expectedHeadOid: snapshot.headOid,
        ...(snapshot.headIdentity ? { expectedHeadIdentity: snapshot.headIdentity } : {}),
        ...(action === "merge" && noFastForward ? { noFastForward: true } : {}),
        ...(snapshot.requiresMainline && mainline ? { mainline } : {}),
      }));
    } catch (reason) {
      setError(describeApiError(reason, t("wf.startFailed")));
    } finally {
      setBusy(false);
    }
  }

  const workingBranchLabel = snapshot?.currentBranch
    ?? (snapshot?.headIdentity?.kind === "detached"
      ? t("rb.detached")
      : snapshot?.headOid ? snapshot.headOid.slice(0, 12) : t("wf.unborn"));

  if (autoStart && (!showReview || state.key !== key)) return null;
  return <Dialog className="taskCenter workflowDialog" role="dialog" aria-labelledby="workflow-dialog-title" onClose={onClose} busy={busy} closeLabel={t("wf.close")}>
      <DialogHeader className="taskCenterHeader"><div><h2 id="workflow-dialog-title">{t("wf.title", { action: labels[action], target: targetLabel ?? t("wf.commitWord") })}</h2></div></DialogHeader>
      <div className="workflowDialogBody">
        <div className="repositoryFact"><span>{targetLabel ? t("wf.targetBranch") : t("wf.targetCommit")}</span><strong className="monoText" title={targetOid}><MetaList items={[targetLabel, targetOid.slice(0, 12)]} /></strong></div>
        {state.key !== key || state.loading ? <p role="status">{t("wf.checking")}</p> : state.error && <p className="taskCenterError" role="alert"><ErrorMessage error={state.error} /></p>}
        {snapshot && <>
          <div className="repositoryFact"><span>{t("wf.workingBranch")}</span><strong>{workingBranchLabel}</strong></div>
          <div className="repositoryFact"><span>{t("wf.subject")}</span><strong>{snapshot.targetSubject || t("push.noSubject")}</strong></div>
          <div className="repositoryFact"><span>{t("wf.head")}</span><strong className="monoText">{snapshot.headOid?.slice(0, 12) || t("wf.unborn")}</strong></div>
          {action === "revert" && snapshot.canStart && !identityMismatch && <p className="cloneHelp">{t("wf.revertNote")}</p>}
          {identityMismatch && <p className="taskCenterError" role="alert">{t("wf.identityChanged")}</p>}
          {snapshot.requiresMainline && (
            <fieldset className="workflowMainlineGroup" disabled={busy}>
              <legend>{t("wf.mainlineLabel")}</legend>
              <p className="cloneHelp">{t(action === "revert" ? "wf.mainlineRevertHelp" : "wf.mainlineCherryPickHelp")}</p>
              <div className="workflowMainlineOptions">
                {(snapshot.targetParents ?? []).map((parent, idx) => {
                  const index = idx + 1;
                  return (
                    <div className="workflowMainlineOption" key={parent.oid}>
                      <label className="rebaseConfirm">
                        <input
                          type="radio"
                          name="workflow-mainline"
                          value={index}
                          checked={mainline === index}
                          onChange={() => setMainline(index)}
                        />
                        <span>
                          <strong>{t("wf.mainlineParent", { index })}</strong>{" "}
                          <span className="monoText">{parent.oid.slice(0, 8)}</span>{" "}
                          <span>{parent.subject || t("push.noSubject")}</span>
                        </span>
                      </label>
                      {onCompareParent && (
                        <Button
                          variant="quiet"
                          size="compact"
                          type="button"
                          disabled={busy}
                          onClick={() => onCompareParent(parent.oid, snapshot.targetOid)}
                        >
                          {t("wf.mainlinePreviewDiff")}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}
          {snapshot.mergeKind === "upToDate" && <p className="cloneHelp" role="status">{t("wf.upToDate")}</p>}
          {snapshot.mergeKind === "fastForward" && <><p className="cloneHelp" role="status">{noFastForward ? t("wf.mergeCommitWill", { count: snapshot.incomingCommitCount }) : t("wf.fastForward", { count: snapshot.incomingCommitCount })}</p>
            <label className="rebaseConfirm"><input type="checkbox" checked={noFastForward} disabled={busy} onChange={(event) => setNoFastForward(event.target.checked)} />{t("wf.alwaysMergeCommit")}</label></>}
          {snapshot.mergeKind === "mergeCommit" && <p className="cloneHelp" role="status">{t("wf.mergeCombine", { count: snapshot.incomingCommitCount })}</p>}
          {snapshot.operationInProgress && <p className="taskCenterError" role="alert">{t("wf.opInProgress", { op: snapshot.operationInProgress })}</p>}
          {action === "merge" && snapshot.canStart && <p className="cloneHelp">{t("wf.mergeKeepLocal")}</p>}
          {!snapshot.isClean && (action !== "merge" || snapshot.canStart) && <p className="cloneHelp">{t(action === "merge" ? "wf.mergeDirty" : "wf.dirty", { count: snapshot.dirtyPaths.length + snapshot.omittedDirtyPathCount })}</p>}
          {!snapshot.isClean && snapshot.dirtyPaths.length > 0 && <ul className="workflowPathList" aria-label={t("wf.uncommitted")}>{snapshot.dirtyPaths.slice(0, 8).map((path) => <li key={path} title={path}>{path}</li>)}{snapshot.dirtyPaths.length > 8 && <li>{t("wf.andMore", { count: snapshot.dirtyPaths.length - 8 + snapshot.omittedDirtyPathCount })}</li>}</ul>}
          {snapshot.conflictedPaths.length > 0 && <ul className="workflowPathList">{snapshot.conflictedPaths.map((path) => <li key={path} title={path}>{path}</li>)}</ul>}
          {!snapshot.canStart && !snapshot.operationInProgress && !snapshot.requiresMainline && snapshot.isClean && snapshot.mergeKind !== "upToDate" && <p className="cloneHelp">{t("wf.notAvailable")}</p>}
        </>}
        {error && <p className="taskCenterError" role="alert"><ErrorMessage error={error} /></p>}

      </div>
      <DialogFooter className="taskCenterActions"><Button variant="secondary" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button><Button variant="quiet" size="compact" type="button" disabled={busy || state.loading} onClick={() => { setError(""); setIdentityAcknowledged(true); setRefreshKey((current) => current + 1); }}>{t("wf.refresh")}</Button><Button variant="primary" type="button" disabled={!snapshot?.canStart || !snapshot.headOid || busy || identityMismatch || mainlineMissing} onClick={() => void confirm()}>{busy ? t("wf.starting") : startLabels[action]}</Button></DialogFooter>
    </Dialog>;
}
