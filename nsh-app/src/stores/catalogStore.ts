// 2. Catalog Store — persisted repository catalog, open tabs, and active repository selection.

import { computed, signal } from "nsh";
import { GitCrest, type RepositoryDto } from "../api/native";
import { formatCoreError, uiText } from "../domain/i18n";
import { pushNotice } from "./dialogStore";
import { disposeRepoScope, getOrCreateRepoScope } from "./repoWorkspaceStore";
import { setActivePage } from "./shellStore";

export const repositories = signal<RepositoryDto[]>([]);
export const openRepoIds = signal<string[]>([]);
export const activeRepoId = signal<string>("");
export const catalogLoading = signal(false);

export const activeRepository = computed(() => {
  const id = activeRepoId();
  return repositories().find((r) => r.repoId === id) ?? null;
});

export const openRepositories = computed(() => {
  const byId = new Map(repositories().map((r) => [r.repoId, r]));
  return openRepoIds()
    .map((id) => byId.get(id))
    .filter((repo): repo is RepositoryDto => Boolean(repo));
});

export const sortedRecentRepositories = computed(() =>
  [...repositories()].sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
    return b.lastAccessedAt - a.lastAccessedAt;
  }),
);

export async function refreshCatalog(): Promise<RepositoryDto[]> {
  catalogLoading.set(true);
  try {
    const list = await GitCrest.listRepositories();
    repositories.set(list);
    return list;
  } catch (err) {
    pushNotice("error", formatCoreError(err));
    return repositories();
  } finally {
    catalogLoading.set(false);
  }
}

const openingPaths = new Set<string>();

export function isOpeningRepository(): boolean {
  return openingPaths.size > 0;
}

export async function openRepository(path: string): Promise<string | null> {
  const trimmed = path.trim();
  if (!trimmed || openingPaths.has(trimmed)) return null;
  openingPaths.add(trimmed);
  catalogLoading.set(true);
  try {
    const state = await GitCrest.openRepo(trimmed);
    const repoId = state.repoId;
    if (!openRepoIds().includes(repoId)) {
      openRepoIds.set([...openRepoIds(), repoId]);
    }
    activeRepoId.set(repoId);
    const scope = getOrCreateRepoScope(repoId);
    scope.statusSummary.set(GitCrest.statusSummary(repoId));
    scope.syncViewport();
    setActivePage("workspace");

    // Hydrate catalog metadata, branches, and first file diff asynchronously without blocking page switch.
    void refreshCatalog();
    void scope.refreshBranches();
    const firstFile = scope.visibleStatusRows().find((r) => r.kind === "file");
    if (firstFile) {
      const openScope = firstFile.staged && !firstFile.unstaged ? "index" : "workingTree";
      void scope.openFileDiff(firstFile.path, openScope);
    }

    const displayName = trimmed.split(/[\\/]/).filter(Boolean).pop() || trimmed;
    pushNotice("success", uiText(`已打开 ${displayName}`, `Opened ${displayName}`));
    return repoId;
  } catch (err) {
    pushNotice("error", formatCoreError(err));
    return null;
  } finally {
    openingPaths.delete(trimmed);
    catalogLoading.set(false);
  }
}

export async function initializeRepository(path: string): Promise<string | null> {
  const trimmed = path.trim();
  if (!trimmed) return null;
  try {
    const repo = await GitCrest.initializeRepo(trimmed);
    await refreshCatalog();
    return await openRepository(repo.path);
  } catch (err) {
    pushNotice("error", formatCoreError(err));
    return null;
  }
}

export function activateRepoTab(repoId: string) {
  if (!repoId) return;
  if (!openRepoIds().includes(repoId)) {
    openRepoIds.set([...openRepoIds(), repoId]);
  }
  activeRepoId.set(repoId);
  const scope = getOrCreateRepoScope(repoId);
  scope.syncViewport();
  setActivePage("workspace");
}

export function closeRepoTab(repoId: string) {
  const remaining = openRepoIds().filter((id) => id !== repoId);
  openRepoIds.set(remaining);
  disposeRepoScope(repoId);
  if (activeRepoId() === repoId) {
    const nextId = remaining[remaining.length - 1] ?? "";
    activeRepoId.set(nextId);
    if (!nextId) {
      setActivePage("welcome");
    }
  }
}

export async function toggleRepositoryFavorite(repoId: string) {
  const current = repositories().find((r) => r.repoId === repoId);
  if (!current) return;
  try {
    await GitCrest.setRepoFavorite(repoId, !current.isFavorite);
    await refreshCatalog();
  } catch (err) {
    pushNotice("error", formatCoreError(err));
  }
}

export async function removeRepositoryFromCatalog(repoId: string) {
  try {
    await GitCrest.removeRepo(repoId);
    closeRepoTab(repoId);
    await refreshCatalog();
  } catch (err) {
    pushNotice("error", formatCoreError(err));
  }
}
