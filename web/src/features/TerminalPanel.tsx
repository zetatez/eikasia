import { useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Panel, EmptyState } from "../components/Panel";
import { baseUrl } from "../api/client";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { useActiveSession } from "./common";

const FALLBACK_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

type TerminalStatus = "connecting" | "connected" | "exited" | "disconnected" | "error";

function cssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function terminalTheme(): ITheme {
  return {
    background: cssVar("--bg-code", "#0b0e12"),
    foreground: cssVar("--text", "#e7edf4"),
    cursor: cssVar("--accent", "#5b9cff"),
    cursorAccent: cssVar("--bg-code", "#0b0e12"),
    selectionBackground: cssVar("--selection", "rgb(91 156 255 / 0.3)"),
    black: cssVar("--bg-elev-2", "#1b2129"),
    red: cssVar("--error", "#f47067"),
    green: cssVar("--ok", "#4cc38a"),
    yellow: cssVar("--warn", "#e3b341"),
    blue: cssVar("--accent", "#5b9cff"),
    magenta: cssVar("--accent-strong", "#7db2ff"),
    cyan: cssVar("--ok", "#4cc38a"),
    white: cssVar("--text-2", "#c1cbd7"),
    brightBlack: cssVar("--muted", "#8b98a8"),
    brightRed: cssVar("--error", "#f47067"),
    brightGreen: cssVar("--ok", "#4cc38a"),
    brightYellow: cssVar("--warn", "#e3b341"),
    brightBlue: cssVar("--accent-strong", "#7db2ff"),
    brightMagenta: cssVar("--accent-strong", "#7db2ff"),
    brightCyan: cssVar("--ok", "#4cc38a"),
    brightWhite: cssVar("--text", "#e7edf4"),
  };
}

function terminalFontSize(): number {
  const raw = cssVar("--transcript-font-size", "13px");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.min(20, Math.max(11, Math.round(parsed))) : 13;
}

