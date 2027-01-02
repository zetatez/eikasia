import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemeSlots, WebConfig } from "../api/web";
import { applyColorscheme, INHERIT_THEME, resetThemeCacheForTest } from "../theme";
import { CodeBlock, clearHighlightCache, putHighlightForTest } from "../transcript/CodeBlock";

function configWith(name: string, slots: ThemeSlots): WebConfig {
  return {
    version: "0.0.0",
    themes: {
      current: name,
      presets: [{ name, description: "perf palette", slots }],
      custom: [],
    },
    layouts: { enabled: ["stack-up"], default: "stack-up" },
    images: { max_prompt_images: 4, max_image_bytes: 1024 },
    features: {},
  };
}

const SLOTS: ThemeSlots = {
  background: "#0b0f14",
  normal: "#e6edf3",
  panel: "#1c2430",
  border: "#123456",
  function: "#8b5cf6",
  error: "#ef4444",
  diff_add: "#22c55e",
};

const CLEANUP_KEYS = [
  "--bg",
  "--bg-elev",
  "--bg-elev-2",
  "--bg-active",
  "--rail-selected-bg",
  "--rail-selected-fg",
  "--rail-selected-muted",
  "--bg-input",
  "--bg-code",
  "--text",
  "--text-2",
  "--muted",
  "--ok",
  "--error",
  "--border",
  "--border-strong",
  "--border-input",
  "--border-pane",
  "--accent",
  "--accent-strong",
  "--accent-bg",
  "--accent-border",
  "--on-accent",
  "--ok-bg",
  "--ok-border",
  "--warn",
  "--warn-bg",
  "--warn-border",
  "--error-bg",
  "--error-border",
  "--on-error",
  "--on-warn",
  "--user-bubble",
  "--user-bubble-border",
  "--user-bubble-fg",
  "--user-bubble-muted",
  "--selection",
];

const OriginalMutationObserver = globalThis.MutationObserver;
let observerInstances = 0;

function installObserverCounter() {
  observerInstances = 0;
  class CountingMutationObserver extends OriginalMutationObserver {
    observe(target: Node, options?: MutationObserverInit): void {
      if (target === document.documentElement) observerInstances += 1;
      super.observe(target, options);
    }
  }
  (globalThis as { MutationObserver: typeof MutationObserver }).MutationObserver =
    CountingMutationObserver;
}

beforeEach(() => {
  resetThemeCacheForTest();
  clearHighlightCache();
  for (const key of CLEANUP_KEYS) document.documentElement.style.removeProperty(key);
  document.documentElement.classList.remove("theme-switching");
  document.documentElement.dataset.theme = "dark";
});

afterEach(() => {
  (globalThis as { MutationObserver: typeof MutationObserver }).MutationObserver =
    OriginalMutationObserver;
  resetThemeCacheForTest();
  clearHighlightCache();
  for (const key of CLEANUP_KEYS) document.documentElement.style.removeProperty(key);
  document.documentElement.classList.remove("theme-switching");
  document.documentElement.dataset.theme = "dark";
});

describe("theme switching performance", () => {
  it("skips repeated and unchanged DOM writes and suppresses transitions during a swap", () => {
    const palette = configWith("perf-dark", SLOTS);
    const style = document.documentElement.style;
    const setSpy = vi.spyOn(style, "setProperty");
    const removeSpy = vi.spyOn(style, "removeProperty");

    applyColorscheme(palette, "perf-dark");
    expect(setSpy.mock.calls.length).toBeGreaterThan(0);
    expect(setSpy.mock.calls.length).toBeLessThan(50);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);
    expect(style.getPropertyValue("--bg")).toBe("#0b0f14");

    setSpy.mockClear();
    removeSpy.mockClear();
    applyColorscheme(palette, "perf-dark");
    expect(setSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();

    // A fresh config object with identical slots must still not rewrite the DOM.
    const copy = configWith("perf-dark", { ...SLOTS });
    applyColorscheme(JSON.parse(JSON.stringify(copy)) as WebConfig, "perf-dark");
    expect(setSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();

    applyColorscheme(palette, INHERIT_THEME);
    expect(style.getPropertyValue("--bg")).toBe("");
    expect(removeSpy.mock.calls.length).toBeGreaterThan(0);

    removeSpy.mockClear();
    applyColorscheme(palette, INHERIT_THEME);
    expect(removeSpy).not.toHaveBeenCalled();
  });

  it("reuses one document theme observer for many code blocks and only re-renders on real changes", async () => {
    putHighlightForTest("github-dark", "text", "const a = 1;", '<span class="dark">d</span>');
    putHighlightForTest("github-light", "text", "const a = 1;", '<span class="light">l</span>');
    installObserverCounter();
    document.documentElement.dataset.theme = "dark";
    const view = render(
      <div>
        {Array.from({ length: 30 }, (_, index) => (
          <CodeBlock key={index} code="const a = 1;" lang="text" />
        ))}
      </div>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll(".code-highlight .dark")).toHaveLength(30),
    );
    // One shared observer for all 30 blocks (not one per block).
    expect(observerInstances).toBeLessThanOrEqual(2);

    // Writing the same theme value must not trigger a highlight re-render.
    document.documentElement.dataset.theme = "dark";
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.container.querySelectorAll(".code-highlight .dark")).toHaveLength(30);
    expect(view.container.querySelectorAll(".code-highlight .light")).toHaveLength(0);

    document.documentElement.dataset.theme = "light";
    await waitFor(() =>
      expect(view.container.querySelectorAll(".code-highlight .light")).toHaveLength(30),
    );
    expect(observerInstances).toBeLessThanOrEqual(2);
  });

  it("reports the optimized metrics relative to the recorded baseline", async () => {
    const palette = configWith("perf-dark", SLOTS);
    const style = document.documentElement.style;
    const setSpy = vi.spyOn(style, "setProperty");
    const removeSpy = vi.spyOn(style, "removeProperty");
    applyColorscheme(palette, "perf-dark");
    const firstWrites = setSpy.mock.calls.length + removeSpy.mock.calls.length;
    setSpy.mockClear();
    removeSpy.mockClear();
    applyColorscheme(palette, "perf-dark");
    const repeatWrites = setSpy.mock.calls.length + removeSpy.mock.calls.length;

    putHighlightForTest("github-dark", "text", "const a = 1;", '<span class="dark">d</span>');
    putHighlightForTest("github-light", "text", "const a = 1;", '<span class="light">l</span>');
    installObserverCounter();
    const view = render(
      <div>
        {Array.from({ length: 30 }, (_, index) => (
          <CodeBlock key={index} code="const a = 1;" lang="text" />
        ))}
      </div>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll(".code-highlight .dark")).toHaveLength(30),
    );
    const metrics = {
      firstApplyWrites: firstWrites,
      repeatApplyWrites: repeatWrites,
      codeBlocks: 30,
      mutationObservers: observerInstances,
    };
    expect(metrics.repeatApplyWrites).toBe(0);
    expect(metrics.mutationObservers).toBeLessThanOrEqual(2);
    // Deterministic call-count assertions above; log for the report only.
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ themePerf: metrics }));
  });
});
