import { useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { InterruptPolicy, Session } from "../../../clients/ts/src/index.ts";
import { ErrorNote, useActiveSession } from "./common";

const POLICIES: Array<{ policy: InterruptPolicy; label: string; description: string }> = [
  { policy: "always", label: "always", description: "The agent may ask or pull you in whenever needed." },
  { policy: "focused", label: "focused", description: "Only ask while you are focused on this thread." },
  { policy: "never", label: "never", description: "No questions or approval cards; the agent decides and verifies on its own." },
];

export function InterruptPanel({ context }: { context: Record<string, unknown> }) {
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
  if (!sessionId || !session) {
    return (
      <Panel title="Interrupt policy" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }
  const choose = async (policy: InterruptPolicy) => {
    setBusy(policy);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.interrupt", { session_id: sessionId, policy });
      dispatch({ type: "session/upsert", session: result.session });
      toast("success", `Interrupt policy: ${result.session.interrupt}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "set interrupt policy");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title="Interrupt policy" subtitle={`How ${session.name} may ask for your attention`} onClose={closePanel}>
      <ErrorNote message={error} />
      <div className="choice-list">
        {POLICIES.map((item) => (
          <button
            key={item.policy}
            type="button"
            className={`choice ${session.interrupt === item.policy ? "selected" : ""}`}
            disabled={busy !== null}
            onClick={() => void choose(item.policy)}
          >
            <strong>{item.label}</strong>
            <span className="muted small">{item.description}</span>
          </button>
        ))}
      </div>
    </Panel>
  );
}
