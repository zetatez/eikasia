import { confirmAction } from "../components/confirm";
import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import { Badge, ErrorNote, formatTime, relativeTime, useRpcData } from "./common";

interface ClientTokenRow {
  id: string;
  name: string;
  scope: string;
  created_at: number;
  last_used_at?: number | null;
  revoked: boolean;
}

interface PairCreated {
  code: string;
  expires_at: number;
  http?: string | null;
  scope?: string;
}

const SCOPES: Array<{ value: string; label: string; hint: string }> = [
  { value: "read", label: "read", hint: "List sessions, transcripts and diffs only" },
  { value: "submit", label: "submit", hint: "Read plus send prompts and answer questions" },
  { value: "approve", label: "approve", hint: "Submit plus respond to approvals and patches" },
  { value: "full", label: "full", hint: "Trusted owner tooling — still fenced from web-owner-only powers" },
];

export function PairingPanel() {
  const { rpc, closePanel, toast, notifyError } = useRuntimeActions();
  const { data, error, loading, reload } = useRpcData<{ clients: ClientTokenRow[] }>(
    () => rpc("pair.list", {}),
    [],
  );
  const [name, setName] = useState("");
  const [scope, setScope] = useState("full");
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<PairCreated | null>(null);

  const create = async () => {
    if (!name.trim()) return;
    setBusy("create");
    setFormError(null);
    try {
      const result = await rpc<PairCreated>("pair.create", { name: name.trim(), scope });
      setCreated(result);
      setName("");
      toast("success", "Pairing code created");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
      notifyError(err, "create pairing code");
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (row: ClientTokenRow) => {
    if (!(await confirmAction({ message: `Revoke paired client “${row.name}”? It will lose access immediately.` }))) return;
    setBusy(`revoke:${row.id}`);
    try {
      const result = await rpc<{ revoked: boolean }>("pair.revoke", { id: row.id });
      toast(result.revoked ? "success" : "info", result.revoked ? "Client revoked" : "Client was already revoked");
      reload();
    } catch (err) {
      notifyError(err, "revoke client");
    } finally {
      setBusy(null);
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast("success", "Copied");
    } catch {
      toast("warning", "Copy failed — select the text manually");
    }
  };

  return (
    <Panel
      title="Pairing"
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost" onClick={reload} disabled={loading}>
          Refresh
        </button>
      }
    >
      <p className="muted small">
        Web sign-in uses its own password cookie session. Pairing is for the TUI and other eikasia clients; the code is entered in the client's pairing screen.
      </p>
      <ErrorNote message={formError ?? error} />
      <section className="panel-section">
        <h3>Create a pairing code</h3>
        <div className="form-grid">
          <label className="field">
            <span>Client name</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. laptop-tui" />
          </label>
          <label className="field">
            <span>Scope</span>
            <select value={scope} onChange={(event) => setScope(event.target.value)}>
              {SCOPES.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <p className="muted small span-2">
            {SCOPES.find((item) => item.value === scope)?.hint}
          </p>
          <div className="field row align-end">
            <button type="button" className="primary" disabled={!name.trim() || busy !== null} onClick={() => void create()}>
              {busy === "create" ? "Creating…" : "Create code"}
            </button>
          </div>
        </div>
        {created ? (
          <div className="callout callout-accent" role="status">
            <div className="row between wrap gap-sm">
              <strong>Pairing code</strong>
              <button type="button" className="ghost tiny" onClick={() => setCreated(null)}>Dismiss</button>
            </div>
            <div className="row gap-sm wrap align-center">
              <code className="pair-code">{created.code}</code>
              <button type="button" className="ghost tiny" onClick={() => void copy(created.code)}>Copy code</button>
              {created.http ? (
                <button type="button" className="ghost tiny" onClick={() => void copy(String(created.http).replace(/\/pair$/, ""))}>
                  Copy address
                </button>
              ) : null}
              {created.scope ? <Badge tone="accent">{created.scope}</Badge> : null}
            </div>
            <p className="small">
              Expires {new Date(created.expires_at).toLocaleString()} ({relativeTime(created.expires_at)}).
              {created.http ? <> Enter it at <span className="mono">{created.http}</span>.</> : null}
            </p>
          </div>
        ) : null}
      </section>

      <h3>Paired clients</h3>
      {loading && !data ? <LoadingRow /> : null}
      {data && data.clients.length === 0 ? (
        <EmptyState title="No paired clients" body="Create a code above and enter it in a TUI or other client." />
      ) : null}
      <div className="list">
        {(data?.clients ?? []).map((row) => (
          <div key={row.id} className={`list-row column ${row.revoked ? "dimmed" : ""}`}>
            <div className="row between wrap gap-sm">
              <div className="row wrap gap-sm align-center">
                <Badge tone={row.revoked ? "neutral" : "ok"}>{row.revoked ? "revoked" : "active"}</Badge>
                <strong>{row.name || "(unnamed)"}</strong>
                <Badge tone="accent">{row.scope}</Badge>
              </div>
              {!row.revoked ? (
                <button
                  type="button"
                  className="danger tiny-button"
                  disabled={busy !== null}
                  onClick={() => void revoke(row)}
                >
                  {busy === `revoke:${row.id}` ? "Revoking…" : "Revoke"}
                </button>
              ) : null}
            </div>
            <div className="row wrap gap-sm small muted">
              <span className="mono">{row.id}</span>
              <span>paired {formatTime(row.created_at)}</span>
              <span>last used {row.last_used_at ? relativeTime(row.last_used_at) : "never"}</span>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
