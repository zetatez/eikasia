import type { Session } from "../../../clients/ts/src/index.ts";
import { useRuntimeSelector } from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";
import { sessionStatus } from "./status";

function statusListEqual(
  a: Array<{ tone: string; busy: boolean; waiting: number }>,
  b: Array<{ tone: string; busy: boolean; waiting: number }>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (
      a[index].tone !== b[index].tone ||
      a[index].busy !== b[index].busy ||
      a[index].waiting !== b[index].waiting
    ) {
      return false;
    }
  }
  return true;
}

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
  const statuses = useRuntimeSelector(
    (state) =>
      sessions.map((session) => {
        const transcript = state.transcripts[session.id];
        const status = sessionStatus(session, transcript);
        const waiting =
          (transcript?.pendingApprovals.length ?? 0) + (transcript?.pendingInputs.length ?? 0);
        return { tone: status.tone, busy: status.busy, waiting };
      }),
    statusListEqual,
  );
  if (sessions.length === 0) return null;
  return (
    <div className="tabby-tabs" role="tablist" aria-label="Open threads">
      {sessions.map((session, index) => {
        const status = statuses[index] ?? { tone: "neutral", busy: false, waiting: 0 };
        const focused = session.id === focusedId;
        const waiting = status.waiting;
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
