export type CacheSource = "status" | "branches" | "remotes" | "diff" | (string & {});

export interface CacheCategoryBudget {
  softBudgetBytes: number;
  maxInactiveEntries: number;
}

export interface CacheEntryMetadata {
  source: CacheSource;
  key: string;
  repoId: string;
  revision: string;
  epoch: number;
  inFlight: number;
  refCount: number;
  estimatedBytes: number;
  lastAccessedAt: number;
  evictedAt?: number;
}

export interface CacheRecordInput {
  source: CacheSource;
  key: string;
  repoId: string;
  revision: string;
  epoch: number;
  estimatedBytes: number;
  onEvict?: () => void;
}

export interface CacheCategoryStats {
  source: CacheSource;
  entryCount: number;
  activeCount: number;
  inactiveCount: number;
  inFlightCount: number;
  totalBytes: number;
  softBudgetBytes: number;
  maxInactiveEntries: number;
  evictionCount: number;
}

export interface CacheRegistrySnapshot {
  activeRepoId?: string;
  totalEntries: number;
  totalBytes: number;
  evictionCount: number;
  recentEvictions: readonly CacheEntryMetadata[];
  bySource: Record<string, CacheCategoryStats>;
}

interface InternalEntry extends CacheEntryMetadata {
  onEvict?: () => void;
}

const MIB = 1024 * 1024;
const MAX_RECENT_EVICTIONS = 64;

export const DEFAULT_CACHE_BUDGETS: Record<string, CacheCategoryBudget> = {
  status: { softBudgetBytes: 32 * MIB, maxInactiveEntries: 8 },
  branches: { softBudgetBytes: 24 * MIB, maxInactiveEntries: 8 },
  remotes: { softBudgetBytes: 20 * MIB, maxInactiveEntries: 8 },
  diff: { softBudgetBytes: 48 * MIB, maxInactiveEntries: 4 },
};

const FALLBACK_BUDGET: CacheCategoryBudget = {
  softBudgetBytes: 24 * MIB,
  maxInactiveEntries: 8,
};

export interface CacheRegistryOptions {
  budgets?: Partial<Record<string, Partial<CacheCategoryBudget>>>;
  now?: () => number;
}

/**
 * Unified frontend cache registry for repository-scoped heavy payloads (status, branches,
 * remotes, diffs). Tracks source, key, revision, epoch, in-flight requests, reference counts,
 * estimated byte size, and eviction timestamps.
 *
 * Active repository entries stay hot; inactive open repositories keep lightweight session/draft
 * state outside this registry while their heavy snapshots are evicted in LRU order once a
 * category exceeds its soft byte budget or inactive entry cap.
 */
export class CacheRegistry {
  private readonly entries = new Map<string, InternalEntry>();
  private readonly budgets = new Map<string, CacheCategoryBudget>();
  private readonly evictionsBySource = new Map<string, number>();
  private readonly recentEvictions: CacheEntryMetadata[] = [];
  private readonly now: () => number;
  private activeRepoId?: string;
  private accessSeq = 0;
  private totalEvictions = 0;

  constructor(options: CacheRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    for (const [source, budget] of Object.entries(DEFAULT_CACHE_BUDGETS)) {
      this.budgets.set(source, { ...budget });
    }
    if (options.budgets) {
      for (const [source, override] of Object.entries(options.budgets)) {
        if (!override) continue;
        const base = this.budgets.get(source) ?? FALLBACK_BUDGET;
        this.budgets.set(source, {
          softBudgetBytes: override.softBudgetBytes ?? base.softBudgetBytes,
          maxInactiveEntries: override.maxInactiveEntries ?? base.maxInactiveEntries,
        });
      }
    }
  }

  private nextTimestamp(): number {
    this.accessSeq += 1;
    return this.now() * 1000 + (this.accessSeq % 1000);
  }

  private budgetFor(source: CacheSource): CacheCategoryBudget {
    return this.budgets.get(source) ?? FALLBACK_BUDGET;
  }

  setActiveRepository(repoId: string | undefined): void {
    if (this.activeRepoId === repoId) return;
    this.activeRepoId = repoId;
    if (repoId) {
      const ts = this.nextTimestamp();
      for (const entry of this.entries.values()) {
        if (entry.repoId === repoId) entry.lastAccessedAt = ts;
      }
    }
    this.evictAll();
  }

  getActiveRepository(): string | undefined {
    return this.activeRepoId;
  }

