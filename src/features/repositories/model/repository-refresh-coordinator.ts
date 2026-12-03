export type RefreshCause = "watcher" | "task" | "explicit" | "resync" | "focus";

export interface StatusRefreshScope {
  full: boolean;
  paths?: readonly string[];
  forceRefresh?: boolean;
}

export interface RepositoryRefreshScopes {
  status?: StatusRefreshScope;
  branches?: boolean;
  remotes?: boolean;
  history?: boolean;
  metadata?: boolean;
  tasks?: boolean;
}

export interface RefreshCoordinatorExecutors {
  isRepositoryOpen: (repoId: string) => boolean;
  getGeneration: (repoId: string) => number;
  refreshStatusScope: (repoId: string, full: boolean, paths: string[], forceRefresh?: boolean) => Promise<void>;
  refreshBranches: (repoId: string) => Promise<void>;
  refreshRemotes: (repoId: string) => Promise<void>;
  refreshHistory: (repoId: string) => void | Promise<void>;
  refreshMetadata?: (repoId: string) => Promise<void>;
  refreshTasks?: () => Promise<void>;
}

export interface RefreshCoordinatorOptions {
  /** Coalescing window for low-priority watcher/focus events (ms). */
  watcherDebounceMs?: number;
  /** Maximum delay before flushing continuous watcher bursts (ms). */
  watcherMaxWaitMs?: number;
}

export interface RefreshCoordinatorStats {
  invalidations: number;
  flushes: number;
  coalesced: number;
  dispatches: {
    status: number;
    branches: number;
    remotes: number;
    history: number;
    metadata: number;
    tasks: number;
  };
}

interface PendingRepoBatch {
  generation: number;
  status?: { full: boolean; forceRefresh: boolean; paths: Set<string> };
  branches: boolean;
  remotes: boolean;
  history: boolean;
  metadata: boolean;
  tasks: boolean;
  firstQueuedAt: number;
  debounceTimer?: ReturnType<typeof setTimeout>;
  maxWaitTimer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_WATCHER_DEBOUNCE_MS = 65;
const DEFAULT_WATCHER_MAX_WAIT_MS = 240;
const MAX_INCREMENTAL_PATHS = 256;

function isImmediateCause(cause: RefreshCause): boolean {
  return cause === "task" || cause === "explicit" || cause === "resync";
}

function mergeStatusScope(
  current: PendingRepoBatch["status"],
  incoming: StatusRefreshScope,
): NonNullable<PendingRepoBatch["status"]> {
  const next = current ?? { full: false, forceRefresh: false, paths: new Set<string>() };
  next.forceRefresh ||= Boolean(incoming.forceRefresh);
  const incomingPaths = incoming.paths ?? [];
  if (incoming.full || incomingPaths.length === 0) {
    next.full = true;
    next.paths.clear();
  } else if (!next.full) {
    for (const path of incomingPaths) next.paths.add(path);
    if (next.paths.size > MAX_INCREMENTAL_PATHS) {
      next.full = true;
      next.paths.clear();
    }
  }
  return next;
}

/**
 * Single authoritative refresh scheduler for repository read scopes.
 * Coalesces burst watcher invalidations within a bounded window, flushes high-priority
 * task/explicit/resync updates immediately, enforces single-flight per repo+scope, and
 * preserves trailing dirty invalidations without swallowing events.
 */
export class RepositoryRefreshCoordinator {
  private readonly pending = new Map<string, PendingRepoBatch>();
  private readonly inFlight = new Map<string, Set<string>>();
  private readonly watcherDebounceMs: number;
  private readonly watcherMaxWaitMs: number;
  private executors: RefreshCoordinatorExecutors;
  private stats: RefreshCoordinatorStats = {
    invalidations: 0,
    flushes: 0,
    coalesced: 0,
    dispatches: { status: 0, branches: 0, remotes: 0, history: 0, metadata: 0, tasks: 0 },
  };

  constructor(executors: RefreshCoordinatorExecutors, options: RefreshCoordinatorOptions = {}) {
    this.executors = executors;
    this.watcherDebounceMs = options.watcherDebounceMs ?? DEFAULT_WATCHER_DEBOUNCE_MS;
    this.watcherMaxWaitMs = options.watcherMaxWaitMs ?? DEFAULT_WATCHER_MAX_WAIT_MS;
  }

  setExecutors(executors: RefreshCoordinatorExecutors): void {
    this.executors = executors;
  }

  getStats(): RefreshCoordinatorStats {
    return {
      ...this.stats,
      dispatches: { ...this.stats.dispatches },
    };
  }

