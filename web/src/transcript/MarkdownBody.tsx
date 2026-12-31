import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { blobUrl } from "../api/web";
import { baseUrl } from "../api/client";
import { useMathPrefs } from "../state/runtime";
import { CodeBlock } from "./CodeBlock";

interface MarkdownProps {
  text: string;
  sessionId?: string;
}

const REMARK_PLAIN = [remarkGfm];
const REHYPE_NONE: never[] = [];
const STREAM_THROTTLE_MS = 120;
const CACHE_LIMIT = 32;
const CACHE_BYTES = 2 * 1024 * 1024;
const CACHE_ENTRY_BYTES = 512 * 1024;

function MarkdownImage({ src, alt, sessionId }: { src?: string; alt?: string; sessionId?: string }) {
  if (!src) return null;
  let url: string | null = null;
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    url = src.startsWith("blob:") && !src.startsWith("blob:http") && sessionId
      ? blobUrl(sessionId, src.slice(5))
      : src;
  } else if (src.startsWith("/api/v1/blob/") || (src.startsWith("/") && !src.startsWith("//"))) {
    url = baseUrl() + src;
  }
  if (!url) {
    return <span className="inline-image-placeholder" title={src}>[image: {alt || src}]</span>;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="markdown-image-link">
      <img src={url} alt={alt || ""} loading="lazy" />
    </a>
  );
}

function flattenText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(flattenText).join("");
  if (children && typeof children === "object" && "props" in children) {
    return flattenText((children as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function escapedAt(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function findClosingDelimiter(text: string, from: number, delimiter: string): number {
  let index = text.indexOf(delimiter, from);
  while (index !== -1) {
    if (!escapedAt(text, index)) return index;
    index = text.indexOf(delimiter, index + 1);
  }
  return -1;
}

type Fence = { char: "`" | "~"; length: number; startLine: number };

function openingFence(line: string): Fence | null {
  const trimmed = line.trimStart();
  let length = 0;
  while (length < trimmed.length && (trimmed[length] === "`" || trimmed[length] === "~")) {
    length += 1;
  }
  if (length < 3) return null;
  const char = trimmed[0] as "`" | "~";
  if (char === "`" && trimmed.slice(length).includes("`")) return null;
  return { char, length, startLine: 0 };
}

function closesFence(line: string, fence: Fence): boolean {
  const trimmed = line.trimStart();
  let length = 0;
  while (length < trimmed.length && trimmed[length] === fence.char) length += 1;
  return length >= fence.length && trimmed.slice(length).trim() === "";
}

type LineScan = { math: boolean; pending: string | null };

function scanLineMath(line: string): LineScan {
  let pending: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "`" && !escapedAt(line, i)) {
      let run = 1;
      while (line[i + run] === "`") run += 1;
      const close = line.indexOf("`".repeat(run), i + run);
      if (close !== -1) {
        i = close + run - 1;
        continue;
      }
    }
    if (escapedAt(line, i)) continue;
    if (line[i] === "$") {
      if (line[i + 1] === "$") {
        const close = findClosingDelimiter(line, i + 2, "$$");
        if (close !== -1) return { math: true, pending: null };
        pending = "$$";
        i += 1;
        continue;
      }
      if (i + 1 >= line.length || /\s/.test(line[i + 1])) continue;
      for (let j = i + 1; j < line.length; j += 1) {
        if (
          line[j] === "$" &&
          !escapedAt(line, j) &&
          j > i + 1 &&
          !/\s/.test(line[j - 1]) &&
          !/\d/.test(line[j + 1] ?? "")
        ) {
          return { math: true, pending: null };
        }
      }
    }
    if (line[i] === "\\") {
      if (line[i + 1] === "(" || line[i + 1] === "[") {
        const close = line[i + 1] === "(" ? "\\)" : "\\]";
        if (findClosingDelimiter(line, i + 2, close) !== -1) {
          return { math: true, pending: null };
        }
        pending = close;
      }
    }
  }
  return { math: false, pending };
}

/** Detect math delimiters outside fenced and inline code. */
export function hasMathSyntax(text: string): boolean {
  let fence: Fence | null = null;
  let pending: string | null = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    const opening = openingFence(line);
    if (opening) {
      fence = opening;
      continue;
    }
    if (pending) {
      if (findClosingDelimiter(line, 0, pending) !== -1) return true;
      continue;
    }
    const scan = scanLineMath(line);
    if (scan.math) return true;
    pending = scan.pending;
  }
  return false;
}

function unclosedFenceTail(text: string): { startLine: number; tail: string } | null {
  const lines = text.split("\n");
  let fence: Fence | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (!fence) {
      const opening = openingFence(lines[i]);
      if (opening) fence = { ...opening, startLine: i + 1 };
    } else if (closesFence(lines[i], fence)) {
      fence = null;
    }
  }
  return fence ? { startLine: fence.startLine, tail: lines.slice(fence.startLine).join("\n") } : null;
}

function isOpenFence(
  code: string,
  node: { position?: { start?: { line?: number } } } | undefined,
  openFence: { startLine: number; tail: string } | null,
): boolean {
  if (!openFence) return false;
  const startLine = node?.position?.start?.line;
  if (typeof startLine === "number") return startLine === openFence.startLine;
  return code.replace(/\n$/, "") === openFence.tail.replace(/\n$/, "");
}

