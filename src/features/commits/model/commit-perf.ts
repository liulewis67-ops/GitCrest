/**
 * Lightweight, privacy-safe performance marks for P0 commit interaction & submission observability.
 * Records only operation kind, item count buckets, and monotonic timestamps (never paths, messages, or tokens).
 */
export interface CommitPerfSample {
  kind: "checkbox-toggle" | "group-toggle" | "commit-submit";
  count: number;
  startMs: number;
  frameMs?: number;
}

const MAX_SAMPLES = 120;
const recentSamples: CommitPerfSample[] = [];

function canMeasure(): boolean {
  return typeof performance !== "undefined" && typeof performance.now === "function";
}

export function markCommitInteraction(kind: "checkbox-toggle" | "group-toggle", count: number): void {
  if (!canMeasure()) return;
  const startMs = performance.now();
  const sample: CommitPerfSample = { kind, count, startMs };
  try {
    performance.mark?.(`gitcrest:${kind}:start`);
  } catch {
    // Ignore unsupported mark environments.
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      sample.frameMs = performance.now() - startMs;
      try {
        performance.mark?.(`gitcrest:${kind}:paint`);
        performance.measure?.(`gitcrest:${kind}`, `gitcrest:${kind}:start`, `gitcrest:${kind}:paint`);
      } catch {
        // Ignore measure errors if marks were cleared.
      }
    });
  }
  recentSamples.push(sample);
  if (recentSamples.length > MAX_SAMPLES) recentSamples.shift();
}

export function markCommitSubmitStart(requestId: string, fileCount: number): void {
  if (!canMeasure()) return;
  const startMs = performance.now();
  recentSamples.push({ kind: "commit-submit", count: fileCount, startMs });
  if (recentSamples.length > MAX_SAMPLES) recentSamples.shift();
  try {
    performance.mark?.(`gitcrest:commit-submit:${requestId}:start`);
  } catch {
    // Ignore unsupported mark environments.
  }
}

export function markCommitTerminal(requestId: string): void {
  if (!canMeasure()) return;
  try {
    performance.mark?.(`gitcrest:commit-submit:${requestId}:terminal`);
    performance.measure?.(
      "gitcrest:commit-submit",
      `gitcrest:commit-submit:${requestId}:start`,
      `gitcrest:commit-submit:${requestId}:terminal`,
    );
  } catch {
    // Ignore measure errors if start mark was absent.
  }
}

export function getCommitPerfSamples(): readonly CommitPerfSample[] {
  return recentSamples;
}
