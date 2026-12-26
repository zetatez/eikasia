import type { Session } from "../../../clients/ts/src/index.ts";
import { useRuntime } from "../state/runtime";
import { sessionStatus } from "./status";

export function TabbyTabs({
  sessions,
  focusedId,
  onFocus,
  onClose,
  narrowFallback,
}: {
  sessions: Session[];
  focusedId: string | null;
  onFocus: (id: string) => void;
  onClose: (id: string) => void;
  narrowFallback?: boolean;
}) {
  const { state } = useRuntime();
  if (sessions.length === 0) return null;
  return (
    <div className="tabby-tabs" role="tablist" aria-label="Open threads">
      {narrowFallback ? <span className="tabby-note muted tiny">tabs</span> : null}
      {sessions.map((session) => {
        const transcript = state.transcripts[session.id];
        const status = sessionStatus(session, transcript);
        const focused = session.id === focusedId;
        const waiting =
          (transcript?.pendingApprovals.length ?? 0) + (transcript?.pendingInputs.length ?? 0);
        return (
          <div key={session.id} className={`tabby-tab ${focused ? "active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={focused}
              className="tabby-tab-main"
              title={`${session.name} · ${session.cwd}`}
              onClick={() => onFocus(session.id)}
            >
              <span className={`status-dot tone-${status.tone} ${status.busy ? "pulse" : ""}`} aria-hidden="true" />
              <span className="tabby-tab-name">{session.name}</span>
              {waiting > 0 ? <span className="tabby-badge">{waiting}</span> : null}
            </button>
            <button
              type="button"
              className="tabby-tab-close"
              aria-label={`Close ${session.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onClose(session.id);
              }}
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}
