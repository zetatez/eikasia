import { afterEach, describe, expect, it } from "vitest";
import type { ThemeSlots, WebConfig } from "../api/web";
import { INHERIT_THEME, applyColorscheme } from "../theme";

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
    layouts: { enabled: ["buttom"], default: "buttom" },
    images: { max_prompt_images: 4, max_image_bytes: 1024 },
    features: {},
  };
}

afterEach(() => {
  for (const key of ["--bg", "--fg", "--text", "--border", "--border-strong", "--panel"]) {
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
});
