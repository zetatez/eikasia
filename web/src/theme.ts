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
    "--bg-input",
    "--bg-code",
    "--text",
    "--text-2",
    "--muted",
    "--ok",
    "--error",
    "--border",
    "--border-strong",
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
  if (slots.panel) set("--border-strong", slots.panel);
  // `--border` is the quiet tone: the palette's border slot when one is set,
  // otherwise its panel (border-strong also comes from panel).
  const border = slots.border ?? slots.panel;
  if (border) set("--border", border);
}
