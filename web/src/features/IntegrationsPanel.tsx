import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatTime, useActiveSession, useRpcData } from "./common";

interface Integration {
  session_id: string;
  status: string;
  stage?: string | null;
  base_branch?: string | null;
  error?: string | null;
  ready_at?: number | null;
  attempts?: number;
}

export function IntegrationsPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, closePanel, openSession, toast, notifyError, refreshSessions } = useRuntimeActions();
  const active = useActiveSession();
  const filterSession = typeof context.sessionId === "string" ? context.sessionId : undefined;
  const [all, setAll] = useState(!filterSession);
  const [autoCommit, setAutoCommit] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error, loading, reload } = useRpcData<{ integrations: Integration[] }>(
    () => rpc("integration.list", all ? {} : { session_id: filterSession ?? active.sessionId }),
    [all, filterSession, active.sessionId],
  );

  const ready = async () => {
    if (!active.sessionId) return;
    setBusy("ready");
    try {
      const result = await rpc<{ session_id: string; status: string }>("session.ready", {
        session_id: active.sessionId,
        auto_commit: autoCommit,
      });
      toast("success", `Thread marked ready (${result.status ?? "ready"})`);
      await refreshSessions();
      reload();
    } catch (err) {
      notifyError(err, "mark ready");
    } finally {
      setBusy(null);
    }
  };

  const continueSession = async (sessionId: string) => {
    setBusy(`continue:${sessionId}`);
    try {
      const result = await rpc<{ status: string }>("integration.continue", { session_id: sessionId });
      toast("success", `Integration requeued (${result.status ?? "queued"})`);
      reload();
    } catch (err) {
      notifyError(err, "continue integration");
    } finally {
      setBusy(null);
    }
  };

  const sessionName = (id: string) => state.sessions.find((item) => item.id === id)?.name ?? id.slice(0, 8);

  return (
    <Panel
      title="Integrations"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <label className="checkbox-row">
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
            <span>All threads</span>
          </label>
          <button type="button" className="ghost" onClick={reload} disabled={loading}>Refresh</button>
        </div>
      }
    >
      <ErrorNote message={error} />
      <section className="panel-section">
        <h3>Mark active thread ready</h3>
        {active.sessionId ? (
          <div className="row wrap gap-sm align-center">
            <span className="small">Thread: <strong>{active.session?.name}</strong></span>
            <label className="checkbox-row">
              <input type="checkbox" checked={autoCommit} onChange={(event) => setAutoCommit(event.target.checked)} />
              <span>Auto-commit before integrating</span>
            </label>
            <button type="button" className="primary" disabled={busy !== null} onClick={() => void ready()}>
              {busy === "ready" ? "Marking…" : "Mark ready"}
            </button>
          </div>
        ) : (
          <p className="muted small">Focus a thread to mark it ready for integration.</p>
        )}
      </section>
      <h3>Integrations</h3>
      {loading && !data ? <LoadingRow /> : null}
      {data && data.integrations.length === 0 ? <EmptyState title="Nothing integrating" body="Mark a thread ready to queue its worktree for integration." /> : null}
      <div className="list">
        {(data?.integrations ?? []).map((item) => (
          <div key={item.session_id} className="list-row column">
            <div className="row between wrap gap-sm">
              <div className="row gap-sm wrap">
                <Badge tone={item.error ? "error" : item.status === "done" || item.status === "merged" ? "ok" : "accent"}>{item.status}</Badge>
                <strong>{sessionName(item.session_id)}</strong>
                {item.stage ? <span className="muted small">stage: {item.stage}</span> : null}
                {item.attempts ? <span className="muted small">attempts: {item.attempts}</span> : null}
              </div>
              <div className="row wrap gap-sm">
                <button type="button" className="ghost tiny" onClick={() => { void openSession(item.session_id); closePanel(); }}>
                  Open thread
                </button>
                <button type="button" className="primary tiny-button" disabled={busy !== null} onClick={() => void continueSession(item.session_id)}>
                  {busy === `continue:${item.session_id}` ? "…" : "Continue / retry"}
                </button>
              </div>
            </div>
            {item.base_branch ? <span className="muted small">Base branch: {item.base_branch}</span> : null}
            {item.ready_at ? <span className="muted small">Ready: {formatTime(item.ready_at)}</span> : null}
            {item.error ? <p className="form-error small">{item.error}</p> : null}
          </div>
        ))}
      </div>
    </Panel>
  );
}
