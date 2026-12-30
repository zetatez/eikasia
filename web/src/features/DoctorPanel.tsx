import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import { Badge, ErrorNote, useActiveSession, useRpcData } from "./common";

interface Diagnostic {
  path: string;
  line: number;
  character: number;
  severity: string;
  message: string;
}

interface LspResult {
  diagnostics: Diagnostic[];
  files: number;
  servers: string[];
  skipped: number;
}

function severityTone(severity: string): "error" | "warn" | "accent" | "neutral" {
  const value = severity.toLowerCase();
  if (value === "error" || value === "1") return "error";
  if (value === "warning" || value === "warn" || value === "2") return "warn";
  if (value === "information" || value === "info" || value === "3") return "accent";
  return "neutral";
}

export function DoctorPanel() {
  const { rpc, closePanel, notifyError, toast } = useRuntimeActions();
  const active = useActiveSession();
  const { data, error, loading, reload } = useRpcData<{ lines: string[]; plugins?: { plugins: Array<{ name: string; state: string; error?: string }> } }>(
    async () => {
      const report = await rpc<{ lines: string[] }>("doctor.report", {});
      return report;
    },
    [],
  );
  const [lsp, setLsp] = useState<LspResult | null>(null);
  const [lspError, setLspError] = useState<string | null>(null);
  const [lspBusy, setLspBusy] = useState(false);
  const [maxFiles, setMaxFiles] = useState(200);

  const runLsp = async () => {
    if (!active.sessionId) {
      toast("warning", "Focus a thread to inspect its workspace.");
      return;
    }
    setLspBusy(true);
    setLspError(null);
    try {
      const result = await rpc<LspResult>("lsp.workspace", {
        session_id: active.sessionId,
        max_files: maxFiles,
      });
      setLsp(result);
    } catch (err) {
      setLspError(err instanceof Error ? err.message : String(err));
      notifyError(err, "workspace LSP");
    } finally {
      setLspBusy(false);
    }
  };

  return (
    <Panel
      title="Doctor"
      subtitle="Daemon diagnostics and workspace language-server check"
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost" onClick={reload} disabled={loading}>
          Refresh
        </button>
      }
    >
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow label="Running diagnostics…" /> : null}
      {data && data.lines.length > 0 ? (
        <pre className="tool-pre doctor-report">{data.lines.join("\n")}</pre>
      ) : null}
      {data && data.lines.length === 0 ? <EmptyState title="Doctor report is empty" /> : null}

      <section className="panel-section">
        <h3>Workspace LSP diagnostics</h3>
        {!active.sessionId ? (
          <p className="muted small">Focus a thread to inspect its workspace.</p>
        ) : (
          <>
            <div className="row wrap gap-sm align-end">
              <label className="field">
                <span>Max files</span>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={maxFiles}
                  onChange={(event) => setMaxFiles(Math.max(1, Math.min(2000, Number(event.target.value) || 200)))}
                />
              </label>
              <button type="button" className="primary" disabled={lspBusy} onClick={() => void runLsp()}>
                {lspBusy ? "Checking…" : `Check ${active.session?.name ?? "workspace"}`}
              </button>
              {lsp ? <button type="button" className="ghost" onClick={() => setLsp(null)}>Clear</button> : null}
            </div>
            <ErrorNote message={lspError} />
            {lsp ? (
              <>
                <div className="row wrap gap-sm small muted">
                  <span>{lsp.files} files opened</span>
                  <span>{lsp.servers.length} server{lsp.servers.length === 1 ? "" : "s"}: {lsp.servers.join(", ") || "none"}</span>
                  {lsp.skipped ? <span>{lsp.skipped} skipped</span> : null}
                </div>
                {lsp.diagnostics.length === 0 ? (
                  <p className="small ok-text">No diagnostics reported.</p>
                ) : (
                  <div className="list">
                    {lsp.diagnostics.map((diag, index) => (
                      <div key={index} className="list-row column">
                        <div className="row wrap gap-sm align-center">
                          <Badge tone={severityTone(diag.severity)}>{diag.severity}</Badge>
                          <span className="mono small wrap-any">
                            {diag.path}:{diag.line + 1}:{diag.character + 1}
                          </span>
                        </div>
                        <span className="small">{diag.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </>
        )}
      </section>
    </Panel>
  );
}
