import { useMemo, useRef, useState } from "react";
import type { Event as SessionEvent } from "../../../clients/ts/src/index.ts";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { cachedEventSearchText } from "../transcript/Transcript";
import { useActiveSession } from "./common";

type SearchRow = { event: SessionEvent; text: string };

export function SearchPanel({ context }: { context: Record<string, unknown> }) {
  const { dispatch, closePanel } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  // Subscribe to the events array only: toolStatus/approval updates rebuild
  // the transcript object but leave `events` untouched.
  const events = useRuntimeSelector((state) =>
    sessionId ? state.transcripts[sessionId]?.events : undefined,
  );
  const uiSearch = useRuntimeSelector((state) => state.ui.search);
  const initial = typeof context.query === "string" ? context.query : uiSearch;
  const [query, setQuery] = useState(initial);
  const needle = query.trim().toLowerCase();
  const corpusRef = useRef<{ events: SessionEvent[]; rows: SearchRow[] } | null>(null);

  // Build the per-event search corpus incrementally: appending events keeps
  // the previous rows (and their per-event search-text cache), so a stream
  // delta costs O(new events) instead of re-serialising the whole window;
  // keystrokes only filter this in-memory corpus.
  const searchRows = useMemo(() => {
    if (!events) return [];
    const previous = corpusRef.current;
    if (previous && previous.events === events) return previous.rows;
    let rows: SearchRow[];
    if (
      previous &&
      previous.events.length > 0 &&
      events.length > previous.events.length &&
      previous.events[0] === events[0] &&
      previous.events[previous.events.length - 1] === events[previous.events.length - 1]
    ) {
      let samePrefix = true;
      for (let i = 0; i < previous.events.length; i += 1) {
        if (previous.events[i] !== events[i]) {
          samePrefix = false;
          break;
        }
      }
      if (!samePrefix) {
        // A row was replaced in place; rebuild rather than keep stale text.
        const rows: SearchRow[] = [];
        for (const event of events) {
          if (event.kind === "permission_evaluated" || event.kind === "snapshot") continue;
          rows.push({ event, text: cachedEventSearchText(event, "") });
        }
        corpusRef.current = { events, rows };
        return rows;
      }
      const appended: SearchRow[] = [];
      for (let i = previous.events.length; i < events.length; i += 1) {
        const event = events[i];
        if (event.kind === "permission_evaluated" || event.kind === "snapshot") continue;
        appended.push({ event, text: cachedEventSearchText(event, "") });
      }
      rows = appended.length ? previous.rows.concat(appended) : previous.rows;
    } else {
      rows = [];
      for (const event of events) {
        if (event.kind === "permission_evaluated" || event.kind === "snapshot") continue;
        rows.push({ event, text: cachedEventSearchText(event, "") });
      }
    }
    corpusRef.current = { events, rows };
    return rows;
  }, [events]);

  const matches = useMemo(() => {
    if (!needle) return [];
    return searchRows.filter(({ text }) => text.includes(needle));
  }, [needle, searchRows]);

  if (!sessionId) {
    return (
      <Panel title="Search transcript" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }

  const jump = (seq: number) => {
    closePanel();
    // The Transcript owns window expansion, folded tool_result resolution and
    // pane-scoped DOM lookup; a document-wide id lookup can hit another pane.
    dispatch({ type: "ui/historyJump", sessionId, seq });
  };

  return (
    <Panel
      title="Search transcript"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button
            type="button"
            className="primary"
            disabled={!query.trim()}
            onClick={() => {
              dispatch({ type: "ui/patch", patch: { search: query.trim() } });
              closePanel();
            }}
          >
            Filter transcript
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              dispatch({ type: "ui/patch", patch: { search: "" } });
              closePanel();
            }}
          >
            Clear filter
          </button>
        </div>
      }
    >
      <input
        className="search-input full"
        autoFocus
        placeholder="Search messages, tool output, paths…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {needle ? <p className="muted small">{matches.length} matching events</p> : null}
      {!needle ? <p className="muted small">Type to search this thread's persisted transcript.</p> : null}
      {needle && matches.length === 0 ? <EmptyState title="No matches" body="Try a shorter or different search." /> : null}
      <div className="list">
        {matches.slice(0, 80).map(({ event, text }) => {
          const index = text.indexOf(needle);
          const start = Math.max(0, index - 60);
          const snippet = index >= 0 ? text.slice(start, start + 240) : text.slice(0, 180);
          return (
            <button key={event.seq} type="button" className="list-row search-hit" onClick={() => jump(event.seq)}>
              <div className="row gap-sm small">
                <span className="mono muted">#{event.seq}</span>
                <span className="badge badge-neutral">{event.kind}</span>
                <span className="muted">{new Date(event.ts).toLocaleString()}</span>
              </div>
              <div className="search-snippet">{snippet}</div>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}
