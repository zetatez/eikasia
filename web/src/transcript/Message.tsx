import { memo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { SummaryContent, TranscriptIcon } from "./icons";
import { Markdown } from "./Markdown";
import { attachmentUrl, type ImageAttachmentInfo } from "./utils";

export function ImageGrid({
  sessionId,
  images,
}: {
  sessionId: string;
  images?: ImageAttachmentInfo[] | null;
}) {
  if (!images || images.length === 0) return null;
  return (
    <div className="image-grid">
      {images.map((image, index) => {
        const url = attachmentUrl(sessionId, image);
        const label = image.path || image.blob || `image ${index + 1}`;
        if (!url) {
          return (
            <span key={index} className="image-placeholder" title={label}>
              🖼 {label}
            </span>
          );
        }
        return (
          <a
            key={index}
            className="image-link"
            href={url}
            target="_blank"
            rel="noreferrer"
            title={image.bytes ? `${label} · ${(image.bytes / 1024).toFixed(1)} KB` : label}
          >
            <img src={url} alt={label} loading="lazy" />
          </a>
        );
      })}
    </div>
  );
}

export const UserMessage = memo(function UserMessage({
  payload,
  sessionId,
  onOpenActions,
  actionsOpen = false,
  actionLabel,
}: {
  payload: Record<string, any>;
  sessionId: string;
  onOpenActions?: () => void;
  actionsOpen?: boolean;
  actionLabel?: string;
}) {
  const suppressClickRef = useRef(false);
  const relay = payload.origin === "relay";
  const text = typeof payload.text === "string" ? payload.text : "";
  if (relay) {
    return (
      <article className="msg msg-assistant msg-relay">
        <header className="msg-head">
          <span className="msg-author">relay</span>
          <span className="badge badge-neutral">worker report</span>
        </header>
        <Markdown text={text} sessionId={sessionId} />
        <ImageGrid sessionId={sessionId} images={payload.images} />
      </article>
    );
  }
  const onBubbleMouseDown = () => {
    const selection = window.getSelection?.();
    suppressClickRef.current = Boolean(
      selection && !selection.isCollapsed && selection.toString().trim(),
    );
  };
  const onBubbleClick = (event: MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (!onOpenActions) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("a, button, input, textarea, select, summary")) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    if (actionsOpen) return;
    onOpenActions();
  };
  const onBubbleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onOpenActions || actionsOpen) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpenActions();
  };
  return (
    <article
      className={`msg msg-user${onOpenActions ? " msg-user-actionable" : ""}`}
      aria-label="You"
      aria-haspopup={onOpenActions ? "dialog" : undefined}
      aria-expanded={onOpenActions ? actionsOpen : undefined}
      title={onOpenActions ? actionLabel : undefined}
      role={onOpenActions ? "button" : undefined}
      tabIndex={onOpenActions ? 0 : undefined}
      data-role="user"
      onMouseDown={onOpenActions ? onBubbleMouseDown : undefined}
      onClick={onBubbleClick}
      onKeyDown={onBubbleKeyDown}
    >
      {text ? <div className="msg-plain">{text}</div> : null}
      <ImageGrid sessionId={sessionId} images={payload.images} />
    </article>
  );
});

function UsageLine({ usage }: { usage?: Record<string, any> | null }) {
  if (!usage) return null;
  const input = usage.input_tokens ?? usage.prompt_tokens;
  const output = usage.output_tokens ?? usage.completion_tokens;
  if (input === undefined && output === undefined) return null;
  return (
    <span className="msg-usage muted tiny">
      {input !== undefined ? `${Number(input).toLocaleString()} in` : ""}
      {input !== undefined && output !== undefined ? " · " : ""}
      {output !== undefined ? `${Number(output).toLocaleString()} out` : ""}
    </span>
  );
}

export const AssistantMessage = memo(function AssistantMessage({
  payload,
  sessionId,
}: {
  payload: Record<string, any>;
  sessionId: string;
}) {
  const text = typeof payload.text === "string" ? payload.text : "";
  const reasoning = typeof payload.reasoning === "string" ? payload.reasoning : "";
  const images = Array.isArray(payload.images) ? payload.images : [];
  const cancelled = Boolean(payload.cancelled);
  const phase = typeof payload.phase === "string" ? payload.phase : "";
  if (!text && !reasoning && images.length === 0) return null;
  const children: ReactNode[] = [];
  return (
    <article className={`msg msg-assistant ${cancelled ? "cancelled" : ""}`}>
      <header className="msg-head">
        <span className="msg-author">eikasia</span>
        {phase === "commentary" ? (
          <span className="msg-phase muted tiny">
            <TranscriptIcon name="dot" />
            commentary
          </span>
        ) : null}
        {cancelled ? <span className="badge badge-warn">partial</span> : null}
        <UsageLine usage={payload.usage} />
      </header>
      {reasoning ? (
        <details className="reasoning">
          <summary><SummaryContent>Reasoning</SummaryContent></summary>
          <div className="reasoning-body">
            <Markdown text={reasoning} sessionId={sessionId} />
          </div>
        </details>
      ) : null}
      {text ? <Markdown text={text} sessionId={sessionId} /> : null}
      <ImageGrid sessionId={sessionId} images={images} />
      {children}
      {!text && cancelled ? <p className="muted small">Cancelled before any answer text was produced.</p> : null}
    </article>
  );
});

export const LiveAssistant = memo(function LiveAssistant({
  sessionId,
  text,
  reasoning,
  running,
}: {
  sessionId: string;
  text: string;
  reasoning: string;
  running: boolean;
}) {
  if (!text && !reasoning && !running) return null;
  // While a turn is still streaming, render plain text (already throttled by
  // LiveTranscript) instead of re-parsing Markdown + KaTeX on every update.
  // The finalized assistant_message event renders full Markdown once.
  const streaming = running;
  return (
    <article
      className="msg msg-assistant msg-live"
      aria-busy={streaming || undefined}
      aria-live={streaming ? "off" : "polite"}
    >
      <header className="msg-head">
        <span className="msg-author">eikasia</span>
        <span className="live-dot" aria-hidden="true" />
        <span className="muted tiny">{running ? "working" : "streaming"}</span>
        {streaming ? <span className="sr-only" role="status">Generating response…</span> : null}
      </header>
      {reasoning ? (
        <details className="reasoning" open>
          <summary><SummaryContent>Reasoning</SummaryContent></summary>
          <div className="reasoning-body">
            {streaming ? (
              <div className="msg-plain">{reasoning}</div>
            ) : (
              <Markdown text={reasoning} sessionId={sessionId} />
            )}
          </div>
        </details>
      ) : null}
      {text ? (
        <>
          {streaming ? (
            <div className="msg-plain live-plain">{text}</div>
          ) : (
            <Markdown text={text} sessionId={sessionId} />
          )}
          <span className="stream-cursor" aria-hidden="true" />
        </>
      ) : running ? (
        <div className="thinking-row">
          <span className="spinner" aria-hidden="true" /> Thinking…
        </div>
      ) : null}
    </article>
  );
});