/** Same-origin WebSocket URL for one session's interactive PTY. */
export function terminalSocketUrl(sessionId: string, cols: number, rows: number): string {
  const base = baseUrl();
  const current =
    typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : "http://localhost/";
  const url = new URL(base.endsWith("/") ? base : `${base}/`, current);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/web/terminal`;
  url.search = "";
  url.hash = "";
  url.searchParams.set("session_id", sessionId);
  url.searchParams.set("cols", String(Math.max(1, Math.round(cols))));
  url.searchParams.set("rows", String(Math.max(1, Math.round(rows))));
  return url.toString();
}

interface ServerEvent {
  type?: string;
  code?: number | null;
  message?: string;
  shell?: string;
  cwd?: string;
}

export function TerminalPanel({ context }: { context: Record<string, unknown> }) {
  const { closePanel } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const { session } = useRuntimeSelector(
    (s) => ({
      session: s.sessions.find((item) => item.id === sessionId) ?? active.session,
    }),
    shallowEqual,
  );
  const [status, setStatus] = useState<TerminalStatus>("connecting");
  const [shell, setShell] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const shellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = shellRef.current;
    if (!container || !sessionId) return;
    let disposed = false;
    let exited = false;
    let failed = false;
    let socket: WebSocket | null = null;
    let frame: number | null = null;
    let observer: ResizeObserver | null = null;

    setStatus("connecting");
    setShell(null);
    setExitCode(undefined);
    setError(null);

    const term = new Terminal({
      cols: 80,
      rows: 24,
      cursorBlink: true,
      scrollback: 5000,
      fontFamily: cssVar("--font-mono", FALLBACK_MONO),
      fontSize: terminalFontSize(),
      theme: terminalTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);

    const fitNow = () => {
      try {
        fit.fit();
      } catch {
        // The panel may be measured before it has a non-zero box.
      }
    };
    fitNow();

    const send = (message: Record<string, unknown>) => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };

    const dataSub = term.onData((data) => send({ type: "input", data }));
    const resizeSub = term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));

    const ws = new WebSocket(terminalSocketUrl(sessionId, term.cols, term.rows));
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.onopen = () => {
      if (disposed) return;
      setStatus("connected");
      send({ type: "resize", cols: term.cols, rows: term.rows });
      term.focus();
    };
    ws.onmessage = (event) => {
      if (disposed) return;
      if (typeof event.data === "string") {
        try {
          const message = JSON.parse(event.data) as ServerEvent;
          if (message.type === "ready") {
            if (typeof message.shell === "string") setShell(message.shell);
          } else if (message.type === "exit") {
            exited = true;
            setExitCode(typeof message.code === "number" ? message.code : null);
            setStatus("exited");
          } else if (message.type === "error") {
            failed = true;
            setError(message.message ?? "terminal error");
          }
        } catch {
          // Ignore malformed control frames; PTY output arrives as binary.
        }
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      } else if (typeof Blob !== "undefined" && event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buffer) => {
          if (!disposed) term.write(new Uint8Array(buffer));
        });
      }
    };
    ws.onerror = () => {
      if (disposed) return;
      failed = true;
      setError("terminal connection failed");
    };
    ws.onclose = () => {
      if (disposed || exited) return;
      setStatus(failed ? "error" : "disconnected");
    };

    const stopAppKeys = (event: KeyboardEvent) => {
      // A focused terminal owns every key: Escape belongs to vim, Tab to shell
      // completion, and global shortcuts must not fire while typing commands.
      event.stopPropagation();
    };
    const stopAppKeysUp = (event: KeyboardEvent) => {
      event.stopPropagation();
    };
    container.addEventListener("keydown", stopAppKeys);
    container.addEventListener("keyup", stopAppKeysUp);
    container.addEventListener("keypress", stopAppKeys);

    const focusTerminal = () => term.focus();
    container.addEventListener("mousedown", focusTerminal);

    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          if (!disposed) fitNow();
        });
      });
      observer.observe(container);
    }
    const onWindowResize = () => fitNow();
    window.addEventListener("resize", onWindowResize);

    const syncAppearance = () => {
      term.options.theme = terminalTheme();
      term.options.fontSize = terminalFontSize();
      term.options.fontFamily = cssVar("--font-mono", FALLBACK_MONO);
      fitNow();
    };
    const themeObserver = new MutationObserver(() => {
      if (!disposed) syncAppearance();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style"],
    });

    term.focus();

    return () => {
      disposed = true;
      observer?.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("resize", onWindowResize);
      container.removeEventListener("keydown", stopAppKeys);
      container.removeEventListener("keyup", stopAppKeysUp);
      container.removeEventListener("keypress", stopAppKeys);
      container.removeEventListener("mousedown", focusTerminal);
      if (frame !== null) cancelAnimationFrame(frame);
      dataSub.dispose();
      resizeSub.dispose();
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, "panel closed");
      }
      term.dispose();
    };
  }, [sessionId, generation]);

  if (!sessionId || !session) {
    return (
      <Panel title="Terminal" onClose={closePanel}>
        <EmptyState title="No active thread" body="Focus a thread to open a shell in its workspace." />
      </Panel>
    );
  }

  const statusText =
    status === "connecting"
      ? "Connecting shell…"
      : status === "connected"
        ? `Connected${shell ? ` · ${shell}` : ""}`
        : status === "exited"
          ? `Shell exited${exitCode === undefined || exitCode === null ? "" : ` (code ${exitCode})`}`
          : status === "error"
            ? "Connection failed"
            : "Disconnected";
  const restartLabel = status === "connected" || status === "connecting" ? "Restart" : "Start new shell";

  return (
    <Panel
      title="Terminal"
      subtitle={`${session.cwd} · interactive PTY`}
      size="wide"
      className="terminal-panel"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm terminal-footer">
          <span className={`terminal-status terminal-status-${status}`} role="status">
            {statusText}
          </span>
          <span className="row gap-sm">
            <button
              type="button"
              className="ghost"
              disabled={status === "connecting"}
              onClick={() => setGeneration((value) => value + 1)}
            >
              {restartLabel}
            </button>
            <button type="button" className="ghost" onClick={closePanel}>
              Close
            </button>
          </span>
        </div>
      }
    >
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div
        ref={shellRef}
        className="terminal-shell"
        role="application"
        aria-label="Interactive terminal"
      />
      <p className="muted small terminal-hint">
        Runs an interactive shell in the thread workspace. Closing the panel ends the shell.
      </p>
    </Panel>
  );
}