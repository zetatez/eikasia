import type { Session } from "../../../clients/ts/src/index.ts";
import { Composer } from "../composer/Composer";
import { useRuntime } from "../state/runtime";
import { Transcript } from "../transcript/Transcript";
import { Tooltip } from "./Tooltip";
import { sessionStatus } from "./status";

export function SessionPane({
  session,
  focused,
  index,
  onFocus,
  closable = true,
  compactHeader = false,
}: {
  session: Session;
  focused: boolean;
  index: number;
  onFocus: () => void;
  closable?: boolean;
  compactHeader?: boolean;
}) {
  const { state, removePane, openPanel } = useRuntime();
  const transcript = state.transcripts[session.id];
  const status = sessionStatus(session, transcript);
  const pendingCount =
    (transcript?.pendingApprovals.length ?? 0) + (transcript?.pendingInputs.length ?? 0);

  return (
    <section
      className={`pane-session ${focused ? "focused" : ""} ${status.busy ? "busy" : ""}`}
      aria-label={`${session.name} pane`}
      onMouseDown={onFocus}
      onFocus={onFocus}
      tabIndex={-1}
      data-session-id={session.id}
    >
      <header className={`pane-head ${compactHeader ? "compact" : ""}`}>
        <div className="pane-title">
          <span className={`status-dot tone-${status.tone}`} aria-hidden="true" />
          <span className="pane-index mono" aria-hidden="true">{index + 1}</span>
          <h2 title={`${session.name}\n${session.cwd}`}>{session.name}</h2>
          <span className={`status-pill tone-${status.tone}`}>{status.label}</span>
          {pendingCount > 1 ? <span className="badge badge-warn">{pendingCount} waiting</span> : null}
          {session.worktree ? <span className="badge badge-accent" title={session.worktree}>worktree</span> : null}
          {session.archived ? <span className="badge badge-neutral">archived</span> : null}
        </div>
        <div className="pane-head-actions">
          <Tooltip label="Thread details">
            <button
              type="button"
              className="icon-button tiny"
              aria-label="Thread details"
              onClick={(event) => {
                event.stopPropagation();
                openPanel("details", { sessionId: session.id });
              }}
            >
              ⓘ
            </button>
          </Tooltip>
          {closable ? (
            <Tooltip label="Close pane">
              <button
                type="button"
                className="icon-button tiny"
                aria-label={`Close ${session.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  removePane(session.id);
                }}
              >
                ✕
              </button>
            </Tooltip>
          ) : null}
        </div>
      </header>
      <div className="pane-body">
        <Transcript sessionId={session.id} />
      </div>
      <Composer session={session} />
    </section>
  );
}
