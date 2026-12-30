import { useRef, useState, type ChangeEvent } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { useActiveSession } from "./common";

export function RenamePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, refreshSessions, toast, notifyError } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? active.session;
  const [name, setName] = useState(session?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!sessionId || !session) {
    return <Panel title="Rename thread" onClose={closePanel}><EmptyState title="No active thread" /></Panel>;
  }
  const submit = async () => {
    const next = name.trim();
    if (!next || next === session.name) return;
    setBusy(true);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.rename", { session_id: sessionId, name: next });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      toast("success", `Renamed to ${result.session.name}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "rename thread");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="Rename thread"
      subtitle={session.cwd}
      size="narrow"
      onClose={closePanel}
      footer={
        <div className="row gap-sm">
          <button type="button" className="ghost" onClick={closePanel}>Cancel</button>
          <button type="button" className="primary" disabled={busy || !name.trim() || name.trim() === session.name} onClick={() => void submit()}>
            {busy ? "Renaming…" : "Rename"}
          </button>
        </div>
      }
    >
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <label className="field">
        <span>Thread name</span>
        <input autoFocus value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void submit(); }} />
      </label>
    </Panel>
  );
}

export function ForkPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, refreshSessions, openSession, toast, notifyError } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? active.session;
  const [name, setName] = useState(typeof context.name === "string" ? context.name : session ? `${session.name} (fork)` : "");
  const [worktree, setWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!sessionId || !session) {
    return <Panel title="Fork thread" onClose={closePanel}><EmptyState title="No active thread" /></Panel>;
  }
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.fork", {
        session_id: sessionId,
        name: name.trim() || undefined,
        worktree,
      });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      await openSession(result.session.id);
      toast("success", `Forked into ${result.session.name}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "fork thread");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="Fork thread"
      subtitle={`Copy the conversation from ${session.name} into a new thread`}
      size="narrow"
      onClose={closePanel}
      footer={
        <div className="row gap-sm">
          <button type="button" className="ghost" onClick={closePanel}>Cancel</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "Forking…" : "Fork thread"}
          </button>
        </div>
      }
    >
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <label className="field">
        <span>New thread name</span>
        <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={session.name} />
      </label>
      <label className="checkbox-row">
        <input type="checkbox" checked={worktree} onChange={(event) => setWorktree(event.target.checked)} />
        <span>Create a linked git worktree for the fork</span>
      </label>
      <p className="muted small">Forked threads copy the stored event history, model, mode and current working directory.</p>
    </Panel>
  );
}

export function ImportPanel() {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, refreshSessions, openSession, toast, notifyError } = useRuntimeActions();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState(state.activeCwd || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      if (!name.trim()) setName(file.name.replace(/\.json$/i, ""));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      event.target.value = "";
    }
  };

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.import", {
        json: text,
        name: name.trim() || undefined,
        cwd: cwd.trim() || undefined,
      });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      await openSession(result.session.id);
      toast("success", `Imported ${result.session.name}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "import thread");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Import thread"
      subtitle="Import a self-contained eikasia thread export"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button type="button" className="ghost" onClick={closePanel}>Cancel</button>
          <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
            {busy ? "Importing…" : "Import thread"}
          </button>
        </div>
      }
    >
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="row wrap gap-sm align-end">
        <label className="field grow-input">
          <span>Name (optional)</span>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Imported thread name" />
        </label>
        <label className="field grow-input">
          <span>Working directory (optional)</span>
          <input className="mono" value={cwd} onChange={(event) => setCwd(event.target.value)} placeholder={state.activeCwd || "current workspace cwd"} />
        </label>
        <button type="button" className="ghost" onClick={() => fileRef.current?.click()}>Load JSON file…</button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(event) => void readFile(event)} />
      </div>
      <label className="field">
        <span>Export JSON</span>
        <textarea
          className="mono settings-json"
          rows={12}
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder='Paste the output of "/export" here…'
        />
      </label>
      <p className="muted small">
        The imported thread keeps its stored events and metadata; if the saved cwd no longer exists, pass a working directory above.
      </p>
    </Panel>
  );
}
