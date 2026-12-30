import { confirmAction } from "../components/confirm";
import { useEffect, useMemo, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatBytes, formatDuration, relativeTime, useRpcData } from "./common";

interface ProcessInfo {
  id: string;
  session_id: string;
  command: string;
  cwd: string;
  pid: number;
  status: "running" | "exited" | "killed" | "failed" | string;
  exit_code?: number | null;
  started_ms: number;
  ended_ms?: number | null;
  bytes: number;
  truncated: boolean;
  log: string;
}

interface ProcessOutput {
  process_id: string;
  text: string;
  bytes: number;
  truncated: boolean;
  status: string;
  exit_code?: number | null;
  percent?: number | null;
  eta_secs?: number | null;
}

export function ProcessesPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ processes: s.processes }),
    shallowEqual,
  );
  const { rpc, notifyError, toast, closePanel } = useRuntimeActions();
  const sessionId = typeof context.sessionId === "string" ? context.sessionId : undefined;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [outputError, setOutputError] = useState<string | null>(null);
  const { data, error, loading, reload } = useRpcData<{ processes: ProcessInfo[] }>(
    () => rpc("process.list", sessionId ? { session_id: sessionId } : {}),
    [sessionId],
  );
  const version = state.processes.version;

  useEffect(() => {
    if (version === 0) return;
    const timer = setTimeout(() => reload(), 250);
    return () => clearTimeout(timer);
  }, [reload, version]);

  const processes = useMemo(() => {
    const rows = data?.processes ?? [];
    return [...rows].sort((a, b) => b.started_ms - a.started_ms);
  }, [data]);

  const selected = processes.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    if (!selectedId) {
      setLive("");
      return;
    }
    let alive = true;
    setOutputError(null);
    const streamChunk = state.processes.streams[selectedId] ?? "";
    rpc<ProcessOutput>("process.output", { process_id: selectedId, max_bytes: 64 * 1024 })
      .then((result) => {
        if (!alive) return;
        setLive(`${result.text ?? ""}${streamChunk && !result.text.endsWith(streamChunk) ? streamChunk : ""}`);
      })
      .catch((err) => {
        if (!alive) return;
        setOutputError(err instanceof Error ? err.message : String(err));
        setLive(streamChunk);
      });
    return () => {
      alive = false;
    };
  }, [rpc, selectedId, state.processes.streams]);

  const kill = async (process: ProcessInfo) => {
    if (!(await confirmAction({ message: `Stop process ${process.id.slice(0, 8)} (${process.command})?` }))) return;
    setBusy(process.id);
    try {
      const result = await rpc<{ killed: boolean }>("process.kill", { process_id: process.id });
      toast(result.killed ? "success" : "info", result.killed ? "Process stopped" : "Process already exited");
      reload();
    } catch (err) {
      notifyError(err, "kill process");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel title="Processes" subtitle={sessionId ? undefined : "All sessions"} size="wide" onClose={closePanel}>
      <div className="row between wrap gap-sm">
        <p className="muted small">Background commands spawned by tools. Output streams live while this panel is open.</p>
        <button type="button" className="ghost small-button" onClick={reload}>Refresh</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow /> : null}
      {data && processes.length === 0 ? <EmptyState title="No background processes" /> : null}
      <div className="picker-shell">
        <div className="picker-rows">
          {processes.map((process) => (
            <button
              key={process.id}
              type="button"
              className={`choice picker-row ${process.id === selectedId ? "selected" : ""}`}
              onClick={() => setSelectedId(process.id)}
            >
              <span className="row between gap-sm">
                <strong className="mono">{process.id.slice(0, 8)}</strong>
                <Badge tone={process.status === "running" ? "accent" : process.status === "exited" ? "ok" : "error"}>
                  {process.status}
                </Badge>
              </span>
              <span className="mono small truncate">{process.command}</span>
              <span className="muted tiny">
                {formatBytes(process.bytes)} · {formatDuration(Math.max(0, (process.ended_ms ?? Date.now()) - process.started_ms))} · {relativeTime(process.started_ms)}
              </span>
            </button>
          ))}
        </div>
        <div className="picker-preview-pane">
          {selected ? (
            <>
              <div className="row wrap gap-sm align-center">
                <strong className="mono">{selected.command}</strong>
                <Badge tone={selected.status === "running" ? "accent" : "neutral"}>{selected.status}</Badge>
                {selected.exit_code != null ? <span className="muted small">exit {selected.exit_code}</span> : null}
                {selected.status === "running" ? (
                  <button type="button" className="danger small-button" disabled={busy === selected.id} onClick={() => void kill(selected)}>
                    {busy === selected.id ? "Stopping…" : "Stop"}
                  </button>
                ) : null}
              </div>
              <p className="muted tiny mono wrap-any">{selected.cwd}</p>
              <ErrorNote message={outputError} />
              <pre className="picker-preview">{live || "(no output yet)"}</pre>
            </>
          ) : (
            <p className="muted small">Select a process to inspect its output.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}
