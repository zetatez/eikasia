import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatBytes, formatDuration, useRpcData } from "./common";

interface StatsResult {
  version: string;
  uptime_secs: number;
  sessions: number;
  archived_sessions: number;
  running_sessions: number;
  events: number;
  db_bytes: number;
  blob_count: number;
  blob_bytes: number;
  skills: number;
  mcp_servers: number;
  default_model: string;
}

export function StatsPanel() {
  const state = useRuntimeSelector(
    (s) => ({ connection: s.connection }),
    shallowEqual,
  );
  const { rpc, closePanel, dispatch, toast, notifyError } = useRuntimeActions();
  const { data, error, loading, reload } = useRpcData<StatsResult>(() => rpc("stats", {}), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [maxSubagents, setMaxSubagents] = useState<number>(4);

  const reloadConfig = async () => {
    setBusy("reload-config");
    setActionError(null);
    try {
      const result = await rpc<{ reloaded: boolean; paths?: string[] }>("config.reload", {});
      toast("success", result.reloaded ? "Configuration reloaded" : "Configuration unchanged");
      if (Array.isArray(result.paths) && result.paths.length > 0) {
        toast("info", `Loaded from ${result.paths.join(", ")}`);
      }
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      notifyError(err, "reload config");
    } finally {
      setBusy(null);
    }
  };

  const setSubagents = async () => {
    setBusy("subagents");
    setActionError(null);
    try {
      const result = await rpc<{ max_parallel_subagents: number }>("config.subagents", {
        max_parallel_subagents: maxSubagents,
      });
      toast("success", `Subagent concurrency: ${result.max_parallel_subagents}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      notifyError(err, "set subagent concurrency");
    } finally {
      setBusy(null);
    }
  };

  const reconnect = () => {
    // The SSE loop owns reconnection; reloading the page is the blunt way to reset state if needed.
    dispatch({ type: "toast/push", kind: "info", message: "Connection status is managed automatically; try again if needed." });
  };

  return (
    <Panel
      title="Stats & daemon"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button type="button" className="ghost" onClick={reload} disabled={loading}>Refresh</button>
          <button type="button" className="primary" onClick={() => void reloadConfig()} disabled={busy !== null}>
            {busy === "reload-config" ? "Reloading…" : "Reload config"}
          </button>
        </div>
      }
    >
      <ErrorNote message={actionError ?? error} />
      {loading && !data ? <LoadingRow /> : null}
      {data ? (
        <div className="stat-grid">
          <div className="stat-card"><span className="muted small">Version</span><strong className="mono">{data.version}</strong></div>
          <div className="stat-card"><span className="muted small">Uptime</span><strong>{formatDuration(data.uptime_secs * 1000)}</strong></div>
          <div className="stat-card"><span className="muted small">Sessions</span><strong>{data.sessions}</strong><span className="muted tiny">{data.running_sessions} running · {data.archived_sessions} archived</span></div>
          <div className="stat-card"><span className="muted small">Events stored</span><strong>{data.events.toLocaleString()}</strong></div>
          <div className="stat-card"><span className="muted small">Database</span><strong>{formatBytes(data.db_bytes)}</strong></div>
          <div className="stat-card"><span className="muted small">Blobs</span><strong>{data.blob_count}</strong><span className="muted tiny">{formatBytes(data.blob_bytes)}</span></div>
          <div className="stat-card"><span className="muted small">Skills</span><strong>{data.skills}</strong></div>
          <div className="stat-card"><span className="muted small">MCP servers</span><strong>{data.mcp_servers}</strong></div>
          <div className="stat-card span-2"><span className="muted small">Default model</span><strong className="mono wrap-any">{data.default_model || "daemon default"}</strong></div>
        </div>
      ) : null}
      <section className="panel-section">
        <h3>Connection</h3>
        <div className="row wrap gap-sm align-center">
          <Badge tone={state.connection === "open" ? "ok" : state.connection === "reconnecting" ? "warn" : "neutral"}>{state.connection}</Badge>
          <span className="muted small">SSE notifications stream automatically reconnects and fills missed events when the connection returns.</span>
          <button type="button" className="ghost tiny" onClick={reconnect}>Info</button>
        </div>
      </section>
      <section className="panel-section">
        <h3>Runtime concurrency</h3>
        <p className="muted small">Cap on parallel spawn_agent workers for this daemon process.</p>
        <div className="row gap-sm wrap align-center">
          <select value={maxSubagents} onChange={(event) => setMaxSubagents(Number(event.target.value))}>
            {[2, 4, 8, 16, 32, 64, 128, 256].map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
          <button type="button" className="primary" onClick={() => void setSubagents()} disabled={busy !== null}>
            {busy === "subagents" ? "Applying…" : "Apply cap"}
          </button>
        </div>
      </section>
      <section className="panel-section">
        <h3>Quick links</h3>
        <div className="row wrap gap-sm">
          <button type="button" className="ghost" onClick={() => { closePanel(); }}>Close</button>
        </div>
      </section>
    </Panel>
  );
}