  beginInFlight(source: CacheSource, key: string, repoId: string, epoch: number): void {
    const existing = this.entries.get(key);
    if (existing) {
      existing.inFlight += 1;
      existing.epoch = epoch;
      existing.lastAccessedAt = this.nextTimestamp();
      return;
    }
    this.entries.set(key, {
      source,
      key,
      repoId,
      revision: "",
      epoch,
      inFlight: 1,
      refCount: 0,
      estimatedBytes: 0,
      lastAccessedAt: this.nextTimestamp(),
    });
  }

  endInFlight(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    existing.inFlight = Math.max(0, existing.inFlight - 1);
    if (existing.inFlight === 0 && existing.estimatedBytes === 0 && existing.refCount === 0 && !existing.revision) {
      this.entries.delete(key);
      return;
    }
    if (existing.inFlight === 0) {
      this.evictCategory(existing.source);
    }
  }

  retain(source: CacheSource, key: string, repoId: string, epoch = 0): void {
    const existing = this.entries.get(key);
    if (existing) {
      existing.refCount += 1;
      existing.lastAccessedAt = this.nextTimestamp();
      return;
    }
    this.entries.set(key, {
      source,
      key,
      repoId,
      revision: "",
      epoch,
      inFlight: 0,
      refCount: 1,
      estimatedBytes: 0,
      lastAccessedAt: this.nextTimestamp(),
    });
  }

  release(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    existing.refCount = Math.max(0, existing.refCount - 1);
    if (existing.refCount === 0 && existing.inFlight === 0 && existing.estimatedBytes === 0 && !existing.revision) {
      this.entries.delete(key);
      return;
    }
    if (existing.refCount === 0) {
      this.evictCategory(existing.source);
    }
  }

  record(input: CacheRecordInput): void {
    const bytes = Math.max(0, Math.round(input.estimatedBytes));
    const existing = this.entries.get(input.key);
    if (existing) {
      existing.source = input.source;
      existing.repoId = input.repoId;
      existing.revision = input.revision;
      existing.epoch = input.epoch;
      existing.estimatedBytes = bytes;
      existing.lastAccessedAt = this.nextTimestamp();
      existing.evictedAt = undefined;
      existing.onEvict = input.onEvict;
    } else {
      this.entries.set(input.key, {
        source: input.source,
        key: input.key,
        repoId: input.repoId,
        revision: input.revision,
        epoch: input.epoch,
        inFlight: 0,
        refCount: 0,
        estimatedBytes: bytes,
        lastAccessedAt: this.nextTimestamp(),
        onEvict: input.onEvict,
      });
    }
    this.evictCategory(input.source);
  }

