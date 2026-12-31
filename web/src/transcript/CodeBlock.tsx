import { useEffect, useId, useState } from "react";

const SUPPORTED = new Set([
  "bash",
  "sh",
  "shell",
  "zsh",
  "json",
  "toml",
  "yaml",
  "yml",
  "typescript",
  "ts",
  "tsx",
  "javascript",
  "js",
  "jsx",
  "rust",
  "rs",
  "python",
  "py",
  "css",
  "html",
  "markdown",
  "md",
  "diff",
  "sql",
  "go",
  "c",
  "cpp",
  "java",
  "text",
  "txt",
  "plain",
]);

/** Follow the html[data-theme] attribute written by the prefs store. */
function useResolvedTheme(): "github-dark" | "github-light" {
  const [theme, setTheme] = useState<"github-dark" | "github-light">(() =>
    typeof document !== "undefined" && document.documentElement.dataset.theme === "light"
      ? "github-light"
      : "github-dark",
  );
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const read = () =>
      setTheme(document.documentElement.dataset.theme === "light" ? "github-light" : "github-dark");
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

type CoreHighlighter = {
  codeToHtml: (
    code: string,
    options: { lang: string; theme: string },
  ) => string;
  loadLanguage: (language: unknown) => Promise<void>;
  loadTheme: (theme: unknown) => Promise<void>;
  getLoadedLanguages: () => string[];
};
let highlighterPromise: Promise<CoreHighlighter> | null = null;
const loadedLanguages = new Set<string>();
const loadedThemes = new Set<string>();
const languageLoads = new Map<string, Promise<void>>();
const themeLoads = new Map<string, Promise<void>>();
/** Highlighted HTML by theme/lang/code so re-renders and theme toggles reuse work. */
const highlightCache = new Map<string, { html: string; bytes: number }>();
const HIGHLIGHT_CACHE_LIMIT = 200;
const HIGHLIGHT_CACHE_BYTES = 2 * 1024 * 1024;
const HIGHLIGHT_ENTRY_BYTES = 256 * 1024;
let highlightCacheBytes = 0;

function cacheKey(theme: string, lang: string, code: string): string {
  return `${theme}\u0000${lang}\u0000${code}`;
}

function entryBytes(key: string, html: string): number {
  return (key.length + html.length) * 2;
}

function readHighlight(key: string): string | undefined {
  const hit = highlightCache.get(key);
  if (hit === undefined) return undefined;
  // Refresh recency for LRU eviction.
  highlightCache.delete(key);
  highlightCache.set(key, hit);
  return hit.html;
}

export function clearHighlightCache(): void {
  highlightCache.clear();
  highlightCacheBytes = 0;
}

/** Test-only view of cache recency/byte accounting. */
export function highlightCacheStats(): { size: number; bytes: number; keys: string[] } {
  return {
    size: highlightCache.size,
    bytes: highlightCacheBytes,
    keys: [...highlightCache.keys()],
  };
}

/** Test-only cache insert; runs the same LRU + byte-budget eviction as live hits. */
export function putHighlightForTest(theme: string, lang: string, code: string, html: string): void {
  rememberHighlight(cacheKey(theme, lang, code), html);
}

export function getHighlightForTest(theme: string, lang: string, code: string): string | undefined {
  return readHighlight(cacheKey(theme, lang, code));
}

function rememberHighlight(key: string, html: string): void {
  const bytes = entryBytes(key, html);
  if (bytes > HIGHLIGHT_ENTRY_BYTES) return;
  const existing = highlightCache.get(key);
  if (existing) {
    highlightCacheBytes -= existing.bytes;
    highlightCache.delete(key);
  }
  while (
    highlightCache.size >= HIGHLIGHT_CACHE_LIMIT ||
    highlightCacheBytes + bytes > HIGHLIGHT_CACHE_BYTES
  ) {
    const oldest = highlightCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = highlightCache.get(oldest);
    if (evicted) highlightCacheBytes -= evicted.bytes;
    highlightCache.delete(oldest);
  }
  highlightCache.set(key, { html, bytes });
  highlightCacheBytes += bytes;
}

const LANGUAGE_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  bash: () => import("shiki/dist/langs/bash.mjs"),
  json: () => import("shiki/dist/langs/json.mjs"),
  toml: () => import("shiki/dist/langs/toml.mjs"),
  yaml: () => import("shiki/dist/langs/yaml.mjs"),
  typescript: () => import("shiki/dist/langs/typescript.mjs"),
  tsx: () => import("shiki/dist/langs/tsx.mjs"),
  javascript: () => import("shiki/dist/langs/javascript.mjs"),
  jsx: () => import("shiki/dist/langs/jsx.mjs"),
  rust: () => import("shiki/dist/langs/rust.mjs"),
  python: () => import("shiki/dist/langs/python.mjs"),
  css: () => import("shiki/dist/langs/css.mjs"),
  html: () => import("shiki/dist/langs/html.mjs"),
  markdown: () => import("shiki/dist/langs/markdown.mjs"),
  diff: () => import("shiki/dist/langs/diff.mjs"),
  sql: () => import("shiki/dist/langs/sql.mjs"),
  go: () => import("shiki/dist/langs/go.mjs"),
  c: () => import("shiki/dist/langs/c.mjs"),
  cpp: () => import("shiki/dist/langs/cpp.mjs"),
  java: () => import("shiki/dist/langs/java.mjs"),
};

const THEME_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  "github-dark": () => import("shiki/dist/themes/github-dark.mjs"),
  "github-light": () => import("shiki/dist/themes/github-light.mjs"),
};