type MathPlugins = { remarkMath: any; rehypeKatex: any };
let mathPluginsPromise: Promise<MathPlugins> | null = null;

function loadMathPlugins(): Promise<MathPlugins> {
  if (!mathPluginsPromise) {
    mathPluginsPromise = Promise.all([
      import("remark-math"),
      import("rehype-katex"),
      import("katex/dist/katex.min.css").catch((error) => {
        // Math still renders through rehype-katex, but without the stylesheet
        // formulas look broken; surface the failure instead of hiding it.
        console.warn("KaTeX stylesheet failed to load; math renders unstyled", error);
        return undefined;
      }),
    ])
      .then(([math, katex]) => ({ remarkMath: math.default, rehypeKatex: katex.default }))
      .catch((error) => {
        mathPluginsPromise = null;
        throw error;
      });
  }
  return mathPluginsPromise;
}

type CachedNode = { node: ReactNode; bytes: number; lastUsed: number };
const resultCache = new Map<string, CachedNode>();
let resultBytes = 0;

function readResult(key: string): ReactNode | undefined {
  const hit = resultCache.get(key);
  if (!hit) return undefined;
  hit.lastUsed = Date.now();
  resultCache.delete(key);
  resultCache.set(key, hit);
  return hit.node;
}

function storeResult(key: string, node: ReactNode, source: string): void {
  const bytes = (key.length + source.length) * 2 + 1024;
  if (bytes > CACHE_ENTRY_BYTES) return;
  const old = resultCache.get(key);
  if (old) {
    resultBytes -= old.bytes;
    resultCache.delete(key);
  }
  while (resultCache.size >= CACHE_LIMIT || resultBytes + bytes > CACHE_BYTES) {
    const first = resultCache.keys().next().value;
    if (first === undefined) break;
    const evicted = resultCache.get(first);
    if (evicted) resultBytes -= evicted.bytes;
    resultCache.delete(first);
  }
  resultCache.set(key, { node, bytes, lastUsed: Date.now() });
  resultBytes += bytes;
}

export function clearMarkdownCache(): void {
  resultCache.clear();
  resultBytes = 0;
}

export function markdownCacheStats(): { size: number; bytes: number } {
  return { size: resultCache.size, bytes: resultBytes };
}

function MarkdownBody({ text, sessionId }: MarkdownProps) {
  const math = useMathPrefs();
  const [plugins, setPlugins] = useState<MathPlugins | null>(null);
  const [shown, setShown] = useState(text);
  const lastRender = useRef(0);
  const openFenceRef = useRef<{ startLine: number; tail: string } | null>(null);
  const hasMath = useMemo(() => hasMathSyntax(shown), [shown]);
  openFenceRef.current = useMemo(() => unclosedFenceTail(shown), [shown]);

  useEffect(() => {
    if (text === shown) return;
    const elapsed = Date.now() - lastRender.current;
    const commit = () => {
      lastRender.current = Date.now();
      setShown(text);
    };
    if (lastRender.current === 0 || elapsed >= STREAM_THROTTLE_MS) {
      commit();
      return;
    }
    const timer = setTimeout(commit, STREAM_THROTTLE_MS - elapsed);
    return () => clearTimeout(timer);
  }, [text, shown]);

  useEffect(() => {
    if (!math || !hasMath || plugins) return;
    let active = true;
    void loadMathPlugins()
      .then((loaded) => {
        if (active) setPlugins(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [math, hasMath, plugins]);

  const components = useMemo(
    () => ({
      code({ className, children, node, ...props }: any) {
        const match = /language-(\S+)/.exec(className ?? "");
        const raw = flattenText(children);
        const closed = !isOpenFence(raw, node, openFenceRef.current);
        if (match) {
          return (
            <CodeBlock
              code={raw.replace(/\n$/, "")}
              lang={match[1]}
              closed={closed}
            />
          );
        }
        if (raw.includes("\n")) {
          return <CodeBlock code={raw.replace(/\n$/, "")} closed={closed} />;
        }
        return (
          <code className="inline-code" {...props}>
            {children}
          </code>
        );
      },
      pre({ children }: any) {
        return <>{children}</>;
      },
      img({ src, alt }: any) {
        return (
          <MarkdownImage
            src={typeof src === "string" ? src : undefined}
            alt={alt}
            sessionId={sessionId}
          />
        );
      },
      a({ href, children }: any) {
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        );
      },
    }),
    [sessionId],
  );

  const mathReady = Boolean(math && hasMath && plugins);
  const cacheKey = `${sessionId ?? ""}\u0000${math}\u0000${hasMath}\u0000${
    mathReady ? "math" : "plain"
  }\u0000${shown}`;
  const cached = readResult(cacheKey);
  if (cached) return cached;

  const remarkPlugins = mathReady ? [remarkGfm, plugins!.remarkMath] : REMARK_PLAIN;
  const rehypePlugins = mathReady ? [plugins!.rehypeKatex] : REHYPE_NONE;
  const rendered = (
    <ReactMarkdown
      skipHtml
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {shown}
    </ReactMarkdown>
  );
  storeResult(cacheKey, rendered, shown);
  return rendered;
}

export default memo(MarkdownBody);