  remove(key: string, recordEviction = false): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    this.entries.delete(key);
    if (recordEviction) {
      this.recordEviction(existing);
    }
    return true;
  }

  invalidateRepository(repoId: string): number {
    const toRemove: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.repoId === repoId) toRemove.push(entry);
    }
    for (const entry of toRemove) {
      this.entries.delete(entry.key);
      if (entry.estimatedBytes > 0) {
        this.recordEviction(entry);
      }
      entry.onEvict?.();
    }
    return toRemove.length;
  }

  evictAll(): number {
    const sources = new Set<CacheSource>();
    for (const entry of this.entries.values()) sources.add(entry.source);
    let evicted = 0;
    for (const source of sources) evicted += this.evictCategory(source);
    return evicted;
  }

  evictCategory(source: CacheSource): number {
    const budget = this.budgetFor(source);
    let totalBytes = 0;
    const evictable: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.source !== source || entry.estimatedBytes <= 0) continue;
      totalBytes += entry.estimatedBytes;
      const pinned = entry.repoId === this.activeRepoId || entry.refCount > 0 || entry.inFlight > 0;
      if (!pinned) evictable.push(entry);
    }

    if (totalBytes <= budget.softBudgetBytes && evictable.length <= budget.maxInactiveEntries) {
      return 0;
    }

    evictable.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    let evicted = 0;
    let remainingInactive = evictable.length;
    for (const candidate of evictable) {
      if (totalBytes <= budget.softBudgetBytes && remainingInactive <= budget.maxInactiveEntries) break;
      this.entries.delete(candidate.key);
      totalBytes -= candidate.estimatedBytes;
      remainingInactive -= 1;
      evicted += 1;
      this.recordEviction(candidate);
      candidate.onEvict?.();
    }
    return evicted;
  }

  private recordEviction(entry: InternalEntry): void {
    const evictedAt = this.now();
    this.totalEvictions += 1;
    this.evictionsBySource.set(entry.source, (this.evictionsBySource.get(entry.source) ?? 0) + 1);
    const { onEvict: _ignored, ...meta } = entry;
    this.recentEvictions.push({ ...meta, evictedAt });
    if (this.recentEvictions.length > MAX_RECENT_EVICTIONS) {
      this.recentEvictions.splice(0, this.recentEvictions.length - MAX_RECENT_EVICTIONS);
    }
  }

  getEntry(key: string): CacheEntryMetadata | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    const { onEvict: _ignored, ...meta } = entry;
    return meta;
  }

  getSnapshot(): CacheRegistrySnapshot {
    const bySource: Record<string, CacheCategoryStats> = {};
    let totalBytes = 0;
    for (const entry of this.entries.values()) {
      const budget = this.budgetFor(entry.source);
      const stats = bySource[entry.source] ?? {
        source: entry.source,
        entryCount: 0,
        activeCount: 0,
        inactiveCount: 0,
        inFlightCount: 0,
        totalBytes: 0,
        softBudgetBytes: budget.softBudgetBytes,
        maxInactiveEntries: budget.maxInactiveEntries,
        evictionCount: this.evictionsBySource.get(entry.source) ?? 0,
      };
      stats.entryCount += 1;
      if (entry.repoId === this.activeRepoId || entry.refCount > 0) stats.activeCount += 1;
      else stats.inactiveCount += 1;
      stats.inFlightCount += entry.inFlight;
      stats.totalBytes += entry.estimatedBytes;
      totalBytes += entry.estimatedBytes;
      bySource[entry.source] = stats;
    }
    return {
      activeRepoId: this.activeRepoId,
      totalEntries: this.entries.size,
      totalBytes,
      evictionCount: this.totalEvictions,
      recentEvictions: [...this.recentEvictions],
      bySource,
    };
  }

  clear(): void {
    this.entries.clear();
    this.evictionsBySource.clear();
    this.recentEvictions.length = 0;
    this.totalEvictions = 0;
    this.activeRepoId = undefined;
  }
}

export function createCacheRegistry(options?: CacheRegistryOptions): CacheRegistry {
  return new CacheRegistry(options);
}

export const appCacheRegistry = createCacheRegistry();

/** Fast O(N) byte estimate for status snapshots without JSON.stringify overhead. */
export function estimateStatusBytes(files: readonly { path: string; originalPath?: string | null }[]): number {
  let bytes = 256;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    bytes += 128 + file.path.length * 2 + (file.originalPath ? file.originalPath.length * 2 : 0);
  }
  return bytes;
}

/** Fast O(N) byte estimate for branch snapshots. */
export function estimateBranchesBytes(branches: readonly { name: string; fullName: string; upstream?: string | null }[]): number {
  let bytes = 256;
  for (let i = 0; i < branches.length; i += 1) {
    const branch = branches[i];
    bytes += 160 + (branch.name.length + branch.fullName.length + (branch.upstream?.length ?? 0)) * 2;
  }
  return bytes;
}

/** Fast O(N) byte estimate for remote snapshots. */
export function estimateRemotesBytes(remotes: readonly { name: string; fetchUrls?: readonly string[]; pushUrls?: readonly string[] }[]): number {
  let bytes = 192;
  for (let i = 0; i < remotes.length; i += 1) {
    const remote = remotes[i];
    let urlChars = 0;
    for (const url of remote.fetchUrls ?? []) urlChars += url.length;
    for (const url of remote.pushUrls ?? []) urlChars += url.length;
    bytes += 128 + (remote.name.length + urlChars) * 2;
  }
  return bytes;
}

/** Fast O(N) byte estimate for diff documents. */
export function estimateDiffBytes(hunks: readonly { rows: readonly { oldText?: string | null; newText?: string | null }[] }[]): number {
  let bytes = 512;
  for (let i = 0; i < hunks.length; i += 1) {
    const rows = hunks[i].rows;
    bytes += 64;
    for (let j = 0; j < rows.length; j += 1) {
      const row = rows[j];
      bytes += 64 + ((row.oldText?.length ?? 0) + (row.newText?.length ?? 0)) * 2;
    }
  }
  return bytes;
}
