// 5. Dialog & Toast Store — repository-scoped modal dialogs and lightweight notification queue.

import { signal } from "nsh";

export type NoticeTone = "info" | "success" | "warning" | "error";

export interface ToastNotice {
  id: string;
  tone: NoticeTone;
  title: string;
  detail?: string;
}

export type ActiveDialog =
  | { kind: "openRepo" }
  | { kind: "confirmRemoveRepo"; repoId: string; repoName: string }
  | { kind: "ignoreRule"; repoId: string; path: string }
  | { kind: "discardFile"; repoId: string; path: string }
  | { kind: "quickShelve"; repoId: string; paths: string[] }
  | { kind: "createBranch"; repoId: string; startPoint?: string }
  | { kind: "renameBranch"; repoId: string; currentName: string }
  | { kind: "createTag"; repoId: string; oid: string }
  | { kind: "addWorktree"; repoId: string; branch?: string; fromRemote?: boolean }
  | { kind: "removeWorktree"; repoId: string; path: string; branch?: string; isDirty?: boolean }
  | { kind: "reflog"; repoId: string }
  | { kind: "compare"; repoId: string; base?: string; head?: string }
  | { kind: "submodules"; repoId: string }
  | { kind: "workflow"; repoId: string; action: "merge" | "cherryPick" | "revert"; targetOid: string }
  | {
      kind: "interactiveRebase";
      repoId: string;
      ontoOid: string;
      initialAction?: {
        targetOid: string;
        action: "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";
      };
    }
  | { kind: "reset"; repoId: string; targetOid: string; initialMode?: "soft" | "mixed" | "hard" }
  | { kind: "pull"; repoId: string }
  | { kind: "push"; repoId: string; initialForceWithLease?: boolean }
  | { kind: "remotes"; repoId: string }
  | { kind: "clone"; initialUrl?: string; targetPath?: string }
  | { kind: "createStash"; repoId: string; paths?: string[]; onCreated?: () => void }
  | {
      kind: "stashRestore";
      repoId: string;
      oid: string;
      index: number;
      message: string;
      onRestored?: () => void;
    }
  | {
      kind: "confirmAction";
      title: string;
      subtitle?: string;
      detail?: string;
      targets?: string[];
      confirmLabel: string;
      danger?: boolean;
      onConfirm: () => Promise<void> | void;
    }
  | {
      kind: "patchPreview";
      title: string;
      subtitle?: string;
      paths: string[];
      warning?: string;
      patch: string;
    }
  | {
      kind: "pipelineImport";
      repoId: string;
      onImported?: () => void;
    }
  | { kind: "quickGuide" }
  | { kind: "shortcuts" }
  | null;

export const activeDialog = signal<ActiveDialog>(null);
export const notices = signal<ToastNotice[]>([]);

let nextNoticeSeq = 1;
let dialogCloseLockCount = 0;
const noticeTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function isDialogCloseLocked(): boolean {
  return dialogCloseLockCount > 0;
}

export function registerDialogCloseLock(): () => void {
  dialogCloseLockCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    dialogCloseLockCount = Math.max(0, dialogCloseLockCount - 1);
  };
}

export function openDialog(dialog: NonNullable<ActiveDialog>) {
  activeDialog.set(dialog);
}

export function closeDialog() {
  activeDialog.set(null);
}

export function requestCloseDialog(): boolean {
  if (isDialogCloseLocked()) return false;
  closeDialog();
  return true;
}

export function pushNotice(
  tone: NoticeTone,
  title: string,
  detail?: string,
  durationMs?: number,
): string {
  const current = notices();
  // Repeated clicks should extend the existing feedback without moving the stack.
  const duplicate = durationMs !== 0 &&
    current.find((n) => n.tone === tone && n.title === title && n.detail === detail);
  if (duplicate) {
    scheduleDismissal(duplicate.id, tone, durationMs);
    return duplicate.id;
  }
  const id = `notice-${nextNoticeSeq++}`;
  const next = [{ id, tone, title, detail }, ...current];
  if (next.length > 6) stopTimer(next.pop()!.id);
  notices.set(next);
  scheduleDismissal(id, tone, durationMs);
  return id;
}

/** Replace pending feedback in its current slot, without replaying its entrance. */
export function updateNotice(id: string, tone: NoticeTone, title: string, detail?: string, durationMs?: number) {
  const current = notices();
  const index = current.findIndex((notice) => notice.id === id);
  if (index < 0) {
    if (tone === "error" || tone === "warning") pushNotice(tone, title, detail);
    return;
  }
  const next = [...current];
  next[index] = { id, tone, title, detail };
  notices.set(next);
  scheduleDismissal(id, tone, durationMs);
}

function scheduleDismissal(id: string, tone: NoticeTone, durationMs?: number) {
  stopTimer(id);
  const ms = durationMs ?? (tone === "error" || tone === "warning" ? 6000 : 2400);
  if (ms > 0) {
    noticeTimers.set(id, setTimeout(() => dismissNotice(id), ms));
  }
}

function stopTimer(id: string) {
  const handle = noticeTimers.get(id);
  if (handle !== undefined) {
    clearTimeout(handle);
    noticeTimers.delete(id);
  }
}

export function dismissNotice(id: string) {
  stopTimer(id);
  const current = notices();
  if (current.some((item) => item.id === id)) notices.set(current.filter((item) => item.id !== id));
}

export function clearNotices() {
  for (const handle of noticeTimers.values()) {
    clearTimeout(handle);
  }
  noticeTimers.clear();
  notices.set([]);
}