function loadHighlighter(): Promise<CoreHighlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import("shiki/core")
      .then(async (shiki) => {
        // The pure-JS regex engine avoids shipping/initialising the ~600KB
        // Oniguruma WASM module; forgiving mode keeps grammars that use a few
        // Oniguruma-only constructs from failing the whole snippet.
        const engine = await import("shiki/engine/javascript").then((mod) =>
          mod.createJavaScriptRegexEngine({ forgiving: true }),
        );
        return (await shiki.createHighlighterCore({
          themes: [],
          langs: [],
          engine,
        })) as unknown as CoreHighlighter;
      })
      .catch((error) => {
        highlighterPromise = null;
        throw error;
      });
  }
  return highlighterPromise;
}

async function highlightCode(code: string, lang: string, theme: string): Promise<string> {
  const key = cacheKey(theme, lang, code);
  const hit = readHighlight(key);
  if (hit !== undefined) return hit;
  const highlighter = await loadHighlighter();
  const canonical = normalizeLang(lang);
  const loader = CANONICAL_SUPPORTED.has(canonical) ? LANGUAGE_LOADERS[canonical] : undefined;
  if (loader && !loadedLanguages.has(canonical)) {
    // Several code blocks can mount together in one transcript; share one
    // in-flight grammar load instead of importing/registering it repeatedly.
    let pending = languageLoads.get(canonical);
    if (!pending) {
      pending = loader()
        .then(async (module) => {
          await highlighter.loadLanguage(module.default);
          loadedLanguages.add(canonical);
        })
        .finally(() => {
          languageLoads.delete(canonical);
        });
      languageLoads.set(canonical, pending);
    }
    await pending;
  }
  const themeLoader = THEME_LOADERS[theme];
  if (themeLoader && !loadedThemes.has(theme)) {
    let pending = themeLoads.get(theme);
    if (!pending) {
      pending = themeLoader()
        .then(async (module) => {
          await highlighter.loadTheme(module.default);
          loadedThemes.add(theme);
        })
        .finally(() => {
          themeLoads.delete(theme);
        });
      themeLoads.set(theme, pending);
    }
    await pending;
  }
  const html = highlighter.codeToHtml(code, {
    lang: loader ? canonical : "text",
    theme,
  });
  rememberHighlight(key, html);
  return html;
}

const CANONICAL_SUPPORTED = new Set(Object.keys(LANGUAGE_LOADERS));

function normalizeLang(lang: string): string {
  const lower = lang.toLowerCase().trim();
  if (lower === "sh" || lower === "shell" || lower === "zsh") return "bash";
  if (lower === "yml") return "yaml";
  if (lower === "js") return "javascript";
  if (lower === "ts") return "typescript";
  if (lower === "rs") return "rust";
  if (lower === "py") return "python";
  if (lower === "md") return "markdown";
  if (lower === "txt" || lower === "plain") return "text";
  return lower;
}

export function CodeBlock({
  code,
  lang = "",
  closed = true,
}: {
  code: string;
  lang?: string;
  closed?: boolean;
}) {
  const normalized = normalizeLang(lang);
  const theme = useResolvedTheme();
  const currentKey = cacheKey(theme, normalized, code);
  const initial =
    normalized === "mermaid" || !closed
      ? undefined
      : readHighlight(currentKey);
  const [state, setState] = useState<{ key: string; html: string | null }>(() => ({
    key: currentKey,
    html: initial ?? null,
  }));
  useEffect(() => {
    if (normalized === "mermaid" || !closed) {
      setState((prev) => (prev.key === currentKey && prev.html === null
        ? prev
        : { key: currentKey, html: null }));
      return;
    }
    let cancelled = false;
    const hit = readHighlight(currentKey);
    if (hit !== undefined) {
      setState((prev) => (prev.key === currentKey && prev.html === hit
        ? prev
        : { key: currentKey, html: hit }));
      return () => {
        cancelled = true;
      };
    }
    // Miss: drop the previous snippet's HTML so a re-render with new code/theme
    // never flashes the old highlight before the new one resolves.
    setState((prev) =>
      prev.key === currentKey && prev.html === null ? prev : { key: currentKey, html: null },
    );
    highlightCode(code, normalized, theme)
      .then((result) => {
        if (!cancelled) {
          setState((prev) =>
            prev.key === currentKey && prev.html === result
              ? prev
              : { key: currentKey, html: result },
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) =>
            prev.key === currentKey && prev.html === null ? prev : { key: currentKey, html: null },
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, normalized, theme, closed, currentKey]);

  if (normalized === "mermaid") return <MermaidBlock code={code} />;
  const html = closed && state.key === currentKey ? state.html : null;

  return (
    <div className="code-block">
      <div className="code-head">
        <span>{normalized && normalized !== "text" ? normalized : "code"}</span>
        <button
          type="button"
          className="ghost tiny"
          onClick={() => void navigator.clipboard?.writeText(code).catch(() => undefined)}
        >
          Copy
        </button>
      </div>
      {html ? (
        <div className="code-highlight" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="code-plain" aria-label="plain code">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

export function MermaidBlock({ code }: { code: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const theme = useResolvedTheme();
  const [svg, setSvg] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSvg("");
    setError(null);
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        const dark = theme === "github-dark";
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
        });
        const rendered = await mermaid.render(`eikasia-mermaid-${id}-${dark ? "d" : "l"}`, code);
        if (!cancelled) {
          setSvg(rendered.svg);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, id, theme]);

  if (error) {
    return (
      <div className="mermaid-error">
        <div className="muted small">Mermaid diagram could not be rendered</div>
        <pre>{code}</pre>
        <div className="form-error small">{error}</div>
      </div>
    );
  }
  if (!svg) return <div className="mermaid-loading muted small">Rendering diagram…</div>;
  return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}