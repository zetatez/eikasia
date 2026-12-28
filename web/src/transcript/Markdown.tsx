import { Suspense, lazy, memo } from "react";

// react-markdown and KaTeX dominate the bundle; load them on first message so
// the shell and login screen stay small.
const MarkdownBody = lazy(() => import("./MarkdownBody"));

interface MarkdownProps {
  text: string;
  sessionId?: string;
}

function MarkdownComponent({ text, sessionId }: MarkdownProps) {
  return (
    <div className="markdown">
      <Suspense fallback={<span className="muted small">{text}</span>}>
        <MarkdownBody text={text} sessionId={sessionId} />
      </Suspense>
    </div>
  );
}

export const Markdown = memo(MarkdownComponent);
