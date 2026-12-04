import { useMemo, useState } from "react";
import type { GitCrestApiClient, StatusSnapshotResponse, TaskSnapshotResponse } from "../../../api/client";
import { useI18n } from "../../../shared/i18n";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { Button } from "../../../shared/ui/Button";
import { Dialog, DialogFooter, DialogHeader } from "../../../shared/ui/Dialog";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";

type StatusFile = StatusSnapshotResponse["files"][number];

function stashableFiles(files: StatusFile[]): StatusFile[] {
  return files.filter((file) => file.kind !== "ignored" && file.kind !== "conflicted");
}

function initialSelection(files: StatusFile[], initialPaths?: string[]): Set<string> {
  const available = new Set(files.map((file) => file.path));
  if (initialPaths && initialPaths.length > 0) {
    const matched = initialPaths.filter((path) => available.has(path));
    if (matched.length > 0) return new Set(matched);
  }
  const tracked = files.filter((file) => file.kind !== "untracked").map((file) => file.path);
  return new Set(tracked.length > 0 ? tracked : files.map((file) => file.path));
}

export function CreateStashDialog({
  api,
  repoId,
  files,
  initialPaths,
  disabled,
  onClose,
  onTaskStarted,
}: {
  api: GitCrestApiClient;
  repoId: string;
  files: StatusFile[];
  initialPaths?: string[];
  disabled?: boolean;
  onClose: () => void;
  onTaskStarted: (task: TaskSnapshotResponse) => void;
}) {
  const { t } = useI18n();
  const candidates = useMemo(() => stashableFiles(files), [files]);
  const [selected, setSelected] = useState<Set<string>>(() => initialSelection(candidates, initialPaths));
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DisplayError>("");

  const selectedFiles = useMemo(
    () => candidates.filter((file) => selected.has(file.path)),
    [candidates, selected],
  );
  const hasSelectedUntracked = selectedFiles.some((file) => file.kind === "untracked");
  const canSubmit = !busy && !disabled && selectedFiles.length > 0;

  function togglePath(path: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (error) setError("");
  }

  async function handleSubmit() {
    if (selectedFiles.length === 0) {
      setError(t("stash.needFile"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const task = await api.createStash(repoId, {
        message: message.trim() || undefined,
        includeUntracked: hasSelectedUntracked,
        paths: selectedFiles.map((file) => file.path),
      });
      onTaskStarted(task);
      onClose();
    } catch (reason) {
      setError(describeApiError(reason, t("stash.createFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      className="cloneDialog stashCreateDialog"
      role="dialog"
      aria-labelledby="stash-create-title"
      onClose={onClose}
      busy={busy}
      closeLabel={t("common.close")}
    >
      <DialogHeader>
        <div><h2 id="stash-create-title">{t("stash.dialogCreate")}</h2></div>
      </DialogHeader>
      <div className="workflowDialogBody">
        <label className="shelfField">
          <span>{t("stash.messageLabel")}</span>
          <input
            type="text"
            value={message}
            disabled={busy || disabled}
            placeholder={t("stash.messagePlaceholder")}
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
        <div className="stashPickerHeader">
          <span>{t("stash.selectFiles", { selected: selectedFiles.length, total: candidates.length })}</span>
          <span className="stashPickerActions">
            <button
              type="button"
              className="textButton"
              disabled={busy || disabled || candidates.length === 0 || selectedFiles.length === candidates.length}
              onClick={() => setSelected(new Set(candidates.map((file) => file.path)))}
            >
              {t("stash.selectAll")}
            </button>
            <button
              type="button"
              className="textButton"
              disabled={busy || disabled || selectedFiles.length === 0}
              onClick={() => setSelected(new Set())}
            >
              {t("stash.selectNone")}
            </button>
          </span>
        </div>
        {candidates.length === 0 ? (
          <p className="cloneHelp">{t("stash.noStashableFiles")}</p>
        ) : (
          <div className="shelfFilePicker" role="group" aria-label={t("stash.selectFiles", { selected: selectedFiles.length, total: candidates.length })}>
            {candidates.map((file) => (
              <label className="stashFileOption" key={file.path}>
                <input
                  type="checkbox"
                  checked={selected.has(file.path)}
                  disabled={busy || disabled}
                  onChange={() => togglePath(file.path)}
                />
                <span className="stashFilePath" title={file.path}>{file.path}</span>
                {file.kind === "untracked" && <span className="changeTreeTag">{t("stash.untracked")}</span>}
              </label>
            ))}
          </div>
        )}
        <p className="cloneHelp">{t("stash.createNote")}</p>
        {disabled && <p className="cloneHelp" role="note">{t("stash.busyNote")}</p>}
        {error && <p className="taskCenterError" role="alert"><ErrorMessage error={error} /></p>}
        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
          <Button variant="primary" type="button" disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {busy ? t("stash.working") : t("stash.doCreate")}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
