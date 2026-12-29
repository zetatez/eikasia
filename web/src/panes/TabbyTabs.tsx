import type { Session } from "../../../clients/ts/src/index.ts";
import { shallowEqual, useRuntimeSelector } from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";
import { sessionStatus } from "./status";

export function TabbyTabs({
  sessions,
  focusedId,
  onFocus,
  onClose,
}: {
  sessions: Session[];
  focusedId: string | null;
  onFocus: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const transcripts = useRuntimeSelector(
    (state) => sessions.map((session) => state.transcripts[session.id]),
    shallowEqual,
  );
  if (sessions.length === 0) return null;
  return (
    <div className="tabby-tabs" role="tablist" aria-label="Open threads">
      {sessions.map((session, index) => {
        const transcript = transcripts[index];
        const status = sessionStatus(session, transcript);
        const focused = session.id === focusedId;
        const waiting =
          (transcript?.pendingApprovals.length ?? 0) + (transcript?.pendingInputs.length ?? 0);
        return (
          <div
            key={session.id}
            className={`tabby-tab opened ${focused ? "active" : ""}`}
            data-open="true"
          >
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
              <TranscriptIcon name="x" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
