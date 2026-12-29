import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CodeBlock,
  clearHighlightCache,
  getHighlightForTest,
  highlightCacheStats,
  putHighlightForTest,
} from "../transcript/CodeBlock";

beforeEach(() => {
  clearHighlightCache();
  document.documentElement.dataset.theme = "dark";
});

afterEach(() => {
  clearHighlightCache();
});

describe("CodeBlock highlight cache", () => {
  it("evicts the least recently used entry past the entry limit", () => {
    for (let index = 0; index < 200; index += 1) {
      putHighlightForTest("github-dark", "text", `code-${index}`, `<span>${index}</span>`);
    }
    expect(highlightCacheStats().size).toBe(200);
    // Touch the oldest entry so the second entry becomes the eviction target.
    expect(getHighlightForTest("github-dark", "text", "code-0")).toContain("0");
    putHighlightForTest("github-dark", "text", "code-200", "<span>200</span>");
    expect(highlightCacheStats().size).toBe(200);
    expect(getHighlightForTest("github-dark", "text", "code-0")).toContain("0");
    expect(getHighlightForTest("github-dark", "text", "code-1")).toBeUndefined();
    expect(getHighlightForTest("github-dark", "text", "code-200")).toContain("200");
  });

  it("stays under the byte budget and refuses oversized entries", () => {
    for (let index = 0; index < 20; index += 1) {
      putHighlightForTest("github-dark", "text", `big-${index}`, "x".repeat(60_000));
    }
    const stats = highlightCacheStats();
    expect(stats.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(stats.size).toBeLessThan(20);

    clearHighlightCache();
    putHighlightForTest("github-dark", "text", "huge", "x".repeat(200_000));
    expect(highlightCacheStats()).toEqual({ size: 0, bytes: 0, keys: [] });
  });

  it("renders a cached highlight synchronously and clears stale HTML on a miss", () => {
    putHighlightForTest("github-dark", "text", "cached-code", '<span class="hl">cached</span>');
    const { container, rerender } = render(<CodeBlock code="cached-code" lang="text" />);
    expect(container.querySelector(".code-highlight")?.innerHTML).toContain("cached");
    expect(container.querySelector(".code-plain")).toBeNull();

    rerender(<CodeBlock code="uncached-code" lang="text" />);
    expect(container.querySelector(".code-highlight")).toBeNull();
    expect(container.querySelector(".code-plain")).not.toBeNull();
  });
});
