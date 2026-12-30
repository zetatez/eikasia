import { confirmAction } from "../components/confirm";
import { useMemo, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatTime, relativeTime, useActiveSession, useRpcData } from "./common";

interface ShareRow {
  id: string;
  session_id: string;
  url: string;
  created_at: number;
  last_used_at?: number | null;
  active: boolean;
}

interface ShareCreated {
  id: string;
  session_id?: string;
  url: string;
  password: string;
  created_at?: number;
  warning?: string | null;
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const input = document.createElement("textarea");
      input.value = value;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const ok = document.execCommand("copy");
      input.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function SharesPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, closePanel, toast, notifyError, openSession } = useRuntimeActions();
  const active = useActiveSession();
  const initial = typeof context.sessionId === "string" ? context.sessionId : active.sessionId;
  const [sessionId, setSessionId] = useState<string>(initial ?? "");
  const { data, error, loading, reload } = useRpcData<{ shares: ShareRow[] }>(
    () => rpc("share.list", {}),
    [],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<ShareCreated | null>(null);
  const [onlyActive, setOnlyActive] = useState(false);

  const shares = useMemo(() => {
    const rows = data?.shares ?? [];
    return onlyActive ? rows.filter((row) => row.active) : rows;
  }, [data, onlyActive]);

  const sessionName = (id: string) =>
    state.sessions.find((item) => item.id === id)?.name ?? id.slice(0, 8);

  const create = async () => {
    if (!sessionId) return;
    setBusy("create");
    setFormError(null);
    try {
      const result = await rpc<ShareCreated>("share.create", { session_id: sessionId });
      setCreated(result);
      toast("success", "Share link created; copy the password now — it is shown only once.");
      reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
      notifyError(err, "create share");
    } finally {
      setBusy(null);
    }
  };

  const stop = async (row: ShareRow) => {
    if (!(await confirmAction({ message: `Revoke share ${row.id}? Anyone using this link will lose access.` }))) return;
    setBusy(`stop:${row.id}`);
    try {
      const result = await rpc<{ revoked: number }>("share.stop", { share_id: row.id });
      toast(result.revoked > 0 ? "success" : "info", result.revoked > 0 ? "Share revoked" : "Share was already revoked");
      if (created?.id === row.id) setCreated(null);
      reload();
    } catch (err) {
      notifyError(err, "revoke share");
    } finally {
      setBusy(null);
    }
  };

  const stopSession = async (sid: string) => {
    if (!(await confirmAction({ message: `Revoke every active share for “${sessionName(sid)}”?` }))) return;
    setBusy(`stop-session:${sid}`);
    try {
      const result = await rpc<{ revoked: number }>("share.stop", { session_id: sid });
      toast("success", `Revoked ${result.revoked} share${result.revoked === 1 ? "" : "s"}`);
      if (created?.session_id === sid) setCreated(null);
      reload();
    } catch (err) {
      notifyError(err, "revoke session shares");
    } finally {
      setBusy(null);
    }
  };

  const copy = async (label: string, value: string) => {
    const ok = await copyText(value);
    toast(ok ? "success" : "warning", ok ? `${label} copied` : `Copy failed — select and copy ${label} manually`);
  };

  const sessions = state.sessions.filter((item) => !item.archived);

  return (
    <Panel
      title="Shares"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <label className="checkbox-row">
            <input type="checkbox" checked={onlyActive} onChange={(event) => setOnlyActive(event.target.checked)} />
            <span>Active only</span>
          </label>
          <button type="button" className="ghost" onClick={reload} disabled={loading}>Refresh</button>
        </div>
      }
    >
      <ErrorNote message={formError ?? error} />
      <section className="panel-section">
        <h3>Create a share link</h3>
        <p className="muted small">
          Shares are read-only projections of public messages for guests. Creating a new share for a thread revokes its previous share.
        </p>
        <div className="row wrap gap-sm align-end">
          <label className="field grow-input">
            <span>Thread</span>
            <select value={sessionId} onChange={(event) => setSessionId(event.target.value)}>
              <option value="">Choose a thread…</option>
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.name} — {session.cwd}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" disabled={!sessionId || busy !== null} onClick={() => void create()}>
            {busy === "create" ? "Creating…" : "Create share"}
          </button>
        </div>
        {created ? (
          <div className="callout callout-accent share-created" role="status">
            <div className="row between wrap gap-sm">
              <strong>Share ready — password shown once</strong>
              <button type="button" className="ghost tiny" onClick={() => setCreated(null)}>Dismiss</button>
            </div>
            <label className="field">
              <span>URL</span>
              <div className="row gap-sm">
                <input className="mono" readOnly value={created.url} onFocus={(event) => event.currentTarget.select()} />
                <button type="button" className="ghost" onClick={() => void copy("URL", created.url)}>Copy</button>
              </div>
            </label>
            <label className="field">
              <span>One-time password</span>
              <div className="row gap-sm">
                <input className="mono" readOnly value={created.password} onFocus={(event) => event.currentTarget.select()} />
                <button type="button" className="ghost" onClick={() => void copy("Password", created.password)}>Copy</button>
              </div>
            </label>
            {created.warning ? (
              <p className="small warn-text">{created.warning}</p>
            ) : null}
            <p className="muted small">
              This password is not stored in plaintext anywhere. If you lose it, revoke the share and create a new one.
              {created.session_id ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => { void openSession(created.session_id as string); closePanel(); }}
                  >
                    Open thread
                  </button>
                </>
              ) : null}
            </p>
          </div>
        ) : null}
      </section>

      <h3>Existing shares</h3>
      {loading && !data ? <LoadingRow /> : null}
      {data && shares.length === 0 ? (
        <EmptyState title="No shares" body={onlyActive ? "No active share links right now." : "Create a share link above to let a guest read a conversation."} />
      ) : null}
      <div className="list">
        {shares.map((row) => (
          <div key={row.id} className={`list-row column ${row.active ? "" : "dimmed"}`}>
            <div className="row between wrap gap-sm">
              <div className="row wrap gap-sm align-center">
                <Badge tone={row.active ? "ok" : "neutral"}>{row.active ? "active" : "revoked"}</Badge>
                <strong>{sessionName(row.session_id)}</strong>
                <span className="muted small mono">{row.id.slice(0, 12)}</span>
              </div>
              <div className="row gap-sm wrap">
                {row.active ? (
                  <>
                    <button type="button" className="ghost tiny" onClick={() => void copy("URL", row.url)}>Copy URL</button>
                    <button
                      type="button"
                      className="ghost tiny"
                      onClick={() => { void openSession(row.session_id); closePanel(); }}
                    >
                      Open thread
                    </button>
                    <button
                      type="button"
                      className="danger tiny-button"
                      disabled={busy !== null}
                      onClick={() => void stop(row)}
                    >
                      {busy === `stop:${row.id}` ? "Revoking…" : "Revoke"}
                    </button>
                  </>
                ) : null}
              </div>
            </div>
            <div className="mono small wrap-any muted">{row.url}</div>
            <div className="row wrap gap-sm small muted">
              <span>created {formatTime(row.created_at)}</span>
              <span>last used {row.last_used_at ? relativeTime(row.last_used_at) : "never"}</span>
              {row.active ? (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy !== null}
                  onClick={() => void stopSession(row.session_id)}
                >
                  {busy === `stop-session:${row.session_id}` ? "Revoking all…" : "Revoke all for thread"}
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
