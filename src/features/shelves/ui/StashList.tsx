import { MetaList } from "../../../shared/ui/MetaList";
import { Icon as UiIcon } from "../../../shared/ui/Icon";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { useEffect, useState } from "react";
import type { GitCrestApiClient, StashEntryResponse, StashImportedResponse, StatusSnapshotResponse, TaskSnapshotResponse } from "../../../api/client";
import { useI18n } from "../../../shared/i18n";
import { MenuButton } from "../../../shared/ui/MenuButton";
import { CreateStashDialog } from "./CreateStashDialog";
import { StashActionDialog, type StashAction } from "./StashActionDialog";

type StashFile = { path: string; oid: string; untracked: boolean; additions: number | null; deletions: number | null };

function errorMessage(error: unknown, fallback: string) {
  return describeApiError(error, fallback);
}

function formatDate(ms: number) {
  return ms > 0 ? new Date(ms).toLocaleString() : "";
}

export function StashList({ api, repoId, refreshKey, statusSnapshot, disabled = false, selectedFile, onOpenFile, onCloseFile, onTaskStarted }: {
  api: GitCrestApiClient;
  repoId: string;
  refreshKey: number;
  statusSnapshot?: StatusSnapshotResponse;
  /** Git operations cannot start now, so stash changes are unavailable. */
  disabled?: boolean;
  /** Apply or pop started as a background task. */
  onTaskStarted?: (task: TaskSnapshotResponse) => void;
  selectedFile?: { path: string; commitOid: string };
  /** Shows one file of a stash commit in the read-only diff. */
  onOpenFile: (path: string, oid: string) => void;
  onCloseFile?: () => void;
}) {
  const { t } = useI18n();
  const [stashes, setStashes] = useState<StashEntryResponse[]>();
  const [error, setError] = useState<DisplayError>("");
  const [openEntry, setOpenEntry] = useState<{ oid: string; index: number }>();
  const [files, setFiles] = useState<StashFile[]>();
  const [filesError, setFilesError] = useState<DisplayError>("");
  const [attempt, setAttempt] = useState(0);
  const [imported, setImported] = useState<StashImportedResponse>();
  const [action, setAction] = useState<{ kind: StashAction; stash: StashEntryResponse }>();
  const [createOpen, setCreateOpen] = useState(false);
  const openStash = stashes?.find((stash) => stash.oid === openEntry?.oid && stash.index === openEntry.index);
  const stashableCount = (statusSnapshot?.files ?? []).filter((file) => file.kind !== "ignored" && file.kind !== "conflicted").length;
  const openOid = openStash?.oid;
  const untrackedOid = openStash?.untrackedOid;

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api.withSignal(controller.signal).getRepositoryStashes(repoId)
      .then((list) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(list.stashes)) throw new Error(t("stash.loadFailed"));
        setStashes(list.stashes);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorMessage(reason, t("stash.loadFailed")));
      });
    return () => controller.abort();
  }, [api, repoId, refreshKey, statusSnapshot, attempt]);

  useEffect(() => {
    if (openEntry && !openStash) {
      setOpenEntry(undefined);
      onCloseFile?.();
    }
  }, [openEntry, openStash]);

  useEffect(() => {
    setFiles(undefined);
    setFilesError("");
    if (!openOid) return;
    const controller = new AbortController();
    const request = api.withSignal(controller.signal);
    const oids = untrackedOid ? [openOid, untrackedOid] : [openOid];
    void Promise.all(oids.map((oid) => request.getRepositoryCommit(repoId, oid))).then((parts) => {
      if (controller.signal.aborted) return;
      setFiles(parts.flatMap((detail) => detail.files.map((file) => ({
        path: file.path,
        oid: detail.oid,
        untracked: detail.oid === untrackedOid,
        additions: file.additions,
        deletions: file.deletions,
      }))));
    }).catch((reason) => {
      if (!controller.signal.aborted) setFilesError(errorMessage(reason, t("stash.filesFailed")));
    });
    return () => controller.abort();
  }, [api, repoId, openOid, untrackedOid, openEntry?.index]);

  return <section className="stashList" aria-label={t("stash.title")}>
    <p className="panelScopeHint">{t("cp.stashHint")}</p>
    <button className="shelfCreateButton" type="button" disabled={disabled || stashableCount === 0} title={stashableCount === 0 ? t("stash.noStashableFiles") : undefined} onClick={() => setCreateOpen(true)}>
      <span aria-hidden="true"><UiIcon name="plus" /></span> {t("stash.create")}
    </button>
    {imported && (imported.dropStatus === "failed"
      ? <p className="shelfInlineError" role="alert">{t("stash.importDropFailed", { name: imported.name })}</p>
      : <p className="cloneHelp" role="status">{t("stash.imported", { name: imported.name })}</p>)}
    {!stashes && !error && <p className="navEmpty" role="status">{t("stash.loading")}</p>}
    {error && <div className="shelfInlineError" role="alert">
      {stashes && <p>{t("stash.stale")}</p>}
      <span><ErrorMessage error={error} /></span> <button type="button" className="textButton" onClick={() => setAttempt((value) => value + 1)}>{t("stash.retry")}</button>
    </div>}
    {!error && stashes?.length === 0 && <EmptyState actionLabel={stashableCount > 0 ? t("stash.create") : undefined} onAction={stashableCount > 0 ? () => setCreateOpen(true) : undefined} actionDisabled={disabled}>{t("stash.empty")}</EmptyState>}
    {stashes?.map((stash) => {
      const open = openStash === stash;
      return <div className={`shelfListItem${open ? " active" : ""}`} key={`${stash.oid}:${stash.index}`}>
        <button className="shelfSelectButton" type="button" aria-expanded={open} aria-label={t("stash.showFiles", { name: stash.message })} onClick={() => {
          setOpenEntry(open ? undefined : { oid: stash.oid, index: stash.index });
          setFiles(undefined);
          setFilesError("");
          onCloseFile?.();
        }}>
          <span className="shelfItemName" title={stash.message}>{stash.message || `stash@{${stash.index}}`}</span>
          <MetaList className="shelfItemMeta" items={[`stash@{${stash.index}}`, stash.branch, stash.untrackedOid && t("stash.hasUntracked"), formatDate(stash.createdAtMs)]} />
        </button>
        <MenuButton
          className="quietButton compact iconButton"
          label={t("stash.actionsFor", { name: stash.message || `stash@{${stash.index}}` })}
          title={t("stash.actions")}
          menuLabel={t("stash.actionsFor", { name: stash.message || `stash@{${stash.index}}` })}
          disabled={disabled}
          items={[
            { id: "apply", label: t("stash.apply"), onSelect: () => setAction({ kind: "apply", stash }) },
            { id: "pop", label: t("stash.pop"), onSelect: () => setAction({ kind: "pop", stash }) },
            { id: "import", label: t("stash.import"), separatorBefore: true, onSelect: () => setAction({ kind: "import", stash }) },
            { id: "drop", label: t("stash.drop"), danger: true, separatorBefore: true, onSelect: () => setAction({ kind: "drop", stash }) },
          ]}
        ><span aria-hidden="true"><UiIcon name="more" /></span></MenuButton>
        {open && <div className="shelfDetail" role="region" aria-label={t("stash.filesAria", { name: stash.message })}>
          {!files && !filesError && <p role="status" className="cloneHelp">{t("stash.loadingFiles")}</p>}
          {filesError && <p role="alert" className="shelfInlineError"><ErrorMessage error={filesError} /></p>}
          {files?.length === 0 && <p className="cloneHelp">{t("stash.noFiles")}</p>}
          {files?.map((file) => {
            const selected = selectedFile?.commitOid === file.oid && selectedFile.path === file.path;
            return <button className={`commitDetailFile${selected ? " selected" : ""}`} type="button" key={`${file.oid}:${file.path}`} title={file.path} aria-pressed={selected} aria-label={t("cd.openDiffFor", { path: file.path })} onClick={() => onOpenFile(file.path, file.oid)}>
              <span title={file.path}>{file.path}</span>
              <small>{file.untracked ? t("stash.untracked") : file.additions === null || file.deletions === null ? t("cd.binary") : `+${file.additions} −${file.deletions}`}</small>
            </button>;
          })}
        </div>}
      </div>;
    })}
    {action && <StashActionDialog
      api={api}
      repoId={repoId}
      stash={action.stash}
      action={action.kind}
      disabled={disabled}
      onClose={() => setAction(undefined)}
      onTaskStarted={(task) => { setAction(undefined); onTaskStarted?.(task); }}
      onChanged={(result) => {
        setAction(undefined);
        setImported(result);
        setAttempt((value) => value + 1);
      }}
    />}
    {createOpen && <CreateStashDialog
      api={api}
      repoId={repoId}
      files={statusSnapshot?.files ?? []}
      disabled={disabled}
      onClose={() => setCreateOpen(false)}
      onTaskStarted={(task) => { setCreateOpen(false); onTaskStarted?.(task); }}
    />}
  </section>;
}
