const WORD_TOKENS = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const MAX_LCS_CELLS = 300_000;
const INLINE_DIFF_ALGO_VERSION = "v1";
const MAX_INLINE_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_INLINE_CACHE_ENTRIES = 4096;
const MAX_CACHEABLE_PAIR_CHARS = 32 * 1024;

export interface InlineDiffSegment {
  text: string;
  changed: boolean;
}

export interface InlineDiffPair {
  left: InlineDiffSegment[];
  right: InlineDiffSegment[];
}

interface InlineCacheEntry {
  segments: InlineDiffSegment[];
  bytes: number;
}

const inlineCache = new Map<string, InlineCacheEntry>();
let inlineCacheBytes = 0;

function estimateSegmentsBytes(key: string, segments: readonly InlineDiffSegment[]): number {
  let bytes = key.length * 2 + 64;
  for (const segment of segments) {
    bytes += segment.text.length * 2 + 32;
  }
  return bytes;
}

function getCachedSegments(key: string): InlineDiffSegment[] | undefined {
  const entry = inlineCache.get(key);
  if (!entry) return undefined;
  inlineCache.delete(key);
  inlineCache.set(key, entry);
  return entry.segments;
}

function setCachedSegments(key: string, segments: InlineDiffSegment[]): void {
  const bytes = estimateSegmentsBytes(key, segments);
  if (bytes > MAX_INLINE_CACHE_BYTES / 8) return;
  const existing = inlineCache.get(key);
  if (existing) {
    inlineCacheBytes -= existing.bytes;
    inlineCache.delete(key);
  }
  inlineCache.set(key, { segments, bytes });
  inlineCacheBytes += bytes;
  while (inlineCache.size > MAX_INLINE_CACHE_ENTRIES || inlineCacheBytes > MAX_INLINE_CACHE_BYTES) {
    const oldestKey = inlineCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = inlineCache.get(oldestKey);
    inlineCache.delete(oldestKey);
    if (oldest) inlineCacheBytes -= oldest.bytes;
  }
}

export function clearInlineDiffCache(): void {
  inlineCache.clear();
  inlineCacheBytes = 0;
}

export function getInlineDiffCacheStats(): { entries: number; bytes: number } {
  return { entries: inlineCache.size, bytes: inlineCacheBytes };
}

function buildSegments(tokens: readonly string[], isMatched: readonly boolean[]): InlineDiffSegment[] {
  const segments: InlineDiffSegment[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const changed = !isMatched[index];
    const last = segments[segments.length - 1];
    if (last?.changed === changed) last.text += token;
    else segments.push({ text: token, changed });
  }
  return segments;
}

function computeInlineDiffPairUncached(leftText: string, rightText: string): InlineDiffPair {
  const leftTokens = leftText.match(WORD_TOKENS) ?? [];
  const rightTokens = rightText.match(WORD_TOKENS) ?? [];
  const leftMatched = leftTokens.map(() => false);
  const rightMatched = rightTokens.map(() => false);
  const cellCount = (leftTokens.length + 1) * (rightTokens.length + 1);

  if (cellCount <= MAX_LCS_CELLS) {
    const width = rightTokens.length + 1;
    const lcs = new Uint32Array(cellCount);
    for (let left = leftTokens.length - 1; left >= 0; left -= 1) {
      for (let right = rightTokens.length - 1; right >= 0; right -= 1) {
        const cell = left * width + right;
        lcs[cell] = leftTokens[left] === rightTokens[right]
          ? lcs[(left + 1) * width + right + 1] + 1
          : Math.max(lcs[(left + 1) * width + right], lcs[left * width + right + 1]);
      }
    }
    let left = 0;
    let right = 0;
    while (left < leftTokens.length && right < rightTokens.length) {
      if (leftTokens[left] === rightTokens[right]) {
        leftMatched[left] = true;
        rightMatched[right] = true;
        left += 1;
        right += 1;
      } else if (lcs[(left + 1) * width + right] >= lcs[left * width + right + 1]) {
        left += 1;
      } else {
        right += 1;
      }
    }
  } else {
    // Keep large or pathological lines responsive with a linear common-edge fallback.
    let prefix = 0;
    while (prefix < leftTokens.length && prefix < rightTokens.length && leftTokens[prefix] === rightTokens[prefix]) {
      leftMatched[prefix] = true;
      rightMatched[prefix] = true;
      prefix += 1;
    }
    let suffix = 0;
    while (suffix < leftTokens.length - prefix && suffix < rightTokens.length - prefix
      && leftTokens[leftTokens.length - suffix - 1] === rightTokens[rightTokens.length - suffix - 1]) {
      leftMatched[leftTokens.length - suffix - 1] = true;
      rightMatched[rightTokens.length - suffix - 1] = true;
      suffix += 1;
    }
  }

  return {
    left: buildSegments(leftTokens, leftMatched),
    right: buildSegments(rightTokens, rightMatched),
  };
}

function cacheKey(text: string, counterpart: string): string {
  return `${INLINE_DIFF_ALGO_VERSION}\u0000${text.length}\u0000${text}\u0000${counterpart}`;
}

/** Computes both sides of an inline diff in a single pass and caches both directions. */
export function splitInlineDiffPair(leftText: string, rightText: string): InlineDiffPair {
  const forwardKey = cacheKey(leftText, rightText);
  const reverseKey = cacheKey(rightText, leftText);
  const cachedLeft = getCachedSegments(forwardKey);
  const cachedRight = getCachedSegments(reverseKey);
  if (cachedLeft && cachedRight) {
    return { left: cachedLeft, right: cachedRight };
  }
  const pair = computeInlineDiffPairUncached(leftText, rightText);
  if (leftText.length + rightText.length <= MAX_CACHEABLE_PAIR_CHARS) {
    setCachedSegments(forwardKey, pair.left);
    if (reverseKey !== forwardKey) {
      setCachedSegments(reverseKey, pair.right);
    }
  }
  return pair;
}

/** Highlights changed words/punctuation while preserving whitespace and original text. */
export function splitInlineDiff(text: string, counterpart: string | null): InlineDiffSegment[] {
  if (counterpart === null) return text ? [{ text, changed: true }] : [];
  const key = cacheKey(text, counterpart);
  const cached = getCachedSegments(key);
  if (cached) return cached;

  const pair = computeInlineDiffPairUncached(text, counterpart);
  if (text.length + counterpart.length <= MAX_CACHEABLE_PAIR_CHARS) {
    setCachedSegments(key, pair.left);
    const reverseKey = cacheKey(counterpart, text);
    if (reverseKey !== key) {
      setCachedSegments(reverseKey, pair.right);
    }
  }
  return pair.left;
}
