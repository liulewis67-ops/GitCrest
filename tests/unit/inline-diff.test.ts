import { describe, expect, it } from "vitest";
import {
  clearInlineDiffCache,
  getInlineDiffCacheStats,
  splitInlineDiff,
  splitInlineDiffPair,
} from "../../src/features/diff/model/inline-diff";

describe("splitInlineDiff", () => {
  it("marks only changed word tokens and preserves matching prefix and suffix", () => {
    expect(splitInlineDiff("const value = 1;", "const value = 2;")).toEqual([
      { text: "const value = ", changed: false }, { text: "1", changed: true }, { text: ";", changed: false },
    ]);
  });

  it("highlights inserted and deleted content without changing whitespace", () => {
    expect(splitInlineDiff("return result;", "return value result;")).toEqual([
      { text: "return result;", changed: false },
    ]);
    expect(splitInlineDiff("return value result;", "return result;")).toEqual([
      { text: "return ", changed: false }, { text: "value ", changed: true }, { text: "result;", changed: false },
    ]);
    expect(splitInlineDiff("new line", null)).toEqual([{ text: "new line", changed: true }]);
  });

  it("leaves identical lines unmarked and handles Unicode identifiers", () => {
    expect(splitInlineDiff("你好 = 1", "你好 = 1")).toEqual([{ text: "你好 = 1", changed: false }]);
    expect(splitInlineDiff("名字 = 1", "名字 = 2")).toEqual([
      { text: "名字 = ", changed: false }, { text: "1", changed: true },
    ]);
  });

  it("falls back to common edges when the token comparison exceeds its work bound", () => {
    const commonPrefix = "same ".repeat(600);
    expect(splitInlineDiff(`${commonPrefix}old;`, `${commonPrefix}new;`).slice(-2)).toEqual([
      { text: "old", changed: true }, { text: ";", changed: false },
    ]);
  });

  it("caches both directions in a single pass and keeps cache memory bounded", () => {
    clearInlineDiffCache();
    expect(getInlineDiffCacheStats()).toEqual({ entries: 0, bytes: 0 });

    const left = splitInlineDiff("const alpha = 1;", "const alpha = 2;");
    // Computing left also populated the reverse direction in the cache.
    expect(getInlineDiffCacheStats().entries).toBe(2);
    const right = splitInlineDiff("const alpha = 2;", "const alpha = 1;");
    expect(getInlineDiffCacheStats().entries).toBe(2);

    const pair = splitInlineDiffPair("const alpha = 1;", "const alpha = 2;");
    expect(pair.left).toBe(left);
    expect(pair.right).toBe(right);
    expect(getInlineDiffCacheStats().bytes).toBeGreaterThan(0);

    // Populate many entries and verify the cache enforces its bounds.
    for (let i = 0; i < 2500; i += 1) {
      splitInlineDiff(`const line_${i} = ${i};`, `const line_${i} = ${i + 1};`);
    }
    const stats = getInlineDiffCacheStats();
    expect(stats.entries).toBeLessThanOrEqual(4096);
    expect(stats.bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
  });
});
