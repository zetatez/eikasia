import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Force the dynamic shiki import to fail so `highlightCode` rejects; the
// component must fall back to the plain <pre> and never show stale HTML.
vi.mock("shiki/core", () => {
  throw new Error("shiki unavailable in this test");
});

import { CodeBlock, clearHighlightCache, putHighlightForTest } from "../transcript/CodeBlock";

beforeEach(() => {
  clearHighlightCache();
  document.documentElement.dataset.theme = "dark";
});

afterEach(() => {
  clearHighlightCache();
});

describe("CodeBlock highlight failure fallback", () => {
  it("falls back to plain text when highlighting fails", async () => {
    const { container } = render(<CodeBlock code="let x = 1;" lang="rust" />);
    // Starts from the plain fallback while the highlight is pending, and stays
    // there after the highlighter rejects.
    expect(container.querySelector(".code-plain")).not.toBeNull();
    expect(container.querySelector(".code-highlight")).toBeNull();
    await waitFor(() => {
      expect(container.querySelector(".code-plain")?.textContent).toContain("let x = 1;");
    });
    expect(container.querySelector(".code-highlight")).toBeNull();
  });

  it("clears a previous cached highlight when the next render misses and fails", async () => {
    putHighlightForTest("github-dark", "rust", "let cached = 1;", '<span class="hl">cached</span>');
    const { container, rerender } = render(<CodeBlock code="let cached = 1;" lang="rust" />);
    expect(container.querySelector(".code-highlight")?.innerHTML).toContain("cached");

    // Different code: cache miss clears the stale HTML and the failed
    // highlight must leave the plain fallback, never the old snippet.
    rerender(<CodeBlock code="let fresh = 2;" lang="rust" />);
    expect(container.querySelector(".code-highlight")).toBeNull();
    expect(container.querySelector(".code-plain")?.textContent).toContain("let fresh = 2;");
    await waitFor(() => {
      expect(container.querySelector(".code-highlight")).toBeNull();
      expect(container.querySelector(".code-plain")?.textContent).toContain("let fresh = 2;");
    });
  });
});
