import { confirmAction } from "../components/confirm";
import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Badge, ErrorNote, useActiveSession, useRpcData } from "./common";

interface ContextEntry {
  id: string;
  sector: string;
  kind: string;
  tokens: number;
  chars: number;
  preview: string;
  detail: string;
  pinned?: boolean;
  dropped?: boolean;
  compacted?: boolean;
  auto?: boolean;
  editable?: boolean;
}

interface ContextSector {
  sector: string;
  tokens: number;
  budget_tokens: number;
  entries: number;
  pinned?: number;
  dropped?: number;
}

interface ContextLedger {
  entries: ContextEntry[];
  sectors: ContextSector[];
  total_tokens: number;
  untrimmed_tokens?: number;
  budget_tokens: number;
  trimmed?: number;
  cache?: {
    prompt_tokens?: number;
    cache_read_tokens?: number;
    cache_creation_tokens?: number;
    steps?: number;
  };
}

export function ContextPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel, toast, notifyError, reloadTranscript, ensureTranscript } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data, error, loading, reload } = useRpcData<ContextLedger>(
    () => rpc("context.info", { session_id: sessionId }),
    [sessionId],
  );

  if (!sessionId) {
    return (
      <Panel title="Context" onClose={closePanel}>
        <EmptyState title="No active thread" body="Focus a thread to inspect its token ledger." />
      </Panel>
    );
  }

  const run = async (kind: "compact" | "clear") => {
    if (
      kind === "clear" &&
      !(await confirmAction({ message: "Clear the entire context and stored history for this thread?" }))
    ) {
      return;
    }
    setBusy(kind);
    try {
      if (kind === "compact") {
        const result = await rpc<{ accepted: boolean; merged?: boolean }>("context.compact", {
          session_id: sessionId,
          generate: true,
        });
        toast("success", result.merged ? "Compaction merged into the running one" : "Compaction started");
      } else {
        await rpc("context.clear", { session_id: sessionId });
        toast("success", "Context cleared");
        if (active.sessionId === sessionId) {
          await reloadTranscript(sessionId);
        } else {
          void ensureTranscript(sessionId);
        }
      }
      reload();
    } catch (err) {
      notifyError(err, kind === "compact" ? "compact context" : "clear context");
    } finally {
      setBusy(null);
    }
  };

  const percent = data && data.budget_tokens > 0 ? Math.min(100, Math.round((data.total_tokens / data.budget_tokens) * 100)) : 0;

  return (
    <Panel
      title="Context"
      subtitle="Token ledger and compaction"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <button type="button" className="ghost" onClick={reload} disabled={loading}>
            Refresh
          </button>
          <button type="button" className="primary" onClick={() => void run("compact")} disabled={busy !== null}>
            {busy === "compact" ? "Compacting…" : "Compact now"}
          </button>
          <button type="button" className="danger" onClick={() => void run("clear")} disabled={busy !== null}>
            {busy === "clear" ? "Clearing…" : "Clear context"}
          </button>
        </div>
      }
    >
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow /> : null}
      {data ? (
        <>
          <div className="stat-grid">
            <div className="stat">
              <span className="muted small">Active tokens</span>
              <strong>{data.total_tokens.toLocaleString()}</strong>
              <span className="muted small">of {data.budget_tokens.toLocaleString()} budget</span>
            </div>
            <div className="stat">
              <span className="muted small">Untrimmed</span>
              <strong>{(data.untrimmed_tokens ?? data.total_tokens).toLocaleString()}</strong>
              <span className="muted small">{data.trimmed ?? 0} auto-trimmed</span>
            </div>
            <div className="stat">
              <span className="muted small">Cache hit rate</span>
              <strong>
                {data.cache?.prompt_tokens
                  ? `${Math.round(((data.cache.cache_read_tokens ?? 0) / data.cache.prompt_tokens) * 100)}%`
                  : "—"}
              </strong>
              <span className="muted small">
                {data.cache?.cache_read_tokens?.toLocaleString() ?? 0} read · {data.cache?.cache_creation_tokens?.toLocaleString() ?? 0} written
              </span>
            </div>
          </div>
          <div className="meter" aria-label={`${percent}% of context budget used`}>
            <span style={{ width: `${percent}%` }} />
          </div>
          <h3>Sectors</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Sector</th>
                  <th>Tokens</th>
                  <th>Budget</th>
                  <th>Entries</th>
                  <th>Pinned</th>
                  <th>Dropped</th>
                </tr>
              </thead>
              <tbody>
                {data.sectors.map((sector) => (
                  <tr key={sector.sector}>
                    <td>{sector.sector}</td>
                    <td>{sector.tokens.toLocaleString()}</td>
                    <td>{sector.budget_tokens.toLocaleString()}</td>
                    <td>{sector.entries}</td>
                    <td>{sector.pinned ?? 0}</td>
                    <td>{sector.dropped ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Entries ({data.entries.length})</h3>
          {data.entries.length === 0 ? (
            <EmptyState title="Nothing in context yet" body="Send a prompt to populate the ledger." />
          ) : (
            <div className="list">
              {data.entries.map((entry) => {
                const open = expanded === entry.id;
                return (
                  <div key={entry.id} className="list-row column">
                    <button
                      type="button"
                      className="link-button row gap-sm wrap"
                      onClick={() => setExpanded(open ? null : entry.id)}
                      aria-expanded={open}
                    >
                      <span className="mono small">{entry.id}</span>
                      <Badge tone={entry.dropped ? "error" : entry.compacted ? "warn" : entry.pinned ? "accent" : "neutral"}>
                        {entry.kind}
                      </Badge>
                      <span className="muted small">
                        {entry.tokens.toLocaleString()} tok · {entry.chars.toLocaleString()} chars
                      </span>
                      {entry.pinned ? <Badge tone="accent">pinned</Badge> : null}
                      {entry.dropped ? <Badge tone="error">dropped</Badge> : null}
                      {entry.compacted ? <Badge tone="warn">compacted</Badge> : null}
                      {entry.auto ? <Badge tone="neutral">auto</Badge> : null}
                    </button>
                    <div className="entry-preview">{open ? entry.detail : entry.preview}</div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </Panel>
  );
}
