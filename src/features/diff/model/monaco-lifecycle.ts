export type MonacoDisposeReason = "unmount" | "offscreen" | "budget";

interface ActiveMonacoResource {
  id: number;
  kind: "fileDiff" | "hunkDiff";
  estimatedBytes: number;
  modelCount: number;
}

export interface MonacoLifecycleStats {
  activeEditors: number;
  activeModels: number;
  estimatedBytes: number;
  totalCreated: number;
  totalDisposed: number;
  disposedByReason: Record<MonacoDisposeReason, number>;
  savedViewStates: number;
}

const MAX_SAVED_VIEW_STATES = 64;

let nextResourceId = 1;
const activeResources = new Map<number, ActiveMonacoResource>();
let totalCreated = 0;
let totalDisposed = 0;
const disposedByReason: Record<MonacoDisposeReason, number> = {
  unmount: 0,
  offscreen: 0,
  budget: 0,
};
const savedViewStates = new Map<string, unknown>();

export function registerReadOnlyMonacoEditor(
  kind: "fileDiff" | "hunkDiff",
  originalText: string,
  modifiedText: string,
): number {
  const id = nextResourceId++;
  const estimatedBytes = (originalText.length + modifiedText.length) * 2;
  activeResources.set(id, { id, kind, estimatedBytes, modelCount: 2 });
  totalCreated += 1;
  return id;
}

export function unregisterReadOnlyMonacoEditor(
  id: number | null,
  reason: MonacoDisposeReason = "unmount",
): void {
  if (id === null) return;
  if (!activeResources.delete(id)) return;
  totalDisposed += 1;
  disposedByReason[reason] += 1;
}

export function saveReadOnlyMonacoViewState(key: string | undefined, state: unknown): void {
  if (!key || state === null || state === undefined) return;
  if (savedViewStates.has(key)) savedViewStates.delete(key);
  savedViewStates.set(key, state);
  while (savedViewStates.size > MAX_SAVED_VIEW_STATES) {
    const oldest = savedViewStates.keys().next().value;
    if (oldest === undefined) break;
    savedViewStates.delete(oldest);
  }
}

export function getReadOnlyMonacoViewState<T = unknown>(key: string | undefined): T | undefined {
  if (!key) return undefined;
  const state = savedViewStates.get(key);
  if (state === undefined) return undefined;
  savedViewStates.delete(key);
  savedViewStates.set(key, state);
  return state as T;
}

export function getMonacoLifecycleStats(): MonacoLifecycleStats {
  let activeModels = 0;
  let estimatedBytes = 0;
  for (const resource of activeResources.values()) {
    activeModels += resource.modelCount;
    estimatedBytes += resource.estimatedBytes;
  }
  return {
    activeEditors: activeResources.size,
    activeModels,
    estimatedBytes,
    totalCreated,
    totalDisposed,
    disposedByReason: { ...disposedByReason },
    savedViewStates: savedViewStates.size,
  };
}

export function resetMonacoLifecycleStatsForTest(): void {
  activeResources.clear();
  savedViewStates.clear();
  totalCreated = 0;
  totalDisposed = 0;
  disposedByReason.unmount = 0;
  disposedByReason.offscreen = 0;
  disposedByReason.budget = 0;
}
