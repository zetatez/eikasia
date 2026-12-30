import { useEffect } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Transcript } from "../transcript/Transcript";

export function SidePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { closePanel, ensureTranscript, openSession } = useRuntimeActions();
  const sessionId = typeof context.sessionId === "string" ? context.sessionId : null;
  const session = state.sessions.find((item) => item.id === sessionId) ?? null;

  useEffect(() => {
    if (sessionId) void ensureTranscript(sessionId);
  }, [ensureTranscript, sessionId]);

  if (!sessionId || !session) {
    return (
      <Panel title="Sub-agent" onClose={closePanel}>
        <EmptyState title="No sub-agent session selected" body="Use /side with a child session id, or open a running sub-agent from /subagents." />
      </Panel>
    );
  }

  return (
    <Panel
      title={`Sub-agent · ${session.name}`}
      subtitle={session.id}
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost small-button" onClick={() => { closePanel(); void openSession(session.id, { focus: true }); }}>
          Open in pane
        </button>
      }
    >
      <div style={{ minHeight: "50vh", display: "flex" }}>
        <Transcript sessionId={session.id} />
      </div>
    </Panel>
  );
}
