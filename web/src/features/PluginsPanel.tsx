import { confirmAction } from "../components/confirm";
import { useEffect, useMemo, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { Markdown } from "../transcript/Markdown";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatTime, relativeTime, useActiveSession, useRpcData } from "./common";
import { normalizePluginContributions, type PluginInfo } from "../plugins/contributions";

interface PluginRow {
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  command?: string;
  state: string;
  tools: number;
  commands: number;
  hooks: number;
  ui: number;
  rpc: number;
  events?: string[];
  capabilities?: string[];
  failures?: number;
  error?: string | null;
}

interface PluginCommandRow {
  plugin: string;
  name: string;
  args?: string;
  description: string;
  prompt: string;
  action: boolean;
}

interface PluginLogRow {
  seq: number;
  plugin: string;
  timestamp_ms: number;
  level: string;
  message: string;
}

interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

interface PluginDoctorRow {
  name: string;
  state: string;
  enabled: boolean;
  version: string;
  backend: string;
  failures: number;
  error?: string | null;
  tools: number;
  commands: number;
  hooks: number;
  ui: number;
  rpc: number;
  events: string[];
  capabilities: string[];
  log_lines: number;
  last_log?: string | null;
  checks: DoctorCheck[];
}

interface UiSurface {
  plugin: string;
  surface: string;
  id: string;
  title: string;
}

interface UiAction {
  id: string;
  label: string;
  kind?: string;
  key?: string;
}

interface UiOption {
  value: string;
  label: string;
}

interface UiField {
  key: string;
  label: string;
  kind: string;
  value: unknown;
  options?: UiOption[];
  placeholder?: string;
  help?: string;
  required?: boolean;
}

type UiNode = Record<string, any> & { kind: string };

interface UiRenderResult {
  title: string;
  node?: UiNode | null;
  body?: string;
}

interface UiActionResult {
  ok?: boolean;
  node?: UiNode | null;
  body?: string | null;
  prompt?: string | null;
  close?: boolean;
  message?: string | null;
  picked?: Record<string, unknown> | null;
}

function stateTone(state: string): "ok" | "accent" | "warn" | "error" | "neutral" {
  if (state === "ready") return "ok";
  if (state === "starting") return "accent";
  if (state === "degraded" || state === "stopped") return "warn";
  if (state === "failed") return "error";
  return "neutral";
}

