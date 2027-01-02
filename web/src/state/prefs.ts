import { useCallback, useEffect, useRef, useState } from "react";
import { beginThemeSwitch } from "../theme";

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
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const lastSavedRef = useRef<string | null>(null);

  const save = useCallback((next: Prefs) => {
    setPrefsState(next);
    const serialized = JSON.stringify(next);
    if (serialized === lastSavedRef.current) return;
    lastSavedRef.current = serialized;
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch {
      // Preferences are best-effort; private mode may refuse writes.
    }
  }, []);

  const patch = useCallback(
    (update: Partial<Prefs>) => save({ ...prefsRef.current, ...update }),
    [save],
  );

  const setTheme = useCallback(
    (theme: ThemePreference) => patch({ theme }),
    [patch],
  );
  const setColorscheme = useCallback(
    (colorscheme: string | null) => patch({ colorscheme }),
    [patch],
  );
  const setFontSize = useCallback(
    (fontSize: number) =>
      patch({ fontSize: Math.min(20, Math.max(11, Math.round(fontSize))) }),
    [patch],
  );
  const setDefaultLayout = useCallback(
    (defaultLayout: string | null) => patch({ defaultLayout }),
    [patch],
  );
  const setMath = useCallback(
    (math: boolean) => patch({ math }),
    [patch],
  );
  const setEditor = useCallback(
    (editor: EditorFlavour) => patch({ editor }),
    [patch],
  );
  const setRailOpen = useCallback(
    (railOpen: boolean) => patch({ railOpen }),
    [patch],
  );
  const setRailWidth = useCallback(
    (railWidth: number | null) =>
      patch({
        railWidth: railWidth === null ? null : clampRailWidth(railWidth),
      }),
    [patch],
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
      const themeChanged = root.dataset.theme !== resolved;
      if (themeChanged) root.dataset.theme = resolved;
      if (root.dataset.themePreference !== prefs.theme) root.dataset.themePreference = prefs.theme;
      const fontSize = `${prefs.fontSize}px`;
      if (root.style.getPropertyValue("--transcript-font-size") !== fontSize) {
        root.style.setProperty("--transcript-font-size", fontSize);
      }
      if (root.style.colorScheme !== resolved) root.style.colorScheme = resolved;
      if (themeChanged) beginThemeSwitch(root);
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
