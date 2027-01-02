import type { WebConfig, ThemePalette } from "./api/web";

export const INHERIT_THEME = "inherit";

function relativeLuminance(hex: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const raw =
    match[1].length === 3
      ? match[1].split("").map((char) => char + char).join("")
      : match[1];
  const channels = [0, 2, 4].map((offset) => parseInt(raw.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(a: number, b: number): number {
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

function readableInkOn(fill: string): string | null {
  const luminance = relativeLuminance(fill);
  if (luminance === null) return null;
  const dark = relativeLuminance("#0b0d10")!;
  const light = relativeLuminance("#ffffff")!;
  return contrastRatio(luminance, dark) >= contrastRatio(luminance, light) ? "#0b0d10" : "#ffffff";
}

export function themePalettes(config: WebConfig | null): ThemePalette[] {
  if (!config?.themes) return [];
  return [...(config.themes.presets ?? []), ...(config.themes.custom ?? [])];
}

const RESERVED_TOKENS = [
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
] as const;

/** Resolve a palette name to its ordered CSS custom property assignments. */
function paletteTokens(config: WebConfig | null, name: string | null | undefined): Map<string, string> {
  const tokens = new Map<string, string>();
  const palette = themePalettes(config).find((item) => item.name === name);
  if (!palette || name === INHERIT_THEME) return tokens;
  const slots = palette.slots;
  const set = (key: string, value: string | null | undefined) => {
    if (value) tokens.set(key, value);
  };
  set("--bg", slots.background);
  if (slots.background) {
    set("--bg-elev", slots.panel ?? slots.background);
    set("--bg-elev-2", slots.panel ?? slots.background);
  }
  // The selected row must stay readable under any palette. Derive a paired
  // fill and foreground from the same palette's panel/background and ink
  // instead of inheriting a fixed fill from the built-in theme, which can
  // leave dark-on-dark or light-on-light text.
  if (slots.background || slots.panel) {
    const surface = slots.panel ?? slots.background;
    const ink = slots.normal ?? "var(--text)";
    const fill = `color-mix(in srgb, ${ink} 16%, ${surface})`;
    set("--bg-active", fill);
    set("--rail-selected-bg", fill);
    set("--rail-selected-fg", ink);
    set("--rail-selected-muted", `color-mix(in srgb, ${ink} 78%, ${surface})`);
  }
  if (slots.panel) {
    set("--bg-input", slots.panel);
    set("--bg-code", slots.panel);
  }
  set("--text", slots.normal);
  set("--text-2", slots.normal);
  set("--muted", slots.comment);
  set("--ok", slots.diff_add);
  set("--error", slots.error);
  if (slots.function) set("--accent", slots.function);
  const surface = slots.panel ?? slots.background;
  const ink = slots.normal ?? "var(--text)";
  if (surface) {
    const accent = slots.function ?? "var(--accent)";
    set("--accent-strong", `color-mix(in srgb, ${accent} 78%, ${ink})`);
    set("--accent-bg", `color-mix(in srgb, ${accent} 16%, transparent)`);
    set("--accent-border", `color-mix(in srgb, ${accent} 45%, transparent)`);
    set("--selection", `color-mix(in srgb, ${accent} 28%, transparent)`);
    if (slots.function) {
      const onAccent = readableInkOn(slots.function);
      if (onAccent) set("--on-accent", onAccent);
    }
    // The user bubble and its text are derived from the same palette surface
    // and ink so custom schemes cannot inherit a mismatched built-in bubble.
    set("--user-bubble", `color-mix(in srgb, ${accent} 14%, ${surface})`);
    set("--user-bubble-border", `color-mix(in srgb, ${accent} 34%, ${surface})`);
    set("--user-bubble-fg", ink);
    set("--user-bubble-muted", `color-mix(in srgb, ${ink} 80%, ${surface})`);
  }
  if (slots.diff_add) {
    set("--ok-bg", `color-mix(in srgb, ${slots.diff_add} 14%, transparent)`);
    set("--ok-border", `color-mix(in srgb, ${slots.diff_add} 40%, transparent)`);
  }
  if (slots.error) {
    set("--error-bg", `color-mix(in srgb, ${slots.error} 14%, transparent)`);
    set("--error-border", `color-mix(in srgb, ${slots.error} 45%, transparent)`);
    const onError = readableInkOn(slots.error);
    if (onError) set("--on-error", onError);
  }
  set("--warn-bg", "color-mix(in srgb, var(--warn) 14%, transparent)");
  set("--warn-border", "color-mix(in srgb, var(--warn) 42%, transparent)");
  // `--border` is the quiet tone: the palette's border slot when one is set,
  // otherwise its panel (border-strong also comes from panel).
  const border = slots.border ?? slots.panel;
  if (border) set("--border", border);
  if (slots.panel) set("--border-strong", slots.panel);
  // Input borders sit on the panel, so they cannot be the panel colour too;
  // lift the quiet border toward the palette's text colour.
  if (slots.panel) {
    const ink = slots.normal ?? "var(--text)";
    set("--border-input", `color-mix(in srgb, ${slots.border ?? slots.panel} 68%, ${ink})`);
    set("--border-pane", `color-mix(in srgb, ${slots.border ?? slots.panel} 62%, ${ink})`);
  }
  return tokens;
}

let cachedConfig: WebConfig | null = null;
let cachedTokens: Map<string, string> | null = null;
let cachedPaletteName: string | null | undefined;

function tokensFor(config: WebConfig | null, name: string | null | undefined): Map<string, string> {
  if (cachedTokens !== null && config === cachedConfig && name === cachedPaletteName) {
    return cachedTokens;
  }
  cachedConfig = config;
  cachedPaletteName = name;
  cachedTokens = paletteTokens(config, name);
  return cachedTokens;
}

export type ResolvedDocumentTheme = "github-dark" | "github-light";

function readDocumentTheme(): ResolvedDocumentTheme {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "light"
    ? "github-light"
    : "github-dark";
}

const themeSubscribers = new Set<() => void>();
let documentThemeObserver: MutationObserver | null = null;
let documentThemeSnapshot: ResolvedDocumentTheme = "github-dark";

function publishDocumentTheme(): void {
  const next = readDocumentTheme();
  if (next === documentThemeSnapshot) return;
  documentThemeSnapshot = next;
  for (const subscriber of [...themeSubscribers]) subscriber();
}

/**
 * One shared subscription for the resolved `html[data-theme]`. Every code
 * block and Mermaid diagram reads through this instead of creating its own
 * MutationObserver, so a theme switch wakes one observer, not hundreds.
 */
export function subscribeDocumentTheme(listener: () => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  if (themeSubscribers.size === 0) {
    documentThemeSnapshot = readDocumentTheme();
    if (typeof MutationObserver !== "undefined") {
      documentThemeObserver = new MutationObserver(publishDocumentTheme);
      documentThemeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
  }
  themeSubscribers.add(listener);
  // Catch a change that landed between render and subscription.
  publishDocumentTheme();
  return () => {
    themeSubscribers.delete(listener);
    if (themeSubscribers.size === 0 && documentThemeObserver) {
      documentThemeObserver.disconnect();
      documentThemeObserver = null;
    }
  };
}

export function getDocumentTheme(): ResolvedDocumentTheme {
  return readDocumentTheme();
}

let transitionTimer: number | null = null;

/** Suppress colour transitions briefly while a theme swap repaints. */
export function beginThemeSwitch(root: HTMLElement = document.documentElement): void {
  root.classList.add("theme-switching");
  if (typeof window !== "undefined") {
    if (transitionTimer !== null) window.clearTimeout(transitionTimer);
    transitionTimer = window.setTimeout(() => {
      root.classList.remove("theme-switching");
      transitionTimer = null;
    }, 220);
  }
}

/** Test-only reset for the palette/token and applied-theme caches. */
export function resetThemeCacheForTest(): void {
  cachedConfig = null;
  cachedTokens = null;
  cachedPaletteName = undefined;
  if (transitionTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(transitionTimer);
    transitionTimer = null;
  }
  if (typeof document !== "undefined") {
    document.documentElement.classList.remove("theme-switching");
  }
}

export function applyColorscheme(
  config: WebConfig | null,
  name: string | null | undefined,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const next = tokensFor(config, name);
  const style = root.style;
  let changed = false;
  for (const key of RESERVED_TOKENS) {
    const value = next.get(key);
    if (value === undefined) {
      if (style.getPropertyValue(key)) {
        style.removeProperty(key);
        changed = true;
      }
      continue;
    }
    if (style.getPropertyValue(key) === value) continue;
    style.setProperty(key, value);
    changed = true;
  }
  if (changed) beginThemeSwitch(root);
}