function PluginNode({
  node,
  plugin,
  surfaceId,
  onAction,
}: {
  node: UiNode;
  plugin: string;
  surfaceId: string;
  onAction: (action: string, values: unknown) => Promise<UiActionResult | null>;
}) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { sendPrompt } = useRuntimeActions();
  const active = useActiveSession();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [localNode, setLocalNode] = useState<UiNode | null>(node);
  const [localBody, setLocalBody] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLocalNode(node);
    setLocalBody(null);
    setValues({});
  }, [node]);

  const applyResult = async (result: UiActionResult | null) => {
    if (!result) return;
    if (result.ok === false) {
      setError(result.message || "Plugin rejected the action");
      return;
    }
    if (result.node) setLocalNode(result.node);
    if (result.body !== undefined) setLocalBody(result.body ?? "");
    if (result.prompt) {
      const sessionId = active.sessionId ?? state.sessions[0]?.id;
      if (sessionId) {
        await sendPrompt(sessionId, result.prompt);
      }
    }
    if (result.close) setLocalBody("Panel closed by plugin.");
  };

  const runAction = async (action: string, payload: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const result = await onAction(action, payload);
      await applyResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const fieldValue = (field: UiField) =>
    values[field.key] !== undefined ? values[field.key] : field.value;

  const renderField = (field: UiField) => {
    const value = fieldValue(field);
    const set = (next: unknown) => setValues((previous) => ({ ...previous, [field.key]: next }));
    if (field.kind === "bool") {
      return (
        <label key={field.key} className="checkbox-row">
          <input type="checkbox" checked={Boolean(value)} onChange={(event) => set(event.target.checked)} />
          <span>{field.label || field.key}</span>
        </label>
      );
    }
    if (field.kind === "select") {
      return (
        <label key={field.key} className="field">
          <span>{field.label || field.key}</span>
          <select value={String(value ?? "")} onChange={(event) => set(event.target.value)}>
            {(field.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label || option.value}</option>
            ))}
          </select>
          {field.help ? <span className="muted tiny">{field.help}</span> : null}
        </label>
      );
    }
    if (field.kind === "multiline") {
      return (
        <label key={field.key} className="field">
          <span>{field.label || field.key}</span>
          <textarea
            rows={4}
            value={String(value ?? "")}
            placeholder={field.placeholder}
            onChange={(event) => set(event.target.value)}
          />
          {field.help ? <span className="muted tiny">{field.help}</span> : null}
        </label>
      );
    }
    return (
      <label key={field.key} className="field">
        <span>{field.label || field.key}</span>
        <input
          type={field.kind === "number" ? "number" : "text"}
          value={String(value ?? "")}
          placeholder={field.placeholder}
          required={field.required}
          onChange={(event) =>
            set(field.kind === "number" ? Number(event.target.value) : event.target.value)
          }
        />
        {field.help ? <span className="muted tiny">{field.help}</span> : null}
      </label>
    );
  };

  const renderNode = (current: UiNode, key?: string | number): React.ReactNode => {
    switch (current.kind) {
      case "text":
        return <p key={key} className="plugin-text small">{String(current.text ?? "")}</p>;
      case "markdown":
        return <Markdown key={key} text={String(current.text ?? "")} />;
      case "heading": {
        const level = Math.min(6, Math.max(1, Number(current.level ?? 2)));
        const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
        return <Tag key={key}>{String(current.text ?? "")}</Tag>;
      }
      case "divider":
        return <hr key={key} />;
      case "list":
        return (
          <ul key={key}>
            {(current.items ?? []).map((item: unknown, index: number) => (
              <li key={index}>{String(item)}</li>
            ))}
          </ul>
        );
      case "table":
        return (
          <div key={key} className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {(current.columns ?? []).map((column: string, index: number) => (
                    <th key={index}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(current.rows ?? []).map((row: unknown[], rowIndex: number) => (
                  <tr key={rowIndex}>
                    {(row ?? []).map((cell, cellIndex) => (
                      <td key={cellIndex}>{String(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "form": {
        const submit: UiAction | undefined = current.submit ?? undefined;
        return (
          <form
            key={key}
            className="panel-section plugin-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!submit || busy) return;
              const payload: Record<string, unknown> = {};
              for (const field of (current.fields ?? []) as UiField[]) {
                payload[field.key] = fieldValue(field);
              }
              void runAction(submit.id || String(current.id ?? "submit"), payload);
            }}
          >
            {current.title ? <h3>{String(current.title)}</h3> : null}
            {(current.fields ?? []).map((field: UiField) => renderField(field))}
            {submit ? (
              <button
                type="submit"
                className={submit.kind === "danger" ? "danger" : submit.kind === "primary" || !submit.kind ? "primary" : "ghost"}
                disabled={busy}
              >
                {submit.label || submit.id}
              </button>
            ) : null}
          </form>
        );
      }
      case "actions":
        return (
          <div key={key} className="row wrap gap-sm">
            {((current.actions ?? []) as UiAction[]).map((action) => (
              <button
                key={action.id}
                type="button"
                className={action.kind === "danger" ? "danger" : action.kind === "primary" ? "primary" : "ghost"}
                disabled={busy}
                onClick={() => void runAction(action.id, values)}
              >
                {action.label || action.id}
                {action.key ? <span className="muted tiny"> · {action.key}</span> : null}
              </button>
            ))}
          </div>
        );
      case "picker":
        return (
          <div key={key} className="plugin-picker">
            {current.title ? <h3>{String(current.title)}</h3> : null}
            <div className="choice-list compact">
              {(current.items ?? []).map((item: { id: string; title: string; subtitle?: string }) => (
                <button
                  key={item.id}
                  type="button"
                  className="choice"
                  disabled={busy}
                  onClick={() => void runAction(item.id, { value: item.id, id: item.id, title: item.title })}
                >
                  <strong>{item.title || item.id}</strong>
                  {item.subtitle ? <span className="muted small">{item.subtitle}</span> : null}
                </button>
              ))}
              {(!current.items || current.items.length === 0) ? (
                <p className="muted small">No items.</p>
              ) : null}
            </div>
          </div>
        );
      case "group":
        return (
          <section key={key} className="panel-section">
            {current.title ? <h3>{String(current.title)}</h3> : null}
            {(current.children ?? []).map((child: UiNode, index: number) => renderNode(child, index))}
          </section>
        );
      default:
        return (
          <details key={key} className="audit-details">
            <summary>Unknown plugin node: {current.kind}</summary>
            <pre className="tool-pre">{JSON.stringify(current, null, 2)}</pre>
          </details>
        );
    }
  };

  return (
    <div className="plugin-ui">
      {error ? <ErrorNote message={error} /> : null}
      {localNode ? renderNode(localNode) : null}
      {localBody ? <pre className="tool-pre">{localBody}</pre> : null}
      <div className="row gap-sm wrap">
        <button
          type="button"
          className="ghost tiny"
          disabled={busy || !surfaceId}
          onClick={() => void runAction("__refresh", {})}
        >
          Refresh surface
        </button>
      </div>
    </div>
  );
}

type PluginTab = "installed" | "commands" | "logs" | "doctor" | "ui" | "settings";
const PLUGIN_TABS: PluginTab[] = ["installed", "commands", "logs", "doctor", "ui", "settings"];

function pluginTabFromContext(context: Record<string, unknown>): PluginTab {
  const raw = typeof context.tab === "string" ? context.tab : "";
  return (PLUGIN_TABS as string[]).includes(raw) ? (raw as PluginTab) : "installed";
}

export function PluginsPanel({ context = {} }: { context?: Record<string, unknown> }) {
  const { rpc, closePanel, toast, notifyError, refreshPluginHealth } = useRuntimeActions();
  const active = useActiveSession();
  const contextTab = pluginTabFromContext(context);
  const contextName = typeof context.name === "string" ? context.name : "";
  const contextSurface = typeof context.id === "string" ? context.id : "";
  const contextSurfaceKind = typeof context.surface === "string" ? context.surface : "";
  const contextPlugin = typeof context.plugin === "string" ? context.plugin : "";
  const [tab, setTab] = useState<PluginTab>(contextTab);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(contextTab);
  }, [contextTab]);

  const plugins = useRpcData<{ plugins: PluginRow[] }>(() => rpc("plugin.list", {}), []);
  const commands = useRpcData<{ commands: PluginCommandRow[] }>(
    () => rpc("plugin.commands", {}),
    [],
  );
  const [logPlugin, setLogPlugin] = useState<string>(contextName);
  useEffect(() => {
    if (contextName) setLogPlugin(contextName);
  }, [contextName]);
  const logs = useRpcData<{ entries: PluginLogRow[]; next: number }>(
    () => rpc("plugin.logs", { name: logPlugin || undefined, limit: 200 }),
    [logPlugin],
  );
  const doctor = useRpcData<{ plugins: PluginDoctorRow[] }>(() => rpc("plugin.doctor", {}), []);
  const surfaces = useRpcData<{ surfaces: UiSurface[] }>(() => rpc("plugin.ui.list", {}), []);
  const [selectedSurface, setSelectedSurface] = useState<string>("");
  useEffect(() => {
    if (!contextSurface) return;
    const match = (surfaces.data?.surfaces ?? []).find(
      (item) =>
        item.id === contextSurface &&
        (!contextPlugin || item.plugin === contextPlugin) &&
        (!contextSurfaceKind || item.surface === contextSurfaceKind),
    );
    if (match) setSelectedSurface(`${match.plugin}:${match.surface}:${match.id}`);
  }, [contextPlugin, contextSurface, contextSurfaceKind, surfaces.data]);
  const rendered = useRpcData<UiRenderResult | null>(async () => {
    if (!selectedSurface) return null;
    const surface = surfaces.data?.surfaces.find(
      (item) => `${item.plugin}:${item.surface}:${item.id}` === selectedSurface,
    );
    if (!surface) return null;
    return rpc<UiRenderResult>("plugin.ui.render", {
      plugin: surface.plugin,
      surface: surface.surface,
      id: surface.id,
    });
  }, [selectedSurface, surfaces.data]);

  const [settingsName, setSettingsName] = useState<string>(contextName);
  useEffect(() => {
    if (contextName) setSettingsName(contextName);
  }, [contextName]);
  const settings = useRpcData<{ plugin: string; schema?: unknown; values: Record<string, unknown> } | null>(
    async () => {
      if (!settingsName) return null;
      return rpc("plugin.settings", { name: settingsName });
    },
    [settingsName],
  );
  const [settingsText, setSettingsText] = useState("{}");
  useEffect(() => {
    if (settings.data) setSettingsText(JSON.stringify(settings.data.values ?? {}, null, 2));
  }, [settings.data]);

  const [commandArgs, setCommandArgs] = useState<Record<string, string>>({});
  const [runOutput, setRunOutput] = useState<string | null>(null);

  const pluginNames = useMemo(
    () => (plugins.data?.plugins ?? []).map((item) => item.name),
    [plugins.data],
  );
  useEffect(() => {
    if (!settingsName && pluginNames.length > 0) setSettingsName(pluginNames[0]);
  }, [pluginNames, settingsName]);

  const lifecycle = async (method: string, name: string, label: string) => {
    setBusy(`${method}:${name}`);
    setError(null);
    try {
      await rpc(method, { name });
      toast("success", `${name}: ${label}`);
      plugins.reload();
      doctor.reload();
      surfaces.reload();
      await refreshPluginHealth();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, label);
    } finally {
      setBusy(null);
    }
  };

  const uninstall = async (name: string) => {
    if (!(await confirmAction({ message: `Uninstall plugin “${name}”? This removes its installed files.` }))) return;
    await lifecycle("plugin.uninstall", name, "uninstalled");
  };

  const runCommand = async (command: PluginCommandRow) => {
    if (!active.sessionId) {
      toast("warning", "Focus a thread before running a plugin command.");
      return;
    }
    setBusy(`cmd:${command.name}`);
    setRunOutput(null);
    try {
      if (command.action) {
        const result = await rpc<{ ok: boolean; prompt?: string | null; output?: string | null }>(
          "plugin.command.run",
          {
            name: command.name,
            arguments: commandArgs[command.name] ?? "",
            session_id: active.sessionId,
          },
        );
        if (result.prompt) {
          await sendPromptFromRuntime(active.sessionId, result.prompt);
          toast("success", "Plugin prompt sent");
        } else if (result.output) {
          setRunOutput(result.output);
        } else {
          toast(result.ok ? "success" : "warning", result.ok ? "Command completed" : "Command failed");
        }
      } else {
        const args = (commandArgs[command.name] ?? "").trim();
        const prompt = args ? `${command.prompt}\n\n${args}` : command.prompt;
        await sendPromptFromRuntime(active.sessionId, prompt);
        toast("success", `Sent ${command.name}`);
      }
    } catch (err) {
      notifyError(err, "run plugin command");
    } finally {
      setBusy(null);
    }
  };

  const { sendPrompt } = useRuntimeActions();
  async function sendPromptFromRuntime(sessionId: string, text: string) {
    await sendPrompt(sessionId, text);
  }

  const clearLogs = async () => {
    setBusy("logs:clear");
    try {
      await rpc("plugin.logs.clear", { name: logPlugin || undefined });
      toast("success", "Logs cleared");
      logs.reload();
    } catch (err) {
      notifyError(err, "clear plugin logs");
    } finally {
      setBusy(null);
    }
  };

  const saveSettings = async () => {
    if (!settingsName) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(settingsText);
    } catch (err) {
      setError(`Settings must be valid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setBusy("settings:save");
    setError(null);
    try {
      await rpc("plugin.settings.set", { name: settingsName, values: parsed });
      toast("success", "Plugin settings saved");
      settings.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "save plugin settings");
    } finally {
      setBusy(null);
    }
  };

  const uiAction = async (surface: UiSurface, action: string, values: unknown): Promise<UiActionResult | null> => {
    if (action === "__refresh") {
      const next = await rpc<UiRenderResult>("plugin.ui.render", {
        plugin: surface.plugin,
        surface: surface.surface,
        id: surface.id,
      });
      return { ok: true, node: next.node ?? null, body: next.body ?? "" };
    }
    return rpc<UiActionResult>("plugin.ui.action", {
      plugin: surface.plugin,
      id: surface.id,
      action,
      values,
    });
  };

  const currentSurface = surfaces.data?.surfaces.find(
    (item) => `${item.plugin}:${item.surface}:${item.id}` === selectedSurface,
  );

  const tabs: Array<[typeof tab, string]> = [
    ["installed", `Installed (${plugins.data?.plugins.length ?? 0})`],
    ["commands", `Commands (${commands.data?.commands.length ?? 0})`],
    ["logs", "Logs"],
    ["doctor", "Doctor"],
    ["ui", `UI (${surfaces.data?.surfaces.length ?? 0})`],
    ["settings", "Settings"],
  ];

  return (
    <Panel
      title="Plugins"
      size="wide"
      onClose={closePanel}
      footer={
        <button
          type="button"
          className="ghost"
          onClick={() => {
            plugins.reload();
            commands.reload();
            logs.reload();
            doctor.reload();
            surfaces.reload();
            settings.reload();
          }}
        >
          Refresh all
        </button>
      }
    >
      <div className="tab-bar" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <ErrorNote message={error ?? plugins.error} />

      {tab === "installed" ? (
        plugins.loading && !plugins.data ? <LoadingRow /> : (
          <>
            {plugins.data?.plugins.length === 0 ? (
              <EmptyState title="No plugins installed" body="Add plugins to your eikasia config or install them under the plugins directory." />
            ) : null}
            <div className="list">
              {(plugins.data?.plugins ?? []).map((row) => (
                <div key={row.name} className="list-row column">
                  <div className="row between wrap gap-sm">
                    <div className="row wrap gap-sm align-center">
                      <Badge tone={stateTone(row.state)}>{row.state}</Badge>
                      <strong>{row.name}</strong>
                      {row.version ? <span className="mono small muted">v{row.version}</span> : null}
                      {!row.enabled ? <Badge tone="neutral">disabled</Badge> : null}
                      {row.failures ? <Badge tone="error">{row.failures} failures</Badge> : null}
                    </div>
                    <div className="row gap-sm wrap">
                      {row.enabled ? (
                        <>
                          <button type="button" className="ghost tiny" disabled={busy !== null} onClick={() => void lifecycle("plugin.restart", row.name, "restarted")}>Restart</button>
                          <button type="button" className="ghost tiny" disabled={busy !== null} onClick={() => void lifecycle("plugin.stop", row.name, "stopped")}>Stop</button>
                          <button type="button" className="ghost tiny" disabled={busy !== null} onClick={() => void lifecycle("plugin.disable", row.name, "disabled")}>Disable</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="primary tiny-button" disabled={busy !== null} onClick={() => void lifecycle("plugin.enable", row.name, "enabled")}>Enable</button>
                          <button type="button" className="ghost tiny" disabled={busy !== null} onClick={() => void lifecycle("plugin.start", row.name, "started")}>Start</button>
                        </>
                      )}
                      <button type="button" className="danger tiny-button" disabled={busy !== null} onClick={() => void uninstall(row.name)}>Uninstall</button>
                    </div>
                  </div>
                  {row.description ? <p className="small">{row.description}</p> : null}
                  {row.command ? <span className="mono small muted wrap-any">{row.command}</span> : null}
                  <div className="row wrap gap-sm small muted">
                    <span>{row.tools} tools</span>
                    <span>{row.commands} commands</span>
                    <span>{row.hooks} hooks</span>
                    <span>{row.ui} UI surfaces</span>
                    <span>{row.rpc} RPCs</span>
                    {(row.capabilities ?? []).map((cap) => <span key={cap} className="chip mono">{cap}</span>)}
                  </div>
                  {row.error ? <p className="form-error small">{row.error}</p> : null}
                </div>
              ))}
            </div>
          </>
        )
      ) : null}

      {tab === "commands" ? (
        commands.loading && !commands.data ? <LoadingRow /> : (
          <>
            {!active.sessionId ? <p className="muted small">Focus a thread to run commands that submit prompts.</p> : null}
            {commands.data?.commands.length === 0 ? <EmptyState title="No plugin commands" body="Plugins can advertise prompt commands and runtime actions." /> : null}
            <div className="list">
              {(commands.data?.commands ?? []).map((command) => (
                <div key={command.name} className="list-row column">
                  <div className="row between wrap gap-sm">
                    <div>
                      <strong className="mono">{command.name}</strong>
                      {command.args ? <span className="mono small muted"> {command.args}</span> : null}
                      {command.action ? <Badge tone="accent">action</Badge> : null}
                      <p className="small muted">{command.description}</p>
                    </div>
                    <div className="row gap-sm wrap">
                      <input
                        className="compact-input grow-input"
                        placeholder="Arguments"
                        value={commandArgs[command.name] ?? ""}
                        onChange={(event) => setCommandArgs({ ...commandArgs, [command.name]: event.target.value })}
                      />
                      <button
                        type="button"
                        className="primary tiny-button"
                        disabled={busy !== null || (!command.action && !active.sessionId)}
                        onClick={() => void runCommand(command)}
                      >
                        {busy === `cmd:${command.name}` ? "Running…" : "Run"}
                      </button>
                    </div>
                  </div>
                  {command.prompt ? <pre className="tool-pre">{command.prompt}</pre> : null}
                </div>
              ))}
            </div>
            {runOutput ? (
              <section className="panel-section">
                <div className="row between"><h3>Command output</h3><button type="button" className="ghost tiny" onClick={() => setRunOutput(null)}>Dismiss</button></div>
                <pre className="tool-pre">{runOutput}</pre>
              </section>
            ) : null}
          </>
        )
      ) : null}

      {tab === "logs" ? (
        <>
          <div className="row wrap gap-sm align-end">
            <label className="field grow-input">
              <span>Plugin</span>
              <select value={logPlugin} onChange={(event) => setLogPlugin(event.target.value)}>
                <option value="">All plugins</option>
                {pluginNames.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <button type="button" className="ghost" onClick={logs.reload} disabled={logs.loading}>Refresh</button>
            <button type="button" className="danger" onClick={() => void clearLogs()} disabled={busy !== null}>Clear logs</button>
          </div>
          <ErrorNote message={logs.error} />
          {logs.loading && !logs.data ? <LoadingRow /> : null}
          {logs.data?.entries.length === 0 ? <EmptyState title="No log entries" /> : null}
          <div className="plugin-logs mono small">
            {(logs.data?.entries ?? []).map((entry) => (
              <div key={entry.seq} className={`log-line log-${entry.level}`}>
                <span className="muted">{new Date(entry.timestamp_ms).toLocaleTimeString()}</span>
                <span className="badge badge-neutral">{entry.plugin}</span>
                <span className="log-level">{entry.level}</span>
                <span className="log-message">{entry.message}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {tab === "doctor" ? (
        <>
          {doctor.loading && !doctor.data ? <LoadingRow /> : null}
          <ErrorNote message={doctor.error} />
          {doctor.data?.plugins.length === 0 ? <EmptyState title="No plugin diagnostics" /> : null}
          <div className="list">
            {(doctor.data?.plugins ?? []).filter((row) => !contextName || row.name === contextName).map((row) => (
              <div key={row.name} className="list-row column">
                <div className="row wrap gap-sm align-center">
                  <Badge tone={stateTone(row.state)}>{row.state}</Badge>
                  <strong>{row.name}</strong>
                  <span className="mono small muted">{row.version} · {row.backend}</span>
                  {row.enabled ? <Badge tone="ok">enabled</Badge> : <Badge tone="neutral">disabled</Badge>}
                  {row.failures ? <Badge tone="error">{row.failures} failures</Badge> : null}
                </div>
                <div className="row wrap gap-sm small muted">
                  <span>{row.tools} tools</span><span>{row.commands} commands</span><span>{row.hooks} hooks</span>
                  <span>{row.ui} UI</span><span>{row.rpc} RPC</span><span>{row.log_lines} log lines</span>
                </div>
                {row.error ? <p className="form-error small">{row.error}</p> : null}
                {row.last_log ? <div className="mono small wrap-any muted">last log: {row.last_log}</div> : null}
                {row.checks.length > 0 ? (
                  <div className="list compact">
                    {row.checks.map((check, index) => (
                      <div key={index} className="row gap-sm wrap align-center small">
                        <Badge tone={check.ok ? "ok" : "error"}>{check.ok ? "ok" : "fail"}</Badge>
                        <strong>{check.name}</strong>
                        <span className="muted">{check.detail}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {tab === "ui" ? (
        <>
          <p className="muted small">
            Plugin panels render as a sanitized view tree; unsupported actions fall back to their plain-text body.
          </p>
          {(() => {
            const normalized = normalizePluginContributions(
              (plugins.data?.plugins ?? []) as unknown as PluginInfo[],
            );
            return (
              <p className="muted small" data-testid="plugin-contributions-summary">
                Web contributions: {normalized.items.length} active
                {normalized.dropped.length > 0
                  ? ` · ${normalized.dropped.length} dropped (${normalized.dropped.slice(0, 5).join(", ")})`
                  : ""}
              </p>
            );
          })()}
          {surfaces.loading && !surfaces.data ? <LoadingRow /> : null}
          <ErrorNote message={surfaces.error} />
          {surfaces.data?.surfaces.length === 0 ? <EmptyState title="No plugin UI surfaces" /> : null}
          <div className="row wrap gap-sm">
            {(surfaces.data?.surfaces ?? []).map((surface) => {
              const key = `${surface.plugin}:${surface.surface}:${surface.id}`;
              return (
                <button
                  key={key}
                  type="button"
                  className={`choice inline-choice ${selectedSurface === key ? "selected" : ""}`}
                  onClick={() => setSelectedSurface(key)}
                >
                  <strong>{surface.title || surface.id}</strong>
                  <span className="muted small">{surface.plugin} · {surface.surface}</span>
                </button>
              );
            })}
          </div>
          {selectedSurface && rendered.loading ? <LoadingRow label="Rendering…" /> : null}
          <ErrorNote message={rendered.error} />
          {currentSurface && rendered.data ? (
            <section className="panel-section plugin-surface">
              <h3>{rendered.data.title || currentSurface.title}</h3>
              {rendered.data.node ? (
                <PluginNode
                  node={rendered.data.node}
                  plugin={currentSurface.plugin}
                  surfaceId={currentSurface.id}
                  onAction={(action, values) => uiAction(currentSurface, action, values)}
                />
              ) : (
                <pre className="tool-pre">{rendered.data.body || ""}</pre>
              )}
            </section>
          ) : null}
        </>
      ) : null}

      {tab === "settings" ? (
        <>
          <label className="field">
            <span>Plugin</span>
            <select value={settingsName} onChange={(event) => setSettingsName(event.target.value)}>
              <option value="">Choose a plugin…</option>
              {pluginNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          {!settingsName ? <p className="muted small">Choose a plugin to inspect or edit [plugins.&lt;name&gt;.settings].</p> : null}
          {settings.loading ? <LoadingRow /> : null}
          <ErrorNote message={settings.error} />
          {settings.data ? (
            <>
              <p className="muted small">
                Values are saved back into the user config. Schema:
                {settings.data.schema ? (
                  <button type="button" className="link-button" onClick={() => setSettingsText(JSON.stringify(settings.data?.schema ?? {}, null, 2))}>
                    load schema template
                  </button>
                ) : " none advertised"}
              </p>
              <textarea
                className="mono settings-json"
                rows={12}
                value={settingsText}
                onChange={(event) => setSettingsText(event.target.value)}
                spellCheck={false}
              />
              <div className="row gap-sm wrap">
                <button type="button" className="primary" disabled={busy !== null} onClick={() => void saveSettings()}>
                  {busy === "settings:save" ? "Saving…" : "Save settings"}
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setSettingsText(JSON.stringify(settings.data?.values ?? {}, null, 2))}
                >
                  Reset
                </button>
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}
