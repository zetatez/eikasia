import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodeBlock, clearHighlightCache, putHighlightForTest } from "../transcript/CodeBlock";
import MarkdownBody, {
  clearMarkdownCache,
  hasMathSyntax,
  markdownCacheStats,
} from "../transcript/MarkdownBody";

beforeEach(() => {
  clearHighlightCache();
  clearMarkdownCache();
  document.documentElement.dataset.theme = "dark";
});

afterEach(() => {
  clearHighlightCache();
  clearMarkdownCache();
});

describe("hasMathSyntax", () => {
  it("detects inline, display and LaTeX-delimited math", () => {
    expect(hasMathSyntax("plain text without formulas")).toBe(false);
    expect(hasMathSyntax("inline $x^2$ here")).toBe(true);
    expect(hasMathSyntax("block\n$$\nx = 1\n$$")).toBe(true);
    expect(hasMathSyntax("inline \\(a+b\\)")).toBe(true);
    expect(hasMathSyntax("block \\[a+b\\]")).toBe(true);
  });

  it("ignores dollars in code, escapes and ordinary prices", () => {
    expect(hasMathSyntax("```bash\necho $HOME && echo $\n```")).toBe(false);
    expect(hasMathSyntax("~~~\n$x$\n~~~")).toBe(false);
    expect(hasMathSyntax("inline `$x$` code")).toBe(false);
    expect(hasMathSyntax("costs \\$5 and \\$10")).toBe(false);
    expect(hasMathSyntax("costs $5 and $10")).toBe(false);
  });
});

describe("streaming fenced code highlighting", () => {
  it("keeps an open fence plain and highlights once closed", async () => {
    putHighlightForTest("github-dark", "rust", "let x = 1;", '<span class="hl">let x = 1;</span>');
    const view = render(<CodeBlock code="let x = 1;" lang="rust" closed={false} />);
    expect(view.container.querySelector(".code-highlight")).toBeNull();
    expect(view.container.querySelector(".code-plain")).not.toBeNull();
    expect(view.getByRole("button", { name: "Copy" })).toBeInTheDocument();

    view.rerender(<CodeBlock code="let x = 1;" lang="rust" closed />);
    await waitFor(() =>
      expect(view.container.querySelector(".code-highlight")?.innerHTML).toContain("let x = 1;"),
    );
  });

  it("re-highlights after a theme switch using the cached snippet", async () => {
    putHighlightForTest("github-dark", "text", "theme swap", '<span class="hl dark">dark</span>');
    putHighlightForTest("github-light", "text", "theme swap", '<span class="hl light">light</span>');
    const view = render(<CodeBlock code="theme swap" lang="text" />);
    expect(view.container.querySelector(".code-highlight")?.innerHTML).toContain("dark");

    document.documentElement.dataset.theme = "light";
    await waitFor(() =>
      expect(view.container.querySelector(".code-highlight")?.innerHTML).toContain("light"),
    );
  });

  it("does not highlight an unclosed fence in Markdown, then highlights the closed block", async () => {
    putHighlightForTest("github-dark", "rust", "let x = 1;", '<span class="hl">let x = 1;</span>');
    const view = render(<MarkdownBody text={"```rust\nlet x = 1;"} />);
    expect(view.container.querySelector(".code-highlight")).toBeNull();
    expect(view.container.querySelector(".code-plain")?.textContent).toContain("let x = 1;");

    view.rerender(<MarkdownBody text={"```rust\nlet x = 1;\n```"} />);
    await waitFor(() =>
      expect(view.container.querySelector(".code-highlight")?.innerHTML).toContain("let x = 1;"),
    );
  });
});

describe("Markdown result cache", () => {
  it("reuses identical renders and stays within entry and byte bounds", async () => {
    const view = render(<MarkdownBody text="**bold** paragraph" />);
    await waitFor(() => expect(view.container.textContent).toContain("bold"));
    const before = markdownCacheStats();
    expect(before.size).toBeGreaterThan(0);

    view.rerender(<MarkdownBody text="**bold** paragraph" />);
    expect(markdownCacheStats().size).toBe(before.size);

    for (let index = 0; index < 48; index += 1) {
      view.rerender(<MarkdownBody text={`paragraph ${index} ${"x".repeat(2000)}`} />);
    }
    const stats = markdownCacheStats();
    expect(stats.size).toBeLessThanOrEqual(32);
    expect(stats.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("still renders GFM tables, task lists and links", async () => {
    const text = [
      "| a | b |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      "- [x] done",
      "- [ ] todo",
      "",
      "[docs](https://example.com)",
    ].join("\n");
    const view = render(<MarkdownBody text={text} />);
    await waitFor(() => expect(view.container.querySelector("table")).not.toBeNull());
    const boxes = view.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
    expect(view.getByRole("link", { name: "docs" })).toHaveAttribute("href", "https://example.com");
  });
});
