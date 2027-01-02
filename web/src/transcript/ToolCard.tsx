import { useEffect, useState } from "react";
import type { ToolStatus } from "../state/store";
import { useRuntimeSelector } from "../state/runtime";
import {
  findToolCardContribution,
  readResultField,
  type PluginUiContribution,
} from "../plugins/contributions";
import { TranscriptIcon } from "./icons";
import { compactJson, prettyJson, summarizeArguments } from "./utils";

const NO_CONTRIBUTIONS: PluginUiContribution[] = [];

export interface ToolCallData {
  call_id?: string;
  tool?: string;
  arguments?: unknown;
}

export interface ToolResultData {
  call_id?: string;
  tool?: string;
  ok?: boolean;
  denied?: boolean;
  output?: string;
  truncated?: boolean;
  duration_ms?: number;
  spill?: string;
}

function humanTool(tool: string): string {
  if (!tool) return "tool";
  return tool
    .replace(/^plugin__/, "plugin/")
    .replace(/__/g, "/")
    .replace(/_/g, " ");
}

function durationLabel(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function ToolCard({
  call,
  result,
  status,
  expandSignal,
}: {
  call?: ToolCallData;
  result?: ToolResultData;
  status?: ToolStatus;
  expandSignal?: number;
}) {
  const callId = call?.call_id ?? result?.call_id ?? "";
  const tool = call?.tool ?? result?.tool ?? "tool";
  const contributions = useRuntimeSelector(
    (state) => state.pluginContributions ?? NO_CONTRIBUTIONS,
  );
  const card = result ? findToolCardContribution(contributions, tool) : null;
  const args = call?.arguments;
  const summary = summarizeArguments(tool, args);
  const hasResult = result !== undefined;
  const running = !hasResult && Boolean(status?.running);
  const ok = result?.ok;
  const denied = Boolean(result?.denied);
  const duration = result?.duration_ms ?? status?.durationMs;
  const [expanded, setExpanded] = useState<boolean>(
    hasResult && (ok === false || denied),
  );
  useEffect(() => {
    if (expandSignal !== undefined) setExpanded(true);
  }, [expandSignal]);
  const output = typeof result?.output === "string" ? result.output : "";
  const argsText = prettyJson(args);
  // TUI status_dot: ok ● (dot), failed/denied ✗ (x), running ◐ (half),
  // idle □ (hollow circle). One glyph per state, so shape and colour agree.
  const iconTone = running ? "running" : denied ? "denied" : ok === false ? "failed" : hasResult ? "ok" : "pending";

  return (
    <div
      className={`tool-card ${running ? "running" : ""} ${ok === false ? "failed" : ""} ${denied ? "denied" : ""}`}
      data-call-id={callId}
    >
      <button
        type="button"
        className="tool-head"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <span className={`tool-icon tone-${iconTone}`} aria-hidden="true">
          {running ? (
            <TranscriptIcon name="half" />
          ) : denied ? (
            <TranscriptIcon name="x" />
          ) : ok === false ? (
            <TranscriptIcon name="x" />
          ) : hasResult ? (
            <TranscriptIcon name="dot" />
          ) : (
            <TranscriptIcon name="circle" />
          )}
        </span>
        <span className="tool-name">{humanTool(tool)}</span>
        {summary ? <code className="tool-summary">{summary}</code> : null}
        <span className="tool-meta">
          {running ? <span className="badge badge-accent">running</span> : null}
          {denied ? <span className="badge badge-warn">denied</span> : null}
          {ok === false && !denied ? <span className="badge badge-error">failed</span> : null}
          {typeof duration === "number" ? (
            <span className="muted tiny">{durationLabel(duration)}</span>
          ) : null}
          <span className={`disclosure-arrow ${expanded ? "open" : ""}`} aria-hidden="true">
            <TranscriptIcon name="chevron-right" />
          </span>
        </span>
      </button>
      {expanded ? (
        <div className="tool-body">
          {card ? (
            <div className="tool-section plugin-tool-card" data-contribution-id={card.id}>
              <div className="tool-section-label">{card.title}</div>
              <dl className="plugin-fields">
                {card.fields.map((field) => {
                  const value = readResultField(result, field.path);
                  return value === null ? null : (
                    <div key={field.path} className="plugin-field">
                      <dt>{field.label}</dt>
                      <dd>{value}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ) : null}
          {argsText && argsText !== "{}" && argsText !== "null" ? (
            <div className="tool-section">
              <div className="tool-section-label">Arguments</div>
              <pre className="tool-pre">{argsText}</pre>
            </div>
          ) : args !== undefined ? (
            <div className="tool-section">
              <div className="tool-section-label">Arguments</div>
              <pre className="tool-pre">{compactJson(args, 2000)}</pre>
            </div>
          ) : null}
          {output ? (
            <div className="tool-section">
              <div className="tool-section-label row between gap-sm">
                <span>Output</span>
                <span className="row gap-sm">
                  {result?.truncated ? <span className="badge badge-warn">truncated</span> : null}
                  <button
                    type="button"
                    className="ghost tiny"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(output)
                        .catch(() => undefined)
                    }
                  >
                    Copy
                  </button>
                </span>
              </div>
              <pre className={`tool-pre output ${ok === false ? "failed" : ""}`}>{output}</pre>
              {result?.spill ? (
                <div className="muted tiny mono wrap-any">Full output: {result.spill}</div>
              ) : null}
            </div>
          ) : hasResult && !running ? (
            <div className="muted small">No output.</div>
          ) : !hasResult ? (
            <div className="muted small">{running ? "Running…" : "Waiting for result…"}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ToolResultCard({ result }: { result: ToolResultData }) {
  return <ToolCard result={result} />;
}
