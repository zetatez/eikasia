import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import { Badge, ErrorNote, useRpcData } from "./common";

interface McpServerRow {
  name: string;
  enabled: boolean;
  command: string;
  tools: number;
  resources?: number;
  prompts?: number;
  error?: string | null;
}

export function McpPanel() {
  const { rpc, closePanel, toast, notifyError } = useRuntimeActions();
  const { data, error, loading, reload } = useRpcData<{ servers: McpServerRow[] }>(
    () => rpc("mcp.list", {}),
    [],
  );
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = async (row: McpServerRow) => {
    setBusy(`toggle:${row.name}`);
    try {
      await rpc("mcp.set_enabled", { name: row.name, enabled: !row.enabled });
      toast("success", `${row.name} ${row.enabled ? "disabled" : "enabled"}`);
      reload();
    } catch (err) {
      notifyError(err, "toggle mcp server");
    } finally {
      setBusy(null);
    }
  };

  const reloadAll = async () => {
    setBusy("reload");
    try {
      await rpc("mcp.reload", {});
      toast("success", "MCP connections cleared; servers reconnect on demand");
      reload();
    } catch (err) {
      notifyError(err, "reload mcp");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title="MCP servers"
      subtitle="Model Context Protocol connections"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button type="button" className="ghost" onClick={reload} disabled={loading}>Refresh</button>
          <button type="button" className="primary" onClick={() => void reloadAll()} disabled={busy !== null}>
            {busy === "reload" ? "Reloading…" : "Reload connections"}
          </button>
        </div>
      }
    >
      <ErrorNote message={error} />
      <p className="muted small">
        Enable or disable configured servers. Disabling drops cached connections so another turn cannot call its tools.
      </p>
      {loading && !data ? <LoadingRow /> : null}
      {data && data.servers.length === 0 ? (
        <EmptyState title="No MCP servers configured" body="Add [mcp.servers.<name>] entries to your eikasia config, then reload." />
      ) : null}
      <div className="list">
        {(data?.servers ?? []).map((row) => (
          <div key={row.name} className="list-row column">
            <div className="row between wrap gap-sm">
              <div className="row gap-sm wrap align-center">
                <Badge tone={!row.enabled ? "neutral" : row.error ? "error" : "ok"}>
                  {!row.enabled ? "disabled" : row.error ? "error" : "connected"}
                </Badge>
                <strong>{row.name}</strong>
                <span className="mono small muted wrap-any">{row.command}</span>
              </div>
              <button
                type="button"
                className={row.enabled ? "ghost" : "primary"}
                disabled={busy !== null}
                onClick={() => void toggle(row)}
              >
                {busy === `toggle:${row.name}` ? "…" : row.enabled ? "Disable" : "Enable"}
              </button>
            </div>
            <div className="row gap-sm wrap small muted">
              <span>{row.tools} tool{row.tools === 1 ? "" : "s"}</span>
              {row.resources ? <span>{row.resources} resources</span> : null}
              {row.prompts ? <span>{row.prompts} prompts</span> : null}
            </div>
            {row.error ? <p className="form-error small">{row.error}</p> : null}
          </div>
        ))}
      </div>
    </Panel>
  );
}
