import type { WebConfig, ThemePalette } from "./api/web";

export const INHERIT_THEME = "inherit";

export function themePalettes(config: WebConfig | null): ThemePalette[] {
  if (!config?.themes) return [];
  return [...(config.themes.presets ?? []), ...(config.themes.custom ?? [])];
}

export function applyColorscheme(
  config: WebConfig | null,
  name: string | null | undefined,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const palette = themePalettes(config).find((item) => item.name === name);
  const reserved = [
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
  ];
  for (const key of reserved) root.style.removeProperty(key);
  if (!palette || name === INHERIT_THEME) return;
  const slots = palette.slots;
  const set = (key: string, value: string | null | undefined) => {
    if (value) root.style.setProperty(key, value);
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
}
