import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Badge, ErrorNote, formatTime, useActiveSession, useRpcData } from "./common";

interface ModelInfo {
  id: string;
  api_model?: string | null;
  name: string;
  provider: string;
  default: boolean;
  variants: string[];
  input_cost?: number | null;
  output_cost?: number | null;
  context_tokens?: number | null;
}

interface ModelListResult {
  models: ModelInfo[];
  stale?: boolean;
  warnings?: string[];
  default_model?: string;
  providers?: Array<{
    key: string;
    name: string;
    kind: string;
    authenticated: boolean;
    source: string;
  }>;
}

export function ModelsPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, call, closePanel, dispatch, toast, notifyError } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? active.session;
  const target = context.target === "plan" ? "plan" : "model";
  const pinnedModel = target === "plan" ? session?.plan_model : session?.model;
  const [refresh, setRefresh] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error, loading, reload } = useRpcData<ModelListResult>(
    () => rpc("model.list", { refresh }),
    [refresh],
  );

  const pin = async (model: string | null) => {
    if (!sessionId) return;
    setBusy(model ?? "default");
    try {
      const method = target === "plan" ? "session.plan_model" : "session.model";
      const result = await rpc<{ session: Session }>(method, {
        session_id: sessionId,
        model,
      });
      dispatch({ type: "session/upsert", session: result.session });
      toast(
        "success",
        model
          ? `Pinned ${model}${target === "plan" ? " for Plan mode" : ""}`
          : `Using the daemon default${target === "plan" ? " Plan model" : " model"}`,
      );
    } catch (err) {
      notifyError(err, target === "plan" ? "pin plan model" : "pin model");
    } finally {
      setBusy(null);
    }
  };

  const setDefault = async (model: string) => {
    setBusy(`default:${model}`);
    try {
      const result = await rpc<{ model: string }>("model.use", { model });
      toast("success", `Default model: ${result.model || "configured default"}`);
      reload();
    } catch (err) {
      notifyError(err, "set default model");
    } finally {
      setBusy(null);
    }
  };

  const models = (data?.models ?? []).filter((model) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return (
      model.id.toLowerCase().includes(needle) ||
      model.name.toLowerCase().includes(needle) ||
      model.provider.toLowerCase().includes(needle)
    );
  });

  return (
    <Panel
      title={target === "plan" ? "Plan models" : "Models"}
      subtitle={
        session
          ? `${target === "plan" ? "Plan-mode model pin" : "Thread model pin"} for ${session.name}`
          : "Daemon model catalog"
      }
      size="wide"
      onClose={closePanel}
      footer={
        session ? (
          <div className="row wrap gap-sm">
            <span className="muted small">
              {target === "plan" ? "Plan model" : "Thread model"}:{" "}
              <strong>{pinnedModel ?? `default (${target === "plan" && session.model ? "thread: " + session.model : "daemon"})`}</strong>
            </span>
            <button type="button" className="ghost" disabled={!pinnedModel || busy !== null} onClick={() => void pin(null)}>
              Use daemon default
            </button>
          </div>
        ) : (
          <span className="muted small">Open a thread to pin a model per conversation.</span>
        )
      }
    >
      <div className="toolbar">
        <input
          className="search-input"
          placeholder="Filter models…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="ghost"
          onClick={() => {
            setRefresh(true);
            reload();
          }}
        >
          Refresh catalog
        </button>
      </div>
      {data?.default_model ? (
        <p className="muted small">
          Daemon default: <span className="mono">{data.default_model}</span>
          {data.stale ? " · showing cached catalog" : ""}
        </p>
      ) : null}
      {(data?.warnings ?? []).map((warning, index) => (
        <p key={index} className="notice notice-warn">
          {warning}
        </p>
      ))}
      {data?.providers && data.providers.length > 0 ? (
        <details className="disclosure">
          <summary>Providers ({data.providers.length})</summary>
          <div className="chip-list">
            {data.providers.map((provider) => (
              <span key={provider.key} className="chip" title={provider.source}>
                {provider.name} · {provider.authenticated ? "authenticated" : "missing key"} ({provider.source})
              </span>
            ))}
          </div>
        </details>
      ) : null}
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow label="Loading models…" /> : null}
      {data && models.length === 0 ? (
        <EmptyState title="No matching models" body="Try a different filter or refresh the catalog." />
      ) : null}
      <div className="list">
        {models.map((model) => {
          const activePin = pinnedModel === model.id;
          return (
            <div key={model.id} className={`list-row ${activePin ? "selected" : ""}`}>
              <div className="list-main">
                <div className="row gap-sm wrap">
                  <strong>{model.name || model.id}</strong>
                  {model.default ? <Badge tone="accent">default</Badge> : null}
                  {activePin ? <Badge tone="ok">pinned</Badge> : null}
                </div>
                <div className="mono small muted">
                  {model.id}
                  {model.api_model && model.api_model !== model.id ? ` · api: ${model.api_model}` : ""}
                </div>
                <div className="row wrap gap-sm small muted">
                  <span>{model.provider}</span>
                  {model.context_tokens ? <span>{model.context_tokens.toLocaleString()} ctx</span> : null}
                  {model.input_cost != null ? <span>${model.input_cost}/M in</span> : null}
                  {model.output_cost != null ? <span>${model.output_cost}/M out</span> : null}
                  {model.variants.length > 0 ? <span>variants: {model.variants.join(", ")}</span> : null}
                </div>
              </div>
              <div className="row gap-sm wrap">
                {sessionId ? (
                  <button
                    type="button"
                    className="primary small-button"
                    disabled={busy !== null}
                    onClick={() => void pin(model.id)}
                  >
                    {busy === model.id ? "Pinning…" : target === "plan" ? "Pin to Plan mode" : "Pin to thread"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={busy !== null}
                  onClick={() => void setDefault(model.id)}
                >
                  {busy === `default:${model.id}` ? "Setting…" : "Use as default"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {data ? <p className="muted small">Loaded {formatTime(Date.now())}</p> : null}
    </Panel>
  );
}
