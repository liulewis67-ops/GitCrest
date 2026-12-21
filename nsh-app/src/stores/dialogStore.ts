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
  | { kind: "initRepo" }
  | { kind: "confirmRemoveRepo"; repoId: string; repoName: string }
  | { kind: "confirmSensitiveCommit"; repoId: string; paths: string[] }
  | { kind: "ignoreRule"; repoId: string; path: string }
  | { kind: "discardFile"; repoId: string; path: string }
  | { kind: "quickShelve"; repoId: string; paths: string[] }
  | { kind: "createBranch"; repoId: string; startPoint?: string }
  | { kind: "createTag"; repoId: string; oid: string }
  | { kind: "addWorktree"; repoId: string; branch?: string; fromRemote?: boolean }
  | { kind: "reflog"; repoId: string }
  | { kind: "compare"; repoId: string; base?: string; head?: string }
  | { kind: "submodules"; repoId: string }
  | { kind: "workflow"; repoId: string; action: "merge" | "cherryPick" | "revert"; targetOid: string }
  | { kind: "interactiveRebase"; repoId: string; ontoOid: string }
  | { kind: "reset"; repoId: string; targetOid: string; initialMode?: "soft" | "mixed" | "hard" }
  | { kind: "pull"; repoId: string }
  | { kind: "push"; repoId: string }
  | { kind: "remotes"; repoId: string }
  | { kind: "clone" }
  | { kind: "createStash"; repoId: string; paths?: string[] }
  | { kind: "shortcuts" }
  | null;

export const activeDialog = signal<ActiveDialog>(null);
export const notices = signal<ToastNotice[]>([]);

let nextNoticeSeq = 1;

export function openDialog(dialog: NonNullable<ActiveDialog>) {
  activeDialog.set(dialog);
}

export function closeDialog() {
  activeDialog.set(null);
}

export function pushNotice(tone: NoticeTone, title: string, detail?: string): string {
  const id = `notice-${nextNoticeSeq++}`;
  const next = [{ id, tone, title, detail }, ...notices()].slice(0, 6);
  notices.set(next);
  return id;
}

export function dismissNotice(id: string) {
  notices.set(notices().filter((item) => item.id !== id));
}

export function clearNotices() {
  notices.set([]);
}
