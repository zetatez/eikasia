import { useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { SessionMode, Session } from "../../../clients/ts/src/index.ts";
import { ErrorNote, useActiveSession } from "./common";

const MODES: Array<{ mode: SessionMode; label: string; description: string }> = [
  { mode: "chat", label: "chat", description: "Conversation only; no file writes or shell commands." },
  { mode: "plan", label: "plan", description: "Read-only investigation and planning." },
  { mode: "build", label: "build", description: "Edit files in the workspace with approvals." },
  { mode: "auto", label: "auto", description: "Let the permission classifier decide routine approvals." },
  { mode: "full", label: "full", description: "Owner blanket opt-in: external writes and unsandboxed commands." },
];

export function ModePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, toast, notifyError } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? active.session;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [temporary, setTemporary] = useState(false);
  if (!sessionId || !session) {
    return (
      <Panel title="Mode" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }
  const choose = async (mode: SessionMode) => {
    setBusy(mode);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.mode", {
        session_id: sessionId,
        mode,
        temporary,
      });
      dispatch({ type: "session/upsert", session: result.session });
      toast("success", `Mode: ${result.session.mode}${temporary ? " (temporary)" : ""}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "set mode");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title="Mode" subtitle={`Permission mode for ${session.name}`} onClose={closePanel}>
      <ErrorNote message={error} />
      <label className="checkbox-row">
        <input type="checkbox" checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />
        <span>Temporary override (revert when this turn settles?)</span>
      </label>
      <div className="choice-list">
        {MODES.map((item) => (
          <button
            key={item.mode}
            type="button"
            className={`choice ${session.mode === item.mode ? "selected" : ""}`}
            disabled={busy !== null}
            onClick={() => void choose(item.mode)}
          >
            <strong>{item.label}</strong>
            <span className="muted small">{item.description}</span>
          </button>
        ))}
      </div>
    </Panel>
  );
}
