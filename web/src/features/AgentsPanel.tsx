import { confirmAction } from "../components/confirm";
import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Badge, ErrorNote, formatDuration, relativeTime, useActiveSession, useRpcData } from "./common";

interface AgentSpec {
  name: string;
  description: string;
  role: string;
  model?: string | null;
  builtin: boolean;
}

export function AgentsPanel({ context }: { context: Record<string, unknown> }) {
  const { dispatch, closePanel, openPanel, toast, notifyError, rpc } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const { session, transcript } = useRuntimeSelector(
    (s) => ({
      session: s.sessions.find((item) => item.id === sessionId) ?? active.session,
      transcript: sessionId ? s.transcripts[sessionId] : undefined,
    }),
    shallowEqual,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [messageText, setMessageText] = useState<Record<string, string>>({});
  const [messageError, setMessageError] = useState<string | null>(null);
  const { data, error, loading } = useRpcData<{ agents: AgentSpec[] }>(
    () => rpc("agent.list", { session_id: sessionId ?? "" }),
    [sessionId],
  );
  if (!sessionId || !session) {
    return (
      <Panel title="Agents" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }
  const subagents = Object.values(transcript?.subagents ?? {}).sort(
    (a, b) => b.startedAt - a.startedAt,
  );
  const choose = async (agent: string | null) => {
    setBusy(agent ?? "default");
    try {
      const result = await rpc<{ session: Session }>("session.agent", { session_id: sessionId, agent });
      dispatch({ type: "session/upsert", session: result.session });
      toast("success", agent ? `Agent: ${agent}` : "Using the default agent");
      closePanel();
    } catch (err) {
      notifyError(err, "set agent");
    } finally {
      setBusy(null);
    }
  };
  const messageAgent = async (agentId: string) => {
    const text = (messageText[agentId] ?? "").trim();
    if (!text) return;
    setBusy(`message:${agentId}`);
    setMessageError(null);
    try {
      const result = await rpc<{ queued: boolean }>("agent.message", {
        agent_id: agentId,
        message: text,
        from: sessionId,
      });
      toast(result.queued ? "success" : "info", result.queued ? "Message queued for sub-agent" : "Message not queued");
      setMessageText((previous) => ({ ...previous, [agentId]: "" }));
    } catch (err) {
      setMessageError(err instanceof Error ? err.message : String(err));
      notifyError(err, "message sub-agent");
    } finally {
      setBusy(null);
    }
  };
  const stopAgent = async (agentId: string) => {
    if (!(await confirmAction({ message: "Stop this sub-agent?" }))) return;
    setBusy(`stop:${agentId}`);
    setMessageError(null);
    try {
      const result = await rpc<{ stopped: boolean }>("agent.stop", { agent_id: agentId, reason: "stopped from web" });
      toast(result.stopped ? "success" : "info", result.stopped ? "Sub-agent stopped" : "Sub-agent already finished");
    } catch (err) {
      setMessageError(err instanceof Error ? err.message : String(err));
      notifyError(err, "stop sub-agent");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel
      title="Agents"
      subtitle={`Agent for ${session.name}${session.agent ? ` · ${session.agent}` : " · default"}`}
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost" disabled={busy !== null} onClick={() => void choose(null)}>
          Use default agent
        </button>
      }
    >
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow /> : null}
      <div className="choice-list">
        {(data?.agents ?? []).map((agent) => (
          <button
            key={agent.name}
            type="button"
            className={`choice ${session.agent === agent.name ? "selected" : ""}`}
            disabled={busy !== null}
            onClick={() => void choose(agent.name)}
          >
            <div className="row gap-sm wrap">
              <strong>{agent.name}</strong>
              <span className="badge badge-neutral">{agent.role}</span>
              {agent.builtin ? <span className="badge badge-neutral">builtin</span> : null}
              {agent.model ? <span className="badge badge-accent">{agent.model}</span> : null}
            </div>
            <span className="muted small">{agent.description || "No description"}</span>
          </button>
        ))}
        {data && data.agents.length === 0 ? <EmptyState title="No agents configured" /> : null}
      </div>

      <h3>Live sub-agents</h3>
      <ErrorNote message={messageError} />
      {subagents.length === 0 ? (
        <p className="muted small">No sub-agents have been spawned in this thread yet.</p>
      ) : (
        <div className="list">
          {subagents.map((subagent) => (
            <div key={subagent.id} className="list-row column">
              <div className="row wrap gap-sm align-center">
                <Badge tone={subagent.status === "running" ? "accent" : subagent.ok ? "ok" : "error"}>
                  {subagent.status}
                </Badge>
                <strong>{subagent.name}</strong>
                <span className="mono small muted">{subagent.id.slice(0, 12)}</span>
                <span className="muted small">
                  {subagent.status === "running"
                    ? `running for ${formatDuration(Math.max(0, Date.now() - subagent.startedAt))}`
                    : subagent.completedAt
                      ? `finished ${relativeTime(subagent.completedAt)}`
                      : ""}
                </span>
              </div>
              {subagent.result ? (
                <pre className="tool-pre" style={{ maxHeight: 160 }}>{subagent.result}</pre>
              ) : null}
              {subagent.error ? <p className="form-error small">{subagent.error}</p> : null}
              <div className="row wrap gap-sm align-end">
                {subagent.status === "running" ? (
                  <>
                    <label className="field grow-input">
                      <span>Message</span>
                      <input
                        type="text"
                        value={messageText[subagent.id] ?? ""}
                        placeholder="Send guidance to this sub-agent…"
                        onChange={(event) =>
                          setMessageText((previous) => ({ ...previous, [subagent.id]: event.target.value }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void messageAgent(subagent.id);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={busy !== null || !(messageText[subagent.id] ?? "").trim()}
                      onClick={() => void messageAgent(subagent.id)}
                    >
                      {busy === `message:${subagent.id}` ? "Sending…" : "Message"}
                    </button>
                    <button
                      type="button"
                      className="danger small-button"
                      disabled={busy !== null}
                      onClick={() => void stopAgent(subagent.id)}
                    >
                      {busy === `stop:${subagent.id}` ? "Stopping…" : "Stop"}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="ghost small-button"
                  onClick={() => openPanel("side", { sessionId: subagent.id })}
                >
                  Peek transcript
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}