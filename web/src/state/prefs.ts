import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";

export type EditorFlavour = "vim" | "plain";

export interface Prefs {
  theme: ThemePreference;
  colorscheme: string | null;
  fontSize: number;
  defaultLayout: string | null;
  math: boolean;
  editor: EditorFlavour;
  /** Sidebar visibility; closed on a first visit and remembered after toggling. */
  railOpen: boolean;
  /** Custom sidebar width in px; null means the default `--rail-width`. */
  railWidth: number | null;
}

const STORAGE_KEY = "eikasia.web.prefs.v1";

export const RAIL_DEFAULT_WIDTH = 220;
export const RAIL_MIN_WIDTH = 180;
export const RAIL_MAX_WIDTH = 480;
export const RAIL_MAX_VIEWPORT_RATIO = 0.45;

function viewportWidthFor(viewportWidth?: number): number {
  if (typeof viewportWidth === "number") return viewportWidth;
  return typeof window !== "undefined" && typeof window.innerWidth === "number"
    ? window.innerWidth
    : 1280;
}

/** Upper bound for the sidebar width: the smaller of 480px and 45vw. */
export function railMaxWidth(viewportWidth?: number): number {
  const viewport = viewportWidthFor(viewportWidth);
  return Math.max(
    RAIL_MIN_WIDTH,
    Math.min(RAIL_MAX_WIDTH, Math.floor(viewport * RAIL_MAX_VIEWPORT_RATIO)),
  );
}

/** Clamp a requested sidebar width to the usable range for this viewport. */
export function clampRailWidth(width: number, viewportWidth?: number): number {
  const max = railMaxWidth(viewportWidth);
  const rounded = Number.isFinite(width) ? Math.round(width) : RAIL_DEFAULT_WIDTH;
  return Math.min(max, Math.max(RAIL_MIN_WIDTH, rounded));
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        theme: "system",
        colorscheme: null,
        fontSize: 13,
        defaultLayout: null,
        math: true,
        editor: "vim",
        railOpen: false,
        railWidth: null,
      };
    }
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    const theme =
      parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
        ? parsed.theme
        : "system";
    const fontSize =
      typeof parsed.fontSize === "number" && Number.isFinite(parsed.fontSize)
        ? Math.min(20, Math.max(11, Math.round(parsed.fontSize)))
        : 13;
    const railWidth =
      typeof parsed.railWidth === "number" && Number.isFinite(parsed.railWidth)
        ? clampRailWidth(parsed.railWidth)
        : null;
    return {
      theme,
      colorscheme: typeof parsed.colorscheme === "string" ? parsed.colorscheme : null,
      fontSize,
      defaultLayout: typeof parsed.defaultLayout === "string" ? parsed.defaultLayout : null,
      math: typeof parsed.math === "boolean" ? parsed.math : true,
      editor: parsed.editor === "plain" ? "plain" : "vim",
      railOpen: parsed.railOpen === true,
      railWidth,
    };
  } catch {
    return {
      theme: "system",
      colorscheme: null,
      fontSize: 13,
      defaultLayout: null,
      math: true,
      editor: "vim",
      railOpen: false,
      railWidth: null,
    };
  }
}

export function usePrefs() {
  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs());

  const save = useCallback((next: Prefs) => {
    setPrefsState(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Preferences are best-effort; private mode may refuse writes.
    }
  }, []);

  const setTheme = useCallback(
    (theme: ThemePreference) => save({ ...prefs, theme }),
    [prefs, save],
  );
  const setColorscheme = useCallback(
    (colorscheme: string | null) => save({ ...prefs, colorscheme }),
    [prefs, save],
  );
  const setFontSize = useCallback(
    (fontSize: number) =>
      save({ ...prefs, fontSize: Math.min(20, Math.max(11, Math.round(fontSize))) }),
    [prefs, save],
  );
  const setDefaultLayout = useCallback(
    (defaultLayout: string | null) => save({ ...prefs, defaultLayout }),
    [prefs, save],
  );
  const setMath = useCallback(
    (math: boolean) => save({ ...prefs, math }),
    [prefs, save],
  );
  const setEditor = useCallback(
    (editor: EditorFlavour) => save({ ...prefs, editor }),
    [prefs, save],
  );
  const setRailOpen = useCallback(
    (railOpen: boolean) => save({ ...prefs, railOpen }),
    [prefs, save],
  );
  const setRailWidth = useCallback(
    (railWidth: number | null) =>
      save({
        ...prefs,
        railWidth: railWidth === null ? null : clampRailWidth(railWidth),
      }),
    [prefs, save],
  );

  useEffect(() => {
    const root = document.documentElement;
    const resolve = () => {
      if (prefs.theme === "system") {
        const dark =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches;
        return dark ? "dark" : "light";
      }
      return prefs.theme;
    };
    const apply = () => {
      const resolved = resolve();
      root.dataset.theme = resolved;
      root.dataset.themePreference = prefs.theme;
      root.style.setProperty("--transcript-font-size", `${prefs.fontSize}px`);
      root.style.colorScheme = resolved;
    };
    apply();
    if (prefs.theme !== "system" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [prefs.theme, prefs.fontSize]);

  return {
    prefs,
    setTheme,
    setColorscheme,
    setFontSize,
    setDefaultLayout,
    setMath,
    setEditor,
    setRailOpen,
    setRailWidth,
  };
}
