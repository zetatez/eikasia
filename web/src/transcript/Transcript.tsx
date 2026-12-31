import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Event as SessionEvent } from "../../../clients/ts/src/index.ts";
import type { ToolStatus } from "../state/store";
import { shallowEqual, useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { transcriptIndexFor, type TranscriptIndexCache } from "../state/store";
import { useStreaming } from "../state/streaming";
import { AssistantMessage, LiveAssistant, UserMessage } from "./Message";
import { ToolCard, ToolResultCard } from "./ToolCard";
import { ApprovalCard } from "./ApprovalCard";
import { InputCard } from "./InputCard";
import { DiffView, HunkPreview } from "./DiffView";
import { SummaryContent, TranscriptIcon, type TranscriptIconName } from "./icons";
import { Markdown } from "./Markdown";
import { compactJson } from "./utils";
import { CoordinatorWorkers } from "./CoordinatorWorkers";

export function eventSearchText(event: SessionEvent, resultOutput: string): string {
  const payload = event.payload as Record<string, any>;
  const pieces: string[] = [event.kind];
  for (const key of ["text", "output", "message", "summary", "path", "command", "question", "prompt", "reason", "content"]) {
    const value = payload?.[key];
    if (typeof value === "string") pieces.push(value);
  }
  if (event.kind === "tool_call") {
    pieces.push(String(payload?.tool ?? ""));
    pieces.push(compactJson(payload?.arguments, 2000));
    pieces.push(resultOutput);
  }
  if (Array.isArray(payload?.questions)) {
    for (const question of payload.questions) {
      if (typeof question?.question === "string") pieces.push(question.question);
    }
  }
  if (pieces.length === 1) pieces.push(JSON.stringify(payload));
  return pieces.join("\n").toLowerCase();
}

/** Per-event search corpus cache keyed by row identity, so a search keystroke
 * (or a streaming append) never re-runs compactJson/JSON.stringify for rows
 * that did not change. */
const searchTextCache = new WeakMap<SessionEvent, { output: string; text: string }>();

export function cachedEventSearchText(event: SessionEvent, resultOutput: string): string {
  const hit = searchTextCache.get(event);
  if (hit && hit.output === resultOutput) return hit.text;
  const text = eventSearchText(event, resultOutput);
  searchTextCache.set(event, { output: resultOutput, text });
  return text;
}

function MetaRow({
  tone = "neutral",
  icon,
  children,
}: {
  tone?: "neutral" | "accent" | "warn" | "error" | "ok";
  icon?: TranscriptIconName;
  children: ReactNode;
}) {
  return (
    <div className={`meta-row meta-${tone}`}>
      {icon ? (
        <span className="meta-icon" aria-hidden="true">
          <TranscriptIcon name={icon} />
        </span>
      ) : null}
      <div className="meta-content">{children}</div>
    </div>
  );
}

function AuditDetails({
  title,
  payload,
  icon,
}: {
  title: string;
  payload: unknown;
  icon?: TranscriptIconName;
}) {
  return (
    <details className="audit-details">
      <summary>
        <SummaryContent icon={icon}>{title}</SummaryContent>
      </summary>
      <pre className="tool-pre">{JSON.stringify(payload, null, 2)}</pre>
    </details>
  );
}

function PatchProposedCard({
  payload,
  pending,
}: {
  payload: Record<string, any>;
  pending: boolean;
}) {
  const hunks = Array.isArray(payload.hunks) ? payload.hunks : [];
  return (
    <div className={`patch-proposed-card ${pending ? "pending" : ""}`}>
      <div className="row gap-sm wrap align-center">
        <span className="badge badge-neutral">patch</span>
        <strong className="mono small">{payload.path || payload.patch_id}</strong>
        {pending ? <span className="badge badge-warn">awaiting approval</span> : null}
      </div>
      {payload.summary ? <p className="small">{payload.summary}</p> : null}
      {!pending ? (
        hunks.length > 0 ? (
          <details className="patch-details">
            <summary>
              <SummaryContent>{hunks.length} hunks</SummaryContent>
            </summary>
            <div className="hunk-list">
              {hunks.map((hunk: any) => (
                <HunkPreview
                  key={hunk.index}
                  index={hunk.index}
                  header={hunk.header}
                  path={hunk.path}
                  lines={hunk.lines ?? []}
                />
              ))}
            </div>
          </details>
        ) : payload.diff ? (
          <details className="patch-details">
            <summary>
              <SummaryContent>Show diff</SummaryContent>
            </summary>
            <DiffView diff={payload.diff} />
          </details>
        ) : null
      ) : null}
    </div>
  );
}

function renderMetaEvent(event: SessionEvent): ReactNode {
  const p = event.payload as Record<string, any>;
  switch (event.kind) {
    case "status_changed":
      return null;
    case "mode":
      return (
        <MetaRow icon="swap">
          Mode changed{ p.from ? `: ${p.from} → ` : " to "}
          <strong>{p.to ?? "unknown"}</strong>
          {p.temporary ? <span className="badge badge-warn">temporary</span> : null}
        </MetaRow>
      );
    case "context_compacted":
      return (
        <details className="meta-expand">
          <summary>
            <SummaryContent icon="stack">
              Context compacted
              {typeof p.messages === "number" ? ` · ${p.messages} messages` : ""}
              {typeof p.tokens === "number" ? ` · ${p.tokens.toLocaleString()} tokens` : ""}
              {p.rolling ? " · automatic" : ""}
            </SummaryContent>
          </summary>
          {p.summary ? (
            <div className="compaction-summary">
              <Markdown text={String(p.summary)} />
            </div>
          ) : null}
        </details>
      );
    case "context_cleared":
      return <MetaRow icon="erase" tone="warn">Context cleared; older events remain in the transcript.</MetaRow>;
    case "context_pinned":
      return (
        <MetaRow icon="pin" tone={p.pinned ? "accent" : "neutral"}>
          {p.pinned ? "Pinned" : "Unpinned"} context entry <span className="mono">{p.entry ?? "entry"}</span>
        </MetaRow>
      );
    case "context_dropped":
      return (
        <MetaRow icon="ban" tone={p.dropped === false ? "neutral" : "warn"}>
          {p.dropped === false ? "Restored" : "Dropped"} context entry <span className="mono">{p.entry ?? "entry"}</span>
        </MetaRow>
      );
    case "approval_required":
      return (
        <MetaRow icon="alert" tone="warn">
          Approval requested for <span className="mono">{p.tool || "tool"}</span>
          {p.summary ? ` — ${p.summary}` : ""}
        </MetaRow>
      );
    case "approval_resolved":
      return (
        <MetaRow icon="dot" tone="ok">
          Approval {p.decision ?? "resolved"} for <span className="mono">{p.call_id || p.approval_id}</span>
        </MetaRow>
      );
    case "input_required": {
      const questions = Array.isArray(p.questions) ? p.questions : [];
      return (
        <MetaRow icon="question" tone="accent">
          Asked {questions.length === 1 ? "a question" : `${questions.length} questions`}
          {questions[0]?.question ? `: ${questions[0].question}` : ""}
        </MetaRow>
      );
    }
    case "input_answered":
      return (
        <MetaRow icon="dot" tone="ok">
          Answered question
          {p.answers && typeof p.answers === "object"
            ? `: ${Object.values(p.answers as Record<string, string[]>)
                .flat()
                .join(", ")}`
            : ""}
        </MetaRow>
      );
    case "patch_applied":
      return (
        <MetaRow icon="dot" tone="ok">
          Patch applied to <span className="mono">{p.path || p.patch_id}</span>
          {typeof p.hunks?.length === "number" && p.hunks.length > 0 ? ` · ${p.hunks.length} hunks` : ""}
        </MetaRow>
      );
    case "patch_rejected":
      return (
        <MetaRow icon="x" tone="error">
          Patch rejected{p.path ? ` for ${p.path}` : ""}{p.message ? ` — ${p.message}` : p.reason ? ` — ${p.reason}` : ""}
        </MetaRow>
      );
    case "patch_conflict":
      return (
        <MetaRow icon="alert" tone="error">
          Patch conflict{p.path ? ` on ${p.path}` : ""}{p.message ? `: ${p.message}` : ""}
        </MetaRow>
      );
    case "integration":
      return (
        <MetaRow icon="swap">
          Integration{p.status ? `: ${p.status}` : ""}{p.stage ? ` · ${p.stage}` : ""}
          {p.message ? ` — ${p.message}` : p.error ? ` — ${p.error}` : ""}
        </MetaRow>
      );
    case "revert":
      return (
        <MetaRow icon="undo" tone="warn">
          {p.text || "Reverted file changes"}
          {typeof p.files_reverted === "number" ? ` · ${p.files_reverted} files reverted` : ""}
          {p.files_skipped ? ` · ${p.files_skipped} skipped` : ""}
        </MetaRow>
      );
    case "process_started":
      return (
        <MetaRow icon="half" tone="accent">
          Background process {p.process_id ? `#${p.process_id}` : ""} started
          {p.command ? <code className="inline-code">{p.command}</code> : null}
        </MetaRow>
      );
    case "process_exited":
      return (
        <MetaRow icon="square" tone={p.exit_code === 0 || p.exit_code == null ? "ok" : "error"}>
          Background process {p.process_id ? `#${p.process_id}` : ""} {p.status || "exited"}
          {p.exit_code !== undefined && p.exit_code !== null ? ` · code ${p.exit_code}` : ""}
        </MetaRow>
      );
    case "error":
      return (
        <div className="event-error" role="alert">
          <strong>{p.interrupted ? "Interrupted" : "Error"}</strong>
          <span>{p.message || "The turn failed."}</span>
        </div>
      );
    case "permission_evaluated":
      return (
        <AuditDetails
          title={`Permission: ${p.tool || "tool"} · ${p.action || "decision"}${p.risk ? ` (${p.risk})` : ""}`}
          payload={p}
          icon="shield"
        />
      );
    case "snapshot":
      return (
        <AuditDetails
          title={`Snapshot ${p.scope || "file"} · ${p.tool || "tool"} · ${p.ok ? "ok" : "failed"}${p.files ? ` · ${p.files} files` : ""}`}
          payload={p}
          icon="file"
        />
      );
    case "hook_run":
      return (
        <AuditDetails
          title={`Hook ${p.plugin || ""}${p.point ? ` · ${p.point}` : ""} · ${p.ok ? "ok" : "failed"}`}
          payload={p}
          icon="note"
        />
      );
    default:
      return <AuditDetails title={event.kind} payload={p} icon="note" />;
  }
}

const TRANSCRIPT_WINDOW = 320;

/**
 * One transcript row. Memoized on the event and the few derived flags so a
 * streaming delta or a sidebar click does not re-render hundreds of earlier
 * rows whose props are unchanged.
 */
const EventRow = memo(function EventRow({
  event,
  sessionId,
  domId,
  toolResult,
  toolStatus,
  pendingPatch,
  matchedResult,
  highlighted,
  expandSignal,
  openPanel,
  actionsOpen = false,
}: {
  event: SessionEvent;
  sessionId: string;
  domId: string;
  toolResult?: Record<string, any>;
  toolStatus?: ToolStatus;
  pendingPatch: boolean;
  matchedResult: boolean;
  highlighted?: boolean;
  expandSignal?: number;
  openPanel: (panel: string, context?: Record<string, unknown>) => void;
  actionsOpen?: boolean;
}) {
  const p = event.payload as Record<string, any>;
  let content: ReactNode;
  switch (event.kind) {
    case "user_message":
      content = (
        <UserMessage
          payload={p}
          sessionId={sessionId}
          actionsOpen={actionsOpen}
          actionLabel="Message actions: revert, rewind, fork or copy here"
          onOpenActions={
            p.origin === "relay"
              ? undefined
              : () =>
                  openPanel("picker", {
                    mode: "message-actions",
                    sessionId,
                    seq: event.seq,
                  })
          }
        />
      );
      break;
    case "assistant_message":
      content = <AssistantMessage payload={p} sessionId={sessionId} />;
      break;
    case "tool_call":
      content = (
        <ToolCard
          call={p}
          result={toolResult as any}
          status={toolStatus}
          expandSignal={expandSignal}
        />
      );
      break;
    case "tool_result":
      content = matchedResult ? null : <ToolResultCard result={p as any} />;
      break;
    case "patch_proposed":
      content = <PatchProposedCard payload={p} pending={pendingPatch} />;
      break;
    default:
      content = renderMetaEvent(event);
  }
  if (content === null || content === undefined) return null;
  return (
    <div
      id={domId}
      className={`event-row ${highlighted ? "event-row-highlighted" : ""}`}
      data-kind={event.kind}
      data-event-seq={event.seq}
      data-session-id={sessionId}
      style={
        highlighted
          ? { outline: "2px solid var(--accent)", outlineOffset: "2px", borderRadius: "6px" }
          : undefined
      }
    >
      <div className="event-body">
        {content}
      </div>
    </div>
  );
});

/**
 * Live tokens are stored outside the app reducer (see state/streaming.ts), so
 * only these two small subscribers re-render on each streamed frame; the
 * historical EventRow list and the rest of the workbench stay untouched.
 */
const STREAM_RENDER_INTERVAL_MS = 120;

const LiveTranscript = memo(function LiveTranscript({
  sessionId,
  running,
  onGrow,
}: {
  sessionId: string;
  running: boolean;
  onGrow: () => void;
}) {
  const streaming = useStreaming(sessionId);
  // Throttle UI updates to ~8fps while streaming (instead of every rAF), and
  // collapse immediately to the final value when the turn stops.
  const [shown, setShown] = useState(() => streaming);
  const latestRef = useRef(streaming);
  latestRef.current = streaming;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!running) {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    if (timerRef.current !== null) return;
    setShown(latestRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setShown(latestRef.current);
    }, STREAM_RENDER_INTERVAL_MS);
  }, [running, streaming]);
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );
  const displayed = running ? shown : streaming;
  useEffect(() => {
    onGrow();
  }, [displayed.text, displayed.reasoning, onGrow]);
  return (
    <LiveAssistant
      sessionId={sessionId}
      text={displayed.text}
      reasoning={displayed.reasoning}
      running={running}
    />
  );
});

