import type { Session } from "../../../clients/ts/src/index.ts";
import { shallowEqual, useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { Transcript } from "../transcript/Transcript";
import { TranscriptIcon } from "../transcript/icons";
import { Tooltip } from "./Tooltip";
import { sessionStatus } from "./status";

export function SessionPane({
  session,
  focused,
  onFocus,
  closable = true,
  compactHeader = false,
}: {
  session: Session;
  focused: boolean;
  onFocus: () => void;
  closable?: boolean;
  compactHeader?: boolean;
}) {
  const { removePane, openPanel } = useRuntimeActions();
  const { tone, label, busy, pendingCount } = useRuntimeSelector(
    (state) => {
      const transcript = state.transcripts[session.id];
      const info = sessionStatus(session, transcript);
      return {
        tone: info.tone,
        label: info.label,
        busy: info.busy,
        pendingCount:
          (transcript?.pendingApprovals.length ?? 0) + (transcript?.pendingInputs.length ?? 0),
      };
    },
    shallowEqual,
  );

  return (
    <section
      className={`pane-session ${focused ? "focused" : ""} ${busy ? "busy" : ""}`}
      aria-label={`${session.name} pane`}
      onMouseDown={onFocus}
      onFocus={onFocus}
      tabIndex={-1}
      data-session-id={session.id}
      data-focused={focused ? "true" : "false"}
    >
      <header className={`pane-head ${compactHeader ? "compact" : ""}`}>
        <div className="pane-title">
          {label === "running" ? (
            <span className="pane-running-spin" role="img" aria-label="Running" title="Running">
              <TranscriptIcon name="spinner" size={13} />
            </span>
          ) : (
            <span className={`status-dot tone-${tone}`} aria-hidden="true" />
          )}
          <h2 title={`${session.name}\n${session.cwd}`}>{session.name}</h2>
          {tone !== "neutral" && tone !== "ok" && label !== "running" ? (
            <span className={`status-pill tone-${tone}`}>{label}</span>
          ) : null}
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
              <TranscriptIcon name="info" />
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
                <TranscriptIcon name="x" />
              </button>
            </Tooltip>
          ) : null}
        </div>
      </header>
      <div className="pane-body">
        <Transcript sessionId={session.id} focused={focused} />
      </div>
    </section>
  );
}
