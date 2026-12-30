import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { formatDuration, useActiveSession } from "./common";

interface TerminalRun {
  id: number;
  command: string;
  ok: boolean;
  output: string;
  durationMs: number;
  ts: number;
}

function loadHistory(sessionId: string): TerminalRun[] {
  try {
    const raw = localStorage.getItem(`eikasia.web.terminal.${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as TerminalRun[];
    return Array.isArray(parsed) ? parsed.slice(-30) : [];
  } catch {
    return [];
  }
}

function saveHistory(sessionId: string, runs: TerminalRun[]) {
  try {
    localStorage.setItem(`eikasia.web.terminal.${sessionId}`, JSON.stringify(runs.slice(-30)));
  } catch {
    // Storage may be read-only; terminal output stays in memory.
  }
}

export function TerminalPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel, notifyError, toast } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const { session, transcript } = useRuntimeSelector(
    (s) => ({
      session: s.sessions.find((item) => item.id === sessionId) ?? active.session,
      transcript: sessionId ? s.transcripts[sessionId] : undefined,
    }),
    shallowEqual,
  );
  const [command, setCommand] = useState("");
  const [runs, setRuns] = useState<TerminalRun[]>(() => (sessionId ? loadHistory(sessionId) : []));
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextId = useRef(Date.now());
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRuns(sessionId ? loadHistory(sessionId) : []);
    setError(null);
  }, [sessionId]);

  useEffect(() => {
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [runs, running]);

  const eventCommands = useMemo(() => {
    const list: string[] = [];
    for (const event of transcript?.events ?? []) {
      if (event.kind !== "tool_call") continue;
      const payload = event.payload as Record<string, any>;
      if (payload.tool !== "exec_command") continue;
      const cmd = payload.arguments?.command ?? payload.arguments?.cmd;
      if (typeof cmd === "string" && cmd.trim() && !list.includes(cmd)) list.push(cmd);
    }
    return list.slice(-20).reverse();
  }, [transcript?.events]);

  if (!sessionId || !session) {
    return (
      <Panel title="Terminal" onClose={closePanel}>
        <EmptyState title="No active thread" body="Focus a thread to run commands in its workspace." />
      </Panel>
    );
  }

  const run = async () => {
    const trimmed = command.trim();
    if (!trimmed || running) return;
    setRunning(true);
    setError(null);
    const started = Date.now();
    try {
      const result = await rpc<{ ok: boolean; output: string }>("shell.run", {
        session_id: sessionId,
        command: trimmed,
      });
      const entry: TerminalRun = {
        id: nextId.current++,
        command: trimmed,
        ok: result.ok,
        output: result.output ?? "",
        durationMs: Date.now() - started,
        ts: Date.now(),
      };
      const next = [...runs, entry];
      setRuns(next);
      saveHistory(sessionId, next);
      setCommand("");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      const entry: TerminalRun = {
        id: nextId.current++,
        command: trimmed,
        ok: false,
        output: message,
        durationMs: Date.now() - started,
        ts: Date.now(),
      };
      const next = [...runs, entry];
      setRuns(next);
      saveHistory(sessionId, next);
      notifyError(err, "shell.run");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Panel
      title="Terminal"
      subtitle={`${session.cwd} · one-shot shell.run (no interactive PTY)`}
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <span className="muted small">Commands run as tool calls in this thread and are subject to its permission mode.</span>
          {runs.length > 0 ? (
            <button type="button" className="ghost small-button" onClick={() => { setRuns([]); saveHistory(sessionId, []); }}>
              Clear history
            </button>
          ) : null}
        </div>
      }
    >
      <div className="terminal-output" ref={outputRef} aria-live="polite">
        {runs.length === 0 && !running ? (
          <p className="muted small">No commands run yet in this browser session.</p>
        ) : null}
        {runs.map((entry) => (
          <div key={entry.id} className="terminal-run">
            <div className="terminal-command">
              <span className="prompt-mark">$</span>
              <code>{entry.command}</code>
              <span className={`badge ${entry.ok ? "badge-ok" : "badge-error"}`}>{entry.ok ? "exit 0" : "failed"}</span>
              <span className="muted small">{formatDuration(entry.durationMs)}</span>
              <button
                type="button"
                className="ghost tiny"
                onClick={() => void navigator.clipboard?.writeText(entry.output).then(() => toast("info", "Output copied")).catch(() => undefined)}
              >
                Copy
              </button>
              <button type="button" className="ghost tiny" onClick={() => setCommand(entry.command)}>
                Reuse
              </button>
            </div>
            {entry.output ? <pre className={`terminal-text ${entry.ok ? "" : "failed"}`}>{entry.output}</pre> : null}
          </div>
        ))}
        {running ? (
          <div className="terminal-running" role="status">
            <span className="spinner" aria-hidden="true" /> Running {command.trim() || "command"}…
          </div>
        ) : null}
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      {eventCommands.length > 0 ? (
        <details className="disclosure">
          <summary>Recent thread commands ({eventCommands.length})</summary>
          <div className="chip-list">
            {eventCommands.map((cmd) => (
              <button key={cmd} type="button" className="chip clickable mono" onClick={() => setCommand(cmd)} title={cmd}>
                {cmd.length > 70 ? `${cmd.slice(0, 67)}…` : cmd}
              </button>
            ))}
          </div>
        </details>
      ) : null}
      <div className="terminal-input-row">
        <textarea
          rows={2}
          className="mono grow-input"
          placeholder="Command to run in the thread workspace…"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void run();
            }
          }}
        />
        <button type="button" className="primary" disabled={running || !command.trim()} onClick={() => void run()}>
          {running ? "Running…" : "Run"}
        </button>
      </div>
      <p className="muted small">Ctrl/Cmd+Enter runs. Long commands return when finished or at the configured command timeout.</p>
    </Panel>
  );
}