const EmptyTranscriptHint = memo(function EmptyTranscriptHint({
  sessionId,
  show,
}: {
  sessionId: string;
  show: boolean;
}) {
  const streaming = useStreaming(sessionId);
  if (!show || streaming.text || streaming.reasoning) return null;
  return (
    <div className="empty-transcript">
      <h3>Start the conversation</h3>
      <p className="muted">
        Type a prompt below, attach images, or use slash commands like <code>/mode</code>, <code>/model</code>, <code>/context</code>.
      </p>
    </div>
  );
});

const mountedTranscriptPanes = new Set<string>();
const transcriptPaneListeners = new Set<() => void>();

function subscribeTranscriptPanes(listener: () => void) {
  transcriptPaneListeners.add(listener);
  return () => {
    transcriptPaneListeners.delete(listener);
  };
}

function notifyTranscriptPanes() {
  for (const listener of transcriptPaneListeners) listener();
}

export function Transcript({ sessionId, focused = false }: { sessionId: string; focused?: boolean }) {
  const { dispatch, rpc, toast, notifyError, loadOlder, reloadTranscript, ensureTranscript, openPanel, recallQueued } = useRuntimeActions();
  const { transcript, search, fallbackSession, historyJump, panelName, panelContext } = useRuntimeSelector(
    (state) => {
      const current = state.transcripts[sessionId];
      return {
        transcript: current,
        search: state.ui.search,
        fallbackSession: current?.session ?? state.sessions.find((item) => item.id === sessionId),
        historyJump: state.ui.historyJump,
        panelName: state.ui.panel,
        panelContext: state.ui.panelContext,
      };
    },
    shallowEqual,
  );
  const filter = search.trim().toLowerCase();
  const paneInstance = useId().replace(/[^a-zA-Z0-9_-]/g, "") || "pane";
  const mountedPaneCount = useSyncExternalStore(
    subscribeTranscriptPanes,
    () => mountedTranscriptPanes.size,
    () => 0,
  );
  // Single-pane transcripts keep the historical #event-<seq> id; with two or
  // more mounted panes, ids are pane-scoped so duplicate seqs never collide.
  const domPrefix = mountedPaneCount > 1 ? `event-${paneInstance}` : "event";
  useLayoutEffect(() => {
    mountedTranscriptPanes.add(paneInstance);
    notifyTranscriptPanes();
    return () => {
      mountedTranscriptPanes.delete(paneInstance);
      notifyTranscriptPanes();
    };
  }, [paneInstance]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  // Last height we actually scrolled to; lets a pin skip redundant layout
  // reads/writes when nothing grew since the previous frame.
  const pinnedHeightRef = useRef(0);
  const pinnedViewportRef = useRef(0);
  // The DOM node the cached height belongs to. The initial loading placeholder
  // and the loaded transcript share the same ref but are different elements;
  // a swap must force a pin or the loaded scroll box stays at scrollTop 0.
  const pinnedElementRef = useRef<HTMLDivElement | null>(null);
  const pinFrameRef = useRef<number | ReturnType<typeof setTimeout> | null>(null);
  const wasFocusedRef = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const lastTailSeqRef = useRef(0);
  const [windowLimit, setWindowLimit] = useState(TRANSCRIPT_WINDOW);
  const [btwBusy, setBtwBusy] = useState(false);
  const [memoryBusy, setMemoryBusy] = useState(false);

  const events = transcript?.events ?? [];
  // The store keeps an incrementally maintained lookup index for the events
  // array; appends/trims only touch the rows that entered or left, so a stream
  // delta no longer rebuilds these maps from all ~2000 rows on every render.
  const indexRef = useRef<TranscriptIndexCache | null>(null);
  const indexCache = transcriptIndexFor(events, indexRef.current);
  indexRef.current = indexCache;
  const { toolResults, matchedResultSeq, toolCallsById } = indexCache.index;

  const visibleEvents = useMemo(() => {
    if (!filter) return events;
    return events.filter((event) => {
      if (event.kind === "tool_result" && matchedResultSeq.has(event.seq)) {
        const callId = (event.payload as Record<string, any>).call_id;
        const output = String((event.payload as Record<string, any>).output ?? "");
        const call = typeof callId === "string" ? toolCallsById.get(callId) : undefined;
        return call
          ? cachedEventSearchText(call, output).includes(filter)
          : output.toLowerCase().includes(filter);
      }
      const resultOutput =
        event.kind === "tool_call"
          ? String(toolResults.get((event.payload as Record<string, any>).call_id)?.output ?? "")
          : "";
      return cachedEventSearchText(event, resultOutput).includes(filter);
    });
  }, [events, filter, matchedResultSeq, toolCallsById, toolResults]);

  const streamingTurnId = transcript?.streaming.turnId ?? null;
  const session = transcript?.session ?? fallbackSession;
  const running = session?.status === "running" || Boolean(streamingTurnId);
  const pendingApprovals = transcript?.pendingApprovals ?? [];
  const pendingInputs = transcript?.pendingInputs ?? [];
  const queued = transcript?.queued ?? [];
  const goal = transcript?.goal;
  const btw = transcript?.btw ?? null;
  const memorySuggestion = transcript?.memorySuggestion ?? null;

  const windowedEvents = useMemo(() => {
    if (filter || visibleEvents.length <= windowLimit) return visibleEvents;
    return visibleEvents.slice(-windowLimit);
  }, [filter, visibleEvents, windowLimit]);
  const hiddenEvents = visibleEvents.length - windowedEvents.length;
  const activeMessageSeq =
    panelName === "picker" &&
    panelContext?.mode === "message-actions" &&
    panelContext?.sessionId === sessionId &&
    typeof panelContext?.seq === "number"
      ? panelContext.seq
      : null;

  const pendingPatchIds = useMemo(
    () => new Set(pendingApprovals.map((item) => item.patch_id ?? item.approval_id)),
    [pendingApprovals],
  );

  // Single read of `scrollHeight`, at most one write of `scrollTop`, and only
  // when still pinned to the tail and the content height actually changed.
  // `force` is for explicit re-pins (session reset, focus, ↓ Latest) where the
  // height may be unchanged but the scroll position is not at the tail.
  const applyPin = useCallback((force: boolean) => {
    const element = scrollRef.current;
    if (!element || !stickRef.current) return false;
    const height = element.scrollHeight;
    const viewport = element.clientHeight;
    if (
      !force &&
      element === pinnedElementRef.current &&
      height === pinnedHeightRef.current &&
      viewport === pinnedViewportRef.current
    ) {
      return false;
    }
    element.scrollTop = height;
    pinnedElementRef.current = element;
    pinnedHeightRef.current = height;
    pinnedViewportRef.current = viewport;
    lastScrollHeightRef.current = height;
    // Avoid reading `scrollTop` back after the write (that forces layout);
    // `onScroll` reconciles the browser's clamp on the next scroll event.
    lastScrollTopRef.current = height;
    return true;
  }, []);

  const pinToBottom = useCallback((force = false) => {
    // Synchronous pin keeps streaming tests and immediate paint consistent;
    // `applyPin` reads scrollHeight once and only writes scrollTop when the
    // height moved (or an explicit re-pin was requested).
    const changed = applyPin(force);
    if (!changed || pinFrameRef.current !== null) return;
    // One settle check per frame covers content-visibility rows growing after
    // the synchronous pin; it is a no-op when the height did not change.
    const settle = () => {
      pinFrameRef.current = null;
      applyPin(false);
    };
    pinFrameRef.current =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(settle)
        : setTimeout(settle, 16);
  }, [applyPin]);

  const keepStick = useCallback(() => {
    pinToBottom(false);
  }, [pinToBottom]);

  // Every mounted pane must own a transcript: without one the SSE handler in
  // runtime.tsx drops that session's events (see transcriptScoped), which is
  // why unfocused panes could stay frozen on an old event until clicked.
  useEffect(() => {
    void ensureTranscript(sessionId);
  }, [sessionId, ensureTranscript]);

  useEffect(() => {
    stickRef.current = true;
    setShowJump(false);
    setUnreadCount(0);
    lastTailSeqRef.current = 0;
    setWindowLimit(TRANSCRIPT_WINDOW);
    lastScrollTopRef.current = 0;
    lastScrollHeightRef.current = 0;
    pinnedHeightRef.current = 0;
    pinToBottom(true);
  }, [sessionId, pinToBottom]);

  // Focusing a pane again returns it to the live tail and clears any stale
  // "↓ Latest" left from an earlier manual scroll; losing focus must not
  // reset the user's reading position.
  useEffect(() => {
    if (focused && !wasFocusedRef.current) {
      stickRef.current = true;
      setShowJump(false);
      setUnreadCount(0);
      pinToBottom(true);
    }
    wasFocusedRef.current = focused;
  }, [focused, pinToBottom]);

  // Re-pin after layout changes (pane resize, layout switch, early events).
  // PaneGrid/SessionPane own the boxes, so the observer covers resize/layout.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      pinToBottom();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [pinToBottom, transcript?.loaded]);

  const jumpRef = useRef(0);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpFrameRef = useRef<number | ReturnType<typeof requestAnimationFrame> | null>(null);
  const [jumpHighlight, setJumpHighlight] = useState<number | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{
    seq: number;
    nonce: number;
    expand: boolean;
  } | null>(null);
  const pendingJumpRef = useRef<{
    sessionId: string;
    seq: number;
    nonce: number;
    requested: boolean;
  } | null>(null);
  const lastScrolledRef = useRef("");
  useEffect(() => {
    let jump = historyJump;
    if (jump && jump.sessionId === sessionId && jump.nonce !== jumpRef.current) {
      jumpRef.current = jump.nonce;
      pendingJumpRef.current = {
        sessionId: jump.sessionId,
        seq: jump.seq,
        nonce: jump.nonce,
        requested: false,
      };
    } else if (pendingJumpRef.current?.sessionId === sessionId) {
      jump = {
        sessionId: pendingJumpRef.current.sessionId,
        seq: pendingJumpRef.current.seq,
        nonce: pendingJumpRef.current.nonce,
      };
    } else {
      return;
    }
    if (!jump || jump.sessionId !== sessionId) return;
    const pending = pendingJumpRef.current;
    const event = events.find((item) => item.seq === jump.seq);
    if (!event) {
      if (
        pending &&
        !pending.requested &&
        transcript?.hasMore &&
        !transcript.loading
      ) {
        pending.requested = true;
        void loadOlder(sessionId);
      }
      return;
    }
    // A folded tool_result has no row of its own: find the call in this
    // session's index and jump to its card instead.
    let targetSeq = event.seq;
    let expand = false;
    if (event.kind === "tool_result") {
      const callId = (event.payload as Record<string, any>)?.call_id;
      const call = typeof callId === "string" ? toolCallsById.get(callId) : undefined;
      if (call) {
        targetSeq = call.seq;
        expand = true;
      }
      else if (matchedResultSeq.has(event.seq)) return;
    }
    const index = events.findIndex((item) => item.seq === targetSeq);
    if (index < 0) return;
    pendingJumpRef.current = null;
    if (!filter || !visibleEvents.some((item) => item.seq === targetSeq)) {
      if (filter) dispatch({ type: "ui/patch", patch: { search: "" } });
    }
    if (events.length - index > windowLimit) setWindowLimit(events.length - index);
    setJumpHighlight(targetSeq);
    setJumpTarget({ seq: targetSeq, nonce: jump.nonce, expand });
    stickRef.current = false;
  }, [
    events,
    filter,
    historyJump,
    loadOlder,
    matchedResultSeq,
    sessionId,
    toolCallsById,
    transcript?.hasMore,
    transcript?.loading,
    visibleEvents,
    windowLimit,
    dispatch,
  ]);
  useEffect(() => {
    if (jumpHighlight === null) return;
    const timer = setTimeout(() => setJumpHighlight(null), 2200);
    return () => clearTimeout(timer);
  }, [jumpHighlight]);
  useEffect(() => {
    if (!jumpTarget) return;
    const key = `${sessionId}:${jumpTarget.seq}:${jumpTarget.nonce}`;
    const scroll = () => {
      if (lastScrolledRef.current === key) return true;
      const scope = scrollRef.current;
      if (!scope) return false;
      const target = scope.querySelector<HTMLElement>(
        `[data-event-seq="${jumpTarget.seq}"]`,
      );
      if (!target) return false;
      target.scrollIntoView({ block: "center" });
      lastScrolledRef.current = key;
      return true;
    };
    if (scroll()) return;
    if (jumpTimerRef.current !== null) clearTimeout(jumpTimerRef.current);
    if (jumpFrameRef.current !== null) cancelAnimationFrame(jumpFrameRef.current as number);
    jumpFrameRef.current = requestAnimationFrame(scroll);
    jumpTimerRef.current = setTimeout(scroll, 80);
    return () => {
      if (jumpTimerRef.current !== null) {
        clearTimeout(jumpTimerRef.current);
        jumpTimerRef.current = null;
      }
      if (jumpFrameRef.current !== null) {
        cancelAnimationFrame(jumpFrameRef.current as number);
        jumpFrameRef.current = null;
      }
    };
  }, [jumpTarget, windowedEvents, filter, sessionId]);
  useEffect(() => {
    return () => {
      if (jumpTimerRef.current !== null) clearTimeout(jumpTimerRef.current);
      if (jumpFrameRef.current !== null) cancelAnimationFrame(jumpFrameRef.current as number);
    };
  }, []);

  useEffect(() => {
    pinToBottom();
  }, [
    events.length,
    queued.length,
    pendingApprovals.length,
    pendingInputs.length,
    filter,
    btw?.text,
    btw?.done,
    memorySuggestion?.text,
    windowedEvents.length,
    transcript?.loaded,
    transcript?.loading,
    pinToBottom,
  ]);

  // While the user is reading history, count events that arrive after the
  // current tail without moving scrollTop. Returning to the bottom or focusing
  // the pane clears the hint.
  useEffect(() => {
    const tail = events.length > 0 ? events[events.length - 1].seq : 0;
    const previous = lastTailSeqRef.current;
    lastTailSeqRef.current = tail;
    if (stickRef.current || previous === 0 || tail <= previous) return;
    const fresh = events.filter((event) => event.seq > previous).length;
    if (fresh > 0) setUnreadCount((count) => count + fresh);
  }, [events]);

  useEffect(() => {
    return () => {
      if (pinFrameRef.current !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(pinFrameRef.current as number);
        else clearTimeout(pinFrameRef.current as ReturnType<typeof setTimeout>);
        pinFrameRef.current = null;
      }
    };
  }, []);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const top = element.scrollTop;
    const height = element.scrollHeight;
    if (height < lastScrollHeightRef.current) {
      // The rendered list shrank (windowed slice, compacted card or hidden
      // row) and the browser clamped scrollTop: that is not the user scrolling
      // away from the tail, so keep following and never raise "Latest".
      lastScrollHeightRef.current = height;
      lastScrollTopRef.current = top;
      const clamped = height - top - element.clientHeight;
      if (clamped < 96) {
        stickRef.current = true;
        pinnedHeightRef.current = height;
        setShowJump(false);
      } else if (stickRef.current) {
        pinToBottom();
      }
      return;
    }
    lastScrollHeightRef.current = height;
    const distance = height - top - element.clientHeight;
    const near = distance < 96;
    if (near) {
      stickRef.current = true;
      setShowJump(false);
      setUnreadCount(0);
    } else if (top < lastScrollTopRef.current - 1) {
      // Only a real upward move away from the tail unlocks following;
      // content-visibility height estimates or window slice changes can move
      // `distance` without the user scrolling, and must not raise "Latest".
      stickRef.current = false;
      setShowJump(true);
    }
    lastScrollTopRef.current = top;
  };

  const jumpToLatest = () => {
    stickRef.current = true;
    setShowJump(false);
    setUnreadCount(0);
    lastScrollTopRef.current = Number.POSITIVE_INFINITY;
    pinToBottom(true);
  };

  const cancelBtw = async () => {
    setBtwBusy(true);
    try {
      await rpc("btw.cancel", { session_id: sessionId });
      toast("info", "Cancelled side question");
    } catch (err) {
      notifyError(err, "cancel btw");
    } finally {
      setBtwBusy(false);
    }
  };

  const acceptMemory = async () => {
    if (!memorySuggestion) return;
    setMemoryBusy(true);
    try {
      const result = await rpc<{ ok: boolean; chars: number }>("memory.accept", {
        session_id: sessionId,
        text: memorySuggestion.text,
      });
      dispatch({ type: "memory/dismiss", sessionId });
      toast("success", `Added to memory${typeof result.chars === "number" ? ` (${result.chars} chars)` : ""}`);
    } catch (err) {
      notifyError(err, "accept memory");
    } finally {
      setMemoryBusy(false);
    }
  };

  if (!transcript) {
    return (
      <div className="transcript" ref={scrollRef}>
        <div className="loading-row" role="status">
          <span className="spinner" aria-hidden="true" /> Loading conversation…
        </div>
      </div>
    );
  }

  const loadingInitial = transcript.loading && !transcript.loaded && events.length === 0;

  return (
    <div className="transcript-wrap">
      {session?.role === "coordinator" && session.project_id ? (
        <CoordinatorWorkers projectId={session.project_id} />
      ) : null}
      {goal ? (
        <div className={`goal-strip status-${goal.status ?? (goal.done ? "complete" : "active")}`}>
          <span className="goal-label">Goal</span>
          <span className="goal-text" title={goal.text}>{goal.text}</span>
          <span className="badge badge-accent">{goal.status ?? (goal.done ? "complete" : "active")}</span>
        </div>
      ) : null}

      {pendingApprovals.length > 0 || pendingInputs.length > 0 ? (
        <div className="pending-dock" aria-label="Waiting for your response">
          {pendingInputs.map((input) => (
            <InputCard key={input.input_id} input={input} sessionId={sessionId} />
          ))}
          {pendingApprovals.map((approval) => (
            <ApprovalCard key={approval.approval_id} approval={approval} sessionId={sessionId} />
          ))}
        </div>
      ) : null}

      <div className="transcript" ref={scrollRef} onScroll={onScroll} tabIndex={0} aria-label="Conversation transcript">
        {transcript.error ? (
          <div className="transcript-error">
            <span>{transcript.error}</span>
            <button type="button" className="ghost small-button" onClick={() => void reloadTranscript(sessionId)}>
              Retry
            </button>
          </div>
        ) : null}

        {transcript.hasMore || (events.length > 0 && transcript.loading) ? (
          <div className="load-older">
            <button
              type="button"
              className="ghost small-button"
              disabled={transcript.loading}
              onClick={() => void loadOlder(sessionId)}
            >
              {transcript.loading ? "Loading…" : "Load older messages"}
            </button>
          </div>
        ) : null}

        {loadingInitial ? (
          <div className="loading-row" role="status">
            <span className="spinner" aria-hidden="true" /> Loading conversation…
          </div>
        ) : null}

        {filter ? (
          <div className="filter-note">
            Showing {visibleEvents.length} of {events.length} events matching “{search.trim()}”.
          </div>
        ) : null}

        {!loadingInitial && events.length === 0 ? (
          <EmptyTranscriptHint sessionId={sessionId} show />
        ) : null}

        {hiddenEvents > 0 ? (
          <div className="load-older">
            <button
              type="button"
              className="ghost small-button"
              onClick={() => setWindowLimit((limit) => limit + TRANSCRIPT_WINDOW)}
            >
              Show {Math.min(hiddenEvents, TRANSCRIPT_WINDOW)} earlier events ({hiddenEvents} hidden)
            </button>
          </div>
        ) : null}

        <div className="event-list">
          {windowedEvents.map((event) => {
            const p = event.payload as Record<string, any>;
            if (event.kind === "tool_result" && matchedResultSeq.has(event.seq)) {
              return null;
            }
            const isCall = event.kind === "tool_call";
            const callId = isCall ? String(p.call_id ?? "") : "";
            return (
              <EventRow
                key={event.seq}
                event={event}
                sessionId={sessionId}
                domId={`${domPrefix}-${event.seq}`}
                highlighted={jumpHighlight === event.seq}
                expandSignal={
                  jumpTarget?.seq === event.seq && jumpTarget.expand
                    ? jumpTarget.nonce
                    : undefined
                }
                toolResult={
                  isCall
                    ? (toolResults.get(callId) as Record<string, any> | undefined)
                    : undefined
                }
                toolStatus={isCall ? transcript.toolStatus[callId] : undefined}
                pendingPatch={
                  event.kind === "patch_proposed" &&
                  pendingPatchIds.has(String(p.patch_id ?? ""))
                }
                matchedResult={
                  event.kind === "tool_result" && matchedResultSeq.has(event.seq)
                }
                openPanel={openPanel}
                actionsOpen={event.kind === "user_message" && event.seq === activeMessageSeq}
              />
            );
          })}
        </div>

        {queued.map((text, index) => (
          <div
            key={`${index}-${text.slice(0, 24)}`}
            className="msg msg-user msg-queued"
            title="Double-click to edit this queued prompt"
            aria-label={`Queued prompt: ${text}. Double-click to edit`}
            onDoubleClick={() => {
              void recallQueued(sessionId, index);
            }}
          >
            <header className="msg-head">
              <span className="badge badge-neutral">queued</span>
            </header>
            <div className="msg-plain">{text}</div>
          </div>
        ))}

        <LiveTranscript
          sessionId={sessionId}
          running={running && Boolean(streamingTurnId)}
          onGrow={keepStick}
        />

      {memorySuggestion ? (
          <div className="memory-card" role="note">
            <div className="row between gap-sm wrap align-center">
              <div className="row gap-sm align-center">
                <span className="badge badge-accent">memory</span>
                <strong>Save to persistent memory?</strong>
                {memorySuggestion.source ? (
                  <span className="muted tiny">{memorySuggestion.source}</span>
                ) : null}
              </div>
              <div className="row gap-sm">
                <button
                  type="button"
                  className="primary small-button"
                  disabled={memoryBusy}
                  onClick={() => void acceptMemory()}
                >
                  {memoryBusy ? "Saving…" : "Remember"}
                </button>
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={memoryBusy}
                  onClick={() => dispatch({ type: "memory/dismiss", sessionId })}
                >
                  Dismiss
                </button>
              </div>
            </div>
            <p className="small">{memorySuggestion.text}</p>
          </div>
        ) : null}

        {btw ? (
          <div className="btw-card" role="note">
            <div className="row between gap-sm wrap align-center">
              <div className="row gap-sm align-center">
                <span className="badge badge-neutral">by the way</span>
                <strong className="btw-question">{btw.question}</strong>
              </div>
              <div className="row gap-sm">
                {!btw.done ? (
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={btwBusy}
                    onClick={() => void cancelBtw()}
                  >
                    {btwBusy ? "Stopping…" : "Cancel"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ghost small-button"
                  onClick={() => dispatch({ type: "transcript/btwDismiss", sessionId })}
                >
                  Dismiss
                </button>
              </div>
            </div>
            {btw.error ? <p className="form-error small">{btw.error}</p> : null}
            {btw.text ? (
              <div className="btw-answer">
                <Markdown text={btw.text} sessionId={sessionId} />
              </div>
            ) : !btw.done && !btw.error ? (
              <p className="muted small"><span className="spinner tiny" aria-hidden="true" /> Thinking…</p>
            ) : null}
          </div>
        ) : null}
      </div>

      {showJump ? (
        <button
          type="button"
          className="jump-latest"
          aria-label={unreadCount > 0 ? `Jump to latest, ${unreadCount} new events` : "Jump to latest"}
          onClick={jumpToLatest}
        >
          {unreadCount > 0 ? `↓ Latest · ${unreadCount} new` : "↓ Latest"}
        </button>
      ) : null}
      {unreadCount > 0 ? (
        <span className="sr-only" role="status" aria-live="polite">
          {unreadCount} new events
        </span>
      ) : null}
    </div>
  );
}