  invalidate(
    repoId: string,
    scopes: RepositoryRefreshScopes,
    cause: RefreshCause,
    generation?: number,
  ): void {
    if (!repoId) return;
    if (!this.executors.isRepositoryOpen(repoId)) return;
    const currentGeneration = this.executors.getGeneration(repoId);
    if (generation !== undefined && generation !== currentGeneration) return;

    this.stats.invalidations += 1;
    const existing = this.pending.get(repoId);
    if (existing) this.stats.coalesced += 1;

    const batch: PendingRepoBatch = existing ?? {
      generation: currentGeneration,
      branches: false,
      remotes: false,
      history: false,
      metadata: false,
      tasks: false,
      firstQueuedAt: Date.now(),
    };
    batch.generation = currentGeneration;
    if (scopes.status) batch.status = mergeStatusScope(batch.status, scopes.status);
    if (scopes.branches) batch.branches = true;
    if (scopes.remotes) batch.remotes = true;
    if (scopes.history) batch.history = true;
    if (scopes.metadata) batch.metadata = true;
    if (scopes.tasks) batch.tasks = true;
    this.pending.set(repoId, batch);

    if (isImmediateCause(cause)) {
      this.clearTimers(batch);
      this.flush(repoId);
      return;
    }

    // Coalesce low-priority watcher / focus bursts with a short debounce + bounded maxWait.
    if (batch.debounceTimer) clearTimeout(batch.debounceTimer);
    batch.debounceTimer = setTimeout(() => {
      this.flush(repoId);
    }, this.watcherDebounceMs);

    if (!batch.maxWaitTimer) {
      const elapsed = Date.now() - batch.firstQueuedAt;
      const remaining = Math.max(0, this.watcherMaxWaitMs - elapsed);
      batch.maxWaitTimer = setTimeout(() => {
        this.flush(repoId);
      }, remaining);
    }
  }

  flush(repoId: string): void {
    const batch = this.pending.get(repoId);
    if (!batch) return;
    this.clearTimers(batch);

    if (!this.executors.isRepositoryOpen(repoId)) {
      this.pending.delete(repoId);
      return;
    }
    const currentGeneration = this.executors.getGeneration(repoId);
    if (batch.generation !== currentGeneration) {
      this.pending.delete(repoId);
      return;
    }

    const active = this.inFlight.get(repoId) ?? new Set<string>();
    this.inFlight.set(repoId, active);

    const runStatus = batch.status && !active.has("status") ? batch.status : undefined;
    const runBranches = batch.branches && !active.has("branches");
    const runRemotes = batch.remotes && !active.has("remotes");
    const runHistory = batch.history && !active.has("history");
    const runMetadata = batch.metadata && !active.has("metadata");
    const runTasks = batch.tasks && !active.has("tasks");

    // Keep any scopes that are currently in-flight as trailing dirty so no event is ever swallowed.
    if (runStatus) batch.status = undefined;
    if (runBranches) batch.branches = false;
    if (runRemotes) batch.remotes = false;
    if (runHistory) batch.history = false;
    if (runMetadata) batch.metadata = false;
    if (runTasks) batch.tasks = false;

    const hasRemaining = Boolean(
      batch.status || batch.branches || batch.remotes || batch.history || batch.metadata || batch.tasks,
    );
    if (!hasRemaining) {
      this.pending.delete(repoId);
    }

    if (!runStatus && !runBranches && !runRemotes && !runHistory && !runMetadata && !runTasks) {
      return;
    }

    this.stats.flushes += 1;

    const track = (scope: string, work: () => Promise<void>) => {
      active.add(scope);
      void work().catch(() => undefined).finally(() => {
        active.delete(scope);
        if (active.size === 0) this.inFlight.delete(repoId);
        // Drain trailing dirty invalidations immediately once the in-flight read completes.
        if (this.pending.has(repoId)) {
          this.flush(repoId);
        }
      });
    };

    if (runStatus) {
      this.stats.dispatches.status += 1;
      const paths = [...runStatus.paths];
      track("status", () => this.executors.refreshStatusScope(repoId, runStatus.full, paths, runStatus.forceRefresh));
    }

    let branchesPromise: Promise<void> | undefined;
    if (runBranches) {
      this.stats.dispatches.branches += 1;
      branchesPromise = new Promise<void>((resolve) => {
        track("branches", async () => {
          try {
            await this.executors.refreshBranches(repoId);
          } finally {
            resolve();
          }
        });
      });
    }

    if (runMetadata && this.executors.refreshMetadata) {
      this.stats.dispatches.metadata += 1;
      const refreshMetadata = this.executors.refreshMetadata;
      // Preserve branches -> repository metadata ordering when both are scheduled in one batch.
      track("metadata", async () => {
        if (branchesPromise) await branchesPromise;
        await refreshMetadata(repoId);
      });
    }

    if (runRemotes) {
      this.stats.dispatches.remotes += 1;
      track("remotes", () => this.executors.refreshRemotes(repoId));
    }

    if (runHistory) {
      this.stats.dispatches.history += 1;
      track("history", async () => {
        await this.executors.refreshHistory(repoId);
      });
    }

    if (runTasks && this.executors.refreshTasks) {
      this.stats.dispatches.tasks += 1;
      const refreshTasks = this.executors.refreshTasks;
      track("tasks", () => refreshTasks());
    }
  }

  cancelRepository(repoId: string): void {
    const batch = this.pending.get(repoId);
    if (batch) {
      this.clearTimers(batch);
      this.pending.delete(repoId);
    }
    this.inFlight.delete(repoId);
  }

  dispose(): void {
    for (const batch of this.pending.values()) {
      this.clearTimers(batch);
    }
    this.pending.clear();
    this.inFlight.clear();
  }

  private clearTimers(batch: PendingRepoBatch): void {
    if (batch.debounceTimer) {
      clearTimeout(batch.debounceTimer);
      batch.debounceTimer = undefined;
    }
    if (batch.maxWaitTimer) {
      clearTimeout(batch.maxWaitTimer);
      batch.maxWaitTimer = undefined;
    }
  }
}
