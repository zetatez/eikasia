import { memo, useMemo, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { blobUrl } from "../api/web";
import { baseUrl } from "../api/client";
import { useMathPrefs } from "../state/runtime";
import { CodeBlock } from "./CodeBlock";

interface MarkdownProps {
  text: string;
  sessionId?: string;
}

const REMARK_PLAIN = [remarkGfm];
const REMARK_MATH = [remarkGfm, remarkMath];
const REHYPE_MATH = [rehypeKatex];
const REHYPE_NONE: never[] = [];

function MarkdownImage({
  src,
  alt,
  sessionId,
}: {
  src?: string;
  alt?: string;
  sessionId?: string;
}) {
  if (!src) return null;
  let url: string | null = null;
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    if (src.startsWith("blob:") && !src.startsWith("blob:http")) {
      url = sessionId ? blobUrl(sessionId, src.slice(5)) : null;
    } else {
      url = src;
    }
  } else if (src.startsWith("/api/v1/blob/")) {
    url = baseUrl() + src;
  } else if (src.startsWith("/") && !src.startsWith("//")) {
    url = baseUrl() + src;
  }
  if (!url) {
    return (
      <span className="inline-image-placeholder" title={src}>
        [image: {alt || src}]
      </span>
    );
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

function MarkdownBody({ text, sessionId }: MarkdownProps) {
  const math = useMathPrefs();
  // Element types stay stable across renders so CodeBlock keeps its state when
  // the surrounding message re-renders.
  const components = useMemo(
    () => ({
      code({ className, children, ...props }: any) {
        const match = /language-(\S+)/.exec(className ?? "");
        const raw = flattenText(children);
        if (match) {
          return <CodeBlock code={raw.replace(/\n$/, "")} lang={match[1]} />;
        }
        if (raw.includes("\n")) {
          return <CodeBlock code={raw.replace(/\n$/, "")} />;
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
  return (
    <ReactMarkdown
      skipHtml
      remarkPlugins={math ? REMARK_MATH : REMARK_PLAIN}
      rehypePlugins={math ? REHYPE_MATH : REHYPE_NONE}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
}

export default memo(MarkdownBody);
