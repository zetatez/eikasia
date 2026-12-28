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
}

const STORAGE_KEY = "eikasia.web.prefs.v1";

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { theme: "system", colorscheme: null, fontSize: 13, defaultLayout: null, math: true, editor: "vim" };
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
    return {
      theme,
      colorscheme: typeof parsed.colorscheme === "string" ? parsed.colorscheme : null,
      fontSize,
      defaultLayout: typeof parsed.defaultLayout === "string" ? parsed.defaultLayout : null,
      math: typeof parsed.math === "boolean" ? parsed.math : true,
      editor: parsed.editor === "plain" ? "plain" : "vim",
    };
  } catch {
    return { theme: "system", colorscheme: null, fontSize: 13, defaultLayout: null, math: true, editor: "vim" };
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

  return { prefs, setTheme, setColorscheme, setFontSize, setDefaultLayout, setMath, setEditor };
}
