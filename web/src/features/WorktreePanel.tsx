import { confirmAction } from "../components/confirm";
import { useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { ErrorNote, useActiveSession } from "./common";

export function WorktreePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, toast, notifyError, refreshSessions } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? active.session;
  const [name, setName] = useState("");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!sessionId || !session) {
    return (
      <Panel title="Worktree" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }

  const create = async () => {
    setBusy("create");
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.worktree.create", {
        session_id: sessionId,
        name: name.trim() || undefined,
      });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      toast("success", `Worktree ready: ${result.session.worktree ?? result.session.cwd}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "create worktree");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!(await confirmAction({ message: "Remove this thread's git worktree?" + (force ? " Uncommitted changes will be discarded." : "") }))) return;
    setBusy("remove");
    setError(null);
    try {
      const result = await rpc<{ removed: boolean; message: string }>("session.worktree.remove", {
        session_id: sessionId,
        force,
      });
      toast(result.removed ? "success" : "info", result.message || (result.removed ? "Worktree removed" : "Nothing removed"));
      await refreshSessions();
      const fresh = await rpc<{ session: Session }>("session.get", { session_id: sessionId }).catch(() => null);
      if (fresh?.session) dispatch({ type: "session/upsert", session: fresh.session });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "remove worktree");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel title="Worktree" subtitle={session.name} onClose={closePanel}>
      <div className="detail-grid">
        <div className="span-2"><span className="muted small">Working directory</span><span className="mono small wrap-any">{session.cwd}</span></div>
        <div className="span-2"><span className="muted small">Worktree</span><span className="mono small wrap-any">{session.worktree ?? "Not a linked worktree"}</span></div>
      </div>
      <ErrorNote message={error} />
      <section className="panel-section">
        <h3>{session.worktree ? "Recreate worktree" : "Create worktree"}</h3>
        <p className="muted small">
          Moves this thread into a new git worktree while keeping its history. The branch and folder default to the thread name.
        </p>
        <div className="row gap-sm wrap">
          <input
            className="grow-input"
            placeholder="Optional worktree / branch name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="button" className="primary" disabled={busy !== null} onClick={() => void create()}>
            {busy === "create" ? "Creating…" : "Create worktree"}
          </button>
        </div>
      </section>
      {session.worktree ? (
        <section className="panel-section">
          <h3>Remove worktree</h3>
          <p className="muted small">Removes the linked worktree; the thread stays in the session list.</p>
          <label className="checkbox-row">
            <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} />
            <span>Force removal, discarding uncommitted files</span>
          </label>
          <button type="button" className="danger" disabled={busy !== null} onClick={() => void remove()}>
            {busy === "remove" ? "Removing…" : "Remove worktree"}
          </button>
        </section>
      ) : null}
    </Panel>
  );
}
