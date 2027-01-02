import { afterEach, describe, expect, it } from "vitest";
import type { ThemeSlots, WebConfig } from "../api/web";
import { INHERIT_THEME, applyColorscheme, resetThemeCacheForTest } from "../theme";

function configWith(slots: ThemeSlots): WebConfig {
  return {
    version: "0.0.0",
    themes: {
      current: "test",
      presets: [
        {
          name: "test",
          description: "test palette",
          slots,
        },
      ],
      custom: [],
    },
    layouts: { enabled: ["stack-up"], default: "stack-up" },
    images: { max_prompt_images: 4, max_image_bytes: 1024 },
    features: {},
  };
}

afterEach(() => {
  resetThemeCacheForTest();
  for (const key of [
    "--bg",
    "--fg",
    "--text",
    "--border",
    "--border-strong",
    "--border-input",
    "--border-pane",
    "--bg-input",
    "--panel",
    "--bg-active",
    "--rail-selected-bg",
    "--rail-selected-fg",
    "--rail-selected-muted",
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
  ]) {
    document.documentElement.style.removeProperty(key);
  }
});

describe("applyColorscheme", () => {
  it("maps the border slot onto --border and clears it back to inherit", () => {
    const config = configWith({
      background: "#0b0f14",
      normal: "#e6edf3",
      panel: "#1c2430",
      border: "#123456",
    });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--border")).toBe("#123456");
    expect(style.getPropertyValue("--border-strong")).toBe("#1c2430");
    expect(style.getPropertyValue("--bg")).toBe("#0b0f14");

    applyColorscheme(config, INHERIT_THEME);
    expect(style.getPropertyValue("--border")).toBe("");
    expect(style.getPropertyValue("--border-strong")).toBe("");
    expect(style.getPropertyValue("--bg")).toBe("");
  });

  it("falls back to panel for --border when the palette has no border slot", () => {
    const config = configWith({ background: "#111111", panel: "#222222" });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--border")).toBe("#222222");
    applyColorscheme(config, null);
    expect(style.getPropertyValue("--border")).toBe("");
  });

  it("treats ThemeSlots.border as optional and reads it directly when present", () => {
    const withoutBorder: ThemeSlots = { background: "#101010", panel: "#2a2a2a" };
    applyColorscheme(configWith(withoutBorder), "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--border")).toBe("#2a2a2a");
    expect(style.getPropertyValue("--border-strong")).toBe("#2a2a2a");

    const withBorder: ThemeSlots = { background: "#101010", panel: "#2a2a2a", border: "#3c3c3c" };
    applyColorscheme(configWith(withBorder), "test");
    expect(style.getPropertyValue("--border")).toBe("#3c3c3c");
    expect(style.getPropertyValue("--border-strong")).toBe("#2a2a2a");
  });

  it("keeps --border-input distinct from --bg-input for a palette whose panel is the input fill", () => {
    const config = configWith({ background: "#0b0f14", normal: "#e6edf3", panel: "#1c2430" });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    const inputBorder = style.getPropertyValue("--border-input");
    expect(inputBorder).toMatch(/^color-mix\(in srgb, #1c2430 68%, #e6edf3\)$/);
    expect(inputBorder).not.toBe(style.getPropertyValue("--bg-input"));
    expect(style.getPropertyValue("--bg-input")).toBe("#1c2430");
  });

  it("falls back to the page text token when a palette has no normal slot", () => {
    const config = configWith({ background: "#0b0f14", panel: "#1c2430" });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--border-input")).toBe(
      "color-mix(in srgb, #1c2430 68%, var(--text))",
    );
  });

  it("keeps --border-pane distinct from the pane fill so every pane has a visible frame", () => {
    const config = configWith({ background: "#000000", normal: "#d0d0d0", panel: "#141414" });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--border-pane")).toBe(
      "color-mix(in srgb, #141414 62%, #d0d0d0)",
    );
    expect(style.getPropertyValue("--border-pane")).not.toBe(style.getPropertyValue("--bg-elev"));
    expect(style.getPropertyValue("--border-pane")).not.toBe(style.getPropertyValue("--bg"));
    applyColorscheme(config, INHERIT_THEME);
    expect(style.getPropertyValue("--border-pane")).toBe("");
  });

  it("derives a paired, readable rail selection from the palette instead of a fixed fill", () => {
    const dark = configWith({
      background: "#0b0f14",
      normal: "#e6edf3",
      panel: "#1c2430",
      border: "#123456",
    });
    applyColorscheme(dark, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--bg-active")).toBe(
      "color-mix(in srgb, #e6edf3 16%, #1c2430)",
    );
    expect(style.getPropertyValue("--rail-selected-bg")).toBe(
      "color-mix(in srgb, #e6edf3 16%, #1c2430)",
    );
    expect(style.getPropertyValue("--rail-selected-fg")).toBe("#e6edf3");
    expect(style.getPropertyValue("--rail-selected-muted")).toBe(
      "color-mix(in srgb, #e6edf3 78%, #1c2430)",
    );
    expect(style.getPropertyValue("--rail-selected-bg")).not.toBe(
      style.getPropertyValue("--bg-elev"),
    );

    const light = configWith({
      background: "#ffffff",
      normal: "#111111",
      panel: "#f4f4f4",
    });
    applyColorscheme(light, "test");
    expect(style.getPropertyValue("--rail-selected-bg")).toBe(
      "color-mix(in srgb, #111111 16%, #f4f4f4)",
    );
    expect(style.getPropertyValue("--rail-selected-fg")).toBe("#111111");

    applyColorscheme(light, INHERIT_THEME);
    expect(style.getPropertyValue("--bg-active")).toBe("");
    expect(style.getPropertyValue("--rail-selected-bg")).toBe("");
    expect(style.getPropertyValue("--rail-selected-fg")).toBe("");
    expect(style.getPropertyValue("--rail-selected-muted")).toBe("");
  });

  it("derives matching user bubble, accent and status tokens for a custom palette", () => {
    const config = configWith({
      background: "#ffffff",
      normal: "#111111",
      panel: "#f4f4f4",
      function: "#1d4ed8",
      error: "#a61f1b",
      diff_add: "#146c43",
    });
    applyColorscheme(config, "test");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--user-bubble-fg")).toBe("#111111");
    expect(style.getPropertyValue("--user-bubble")).toContain("color-mix");
    expect(style.getPropertyValue("--accent-strong")).toContain("color-mix");
    expect(style.getPropertyValue("--on-accent")).toBe("#ffffff");
    expect(style.getPropertyValue("--on-error")).toBe("#ffffff");
    applyColorscheme(config, INHERIT_THEME);
    expect(style.getPropertyValue("--user-bubble-fg")).toBe("");
    expect(style.getPropertyValue("--on-accent")).toBe("");
  });
});
