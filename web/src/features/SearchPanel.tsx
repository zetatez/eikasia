import { useMemo, useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { eventSearchText } from "../transcript/Transcript";
import { useActiveSession } from "./common";

export function SearchPanel({ context }: { context: Record<string, unknown> }) {
  const { dispatch, closePanel } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const transcript = useRuntimeSelector((state) =>
    sessionId ? state.transcripts[sessionId] : undefined,
  );
  const uiSearch = useRuntimeSelector((state) => state.ui.search);
  const initial = typeof context.query === "string" ? context.query : uiSearch;
  const [query, setQuery] = useState(initial);
  const needle = query.trim().toLowerCase();

  // Build the per-event search corpus once per transcript change, then filter
  // it in memory on each keystroke instead of re-serialising payloads each time.
  const searchRows = useMemo(() => {
    if (!transcript) return [];
    return transcript.events
      .filter(
        (event) =>
          event.kind !== "permission_evaluated" && event.kind !== "snapshot",
      )
      .map((event) => ({ event, text: eventSearchText(event, "") }));
  }, [transcript]);

  const matches = useMemo(() => {
    if (!needle) return [];
    return searchRows.filter(
      ({ event, text }) =>
        text.includes(needle) || event.kind.toLowerCase().includes(needle),
    );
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
    setTimeout(() => document.getElementById(`event-${seq}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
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
          const index = text.toLowerCase().indexOf(needle);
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
