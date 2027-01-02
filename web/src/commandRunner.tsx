import { useCallback, useMemo } from "react";
import type { InterruptPolicy, Session, SessionMode } from "../../clients/ts/src/index.ts";
import {
  TUI_ALIASES,
  commandLabel,
  expandTemplate,
  findCommandInCatalog,
  mergeCommandCatalog,
  parseDuration,
  parseImagePaths,
  parseScheduleAt,
  parseSlashInCatalog,
  type CommandDef,
} from "./commands";
import {
  effortLevelsForModel,
  effortSelectionFor,
  type PickerModelInfo,
} from "./features/pickerModel";
import { normalizeLayoutName } from "./layout/geometry";
import { DEFAULT_LAYOUTS, resolveLayout } from "./layout/layoutNames";
import {
  useRuntimeActions,
  useRuntimeSelector,
  useRuntimeStateGetter,
  workspaceKeyForSession,
} from "./state/runtime";
import type { GoalState } from "./state/store";
import { contributionCommandDefs } from "./plugins/contributions";

function downloadText(filename: string, text: string, type = "application/json") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const INIT_PROMPT =
  "Explore this repository and create a concise AGENTS.md at its root. " +
  "Cover: the project's purpose, the workspace layout, the build/test/lint commands that " +
  "actually work here, code style conventions, and any non-obvious constraints future " +
  "contributors must respect. Read the existing docs and config first. If an AGENTS.md " +
  "already exists, update it in place rather than rewriting it from scratch.";

const MODE_LABELS: Record<SessionMode, string> = {
  chat: "Chat",
  plan: "Plan",
  build: "Build",
  auto: "Auto",
  full: "Full",
};

const SUBAGENT_VALUES = [2, 4, 8, 16, 32, 64, 128, 256];

function userMessageSeqs(events: Array<{ kind: string; seq: number }> | undefined): number[] {
  // match TUI timeline_picker_items: newest first
  const seqs: number[] = [];
  for (let index = (events?.length ?? 0) - 1; index >= 0; index--) {
    const event = events![index];
    if (event.kind === "user_message") seqs.push(event.seq);
  }
  return seqs;
}

function findRewindTarget(target: string, turns: number[]): number | null {
  if (target.startsWith("e")) {
    const seq = Number(target.slice(1));
    return Number.isInteger(seq) && turns.includes(seq) ? seq : null;
  }
  const index = Number(target);
  if (!Number.isInteger(index) || index <= 0) return null;
  return turns[index - 1] ?? null;
}

function parseAssignments(
  parts: string[],
  usageError: (bad: string) => string,
): { ok: true; values: Record<string, unknown> } | { ok: false; error: string } {
  const values: Record<string, unknown> = {};
  for (const assignment of parts) {
    const hit = assignment.indexOf("=");
    if (hit < 0) return { ok: false, error: usageError(assignment) };
    const key = assignment.slice(0, hit);
    const raw = assignment.slice(hit + 1);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
    values[key] = parsed;
  }
  return { ok: true, values };
}

export function useCommandRunner() {
  const {
    dispatch,
    prefs,
    setTheme,
    setRailOpen,
    setFontSize,
    setEditor,
    rpc,
    notifyError,
    toast,
    logout,
    refreshSessions,
    reloadTranscript,
    ensureTranscript,
    createSession,
    cancelTurn,
    setLayout,
    cycleLayout,
    sendPrompt,
    openPanel,
    closePanel,
    openSession,
    setStatus,
    setError,
    refreshPluginHealth,
    showPluginPanel,
    applyPluginUiActionResult,
    applyPluginCommandResult,
    setMath,
  } = useRuntimeActions();
  const getState = useRuntimeStateGetter();
  // The runner only re-renders callers for the two things they render from:
  // the merged command catalog and the focused session. Everything else is
  // read through `getState()` at invocation time so opening a panel, toggling
  // the palette or streaming an event does not re-render every caller.
  const customCommands = useRuntimeSelector((state) => state.customCommands);
  const pluginCommands = useRuntimeSelector((state) => state.pluginCommands);
  const contributions = useRuntimeSelector((state) => state.pluginContributions);
  const catalog = useMemo(
    () =>
      mergeCommandCatalog(customCommands, pluginCommands, {
        includeWeb: true,
        extra: contributionCommandDefs(contributions),
      }),
    [customCommands, pluginCommands, contributions],
  );

  const activeSession = useRuntimeSelector((state) => {
    const workspace = state.workspaces[state.activeCwd];
    const id = workspace?.focused ?? null;
    return id ? state.sessions.find((session) => session.id === id) ?? null : null;
  });
  const activeWorkspaceKey = useRuntimeSelector((state) => {
    const workspace = state.workspaces[state.activeCwd];
    const id = workspace?.focused ?? null;
    const session = id ? state.sessions.find((item) => item.id === id) : null;
    return session ? workspaceKeyForSession(session, state.projects) : state.activeCwd;
  });

  const resolveSession = useCallback((): Session | null => {
    const state = getState();
    const workspace = state.workspaces[state.activeCwd];
    const id = workspace?.focused ?? null;
    return id ? state.sessions.find((session) => session.id === id) ?? null : null;
  }, [getState]);

  const runCommand = useCallback(
    async (commandId: string, argument?: string | null): Promise<void> => {
      const arg = (argument ?? "").trim();
      const state = getState();
      const session = resolveSession();
      const sessionId = session?.id;
      // Read transcripts on demand so command callers do not re-render on
      // every streamed event in any session.
      const transcript = sessionId ? state.transcripts[sessionId] : undefined;
      const spec = findCommandInCatalog(catalog, commandId);
      const name = spec?.name ?? commandId;

      const requireSession = (): string | null => {
        if (!sessionId) {
          setStatus("no session yet");
          return null;
        }
        return sessionId;
      };

      try {
        switch (name) {
          case "new": {
            const cwd = session?.cwd ?? state.activeCwd;
            if (cwd) {
              const created = await createSession({ cwd });
              if (created) toast("success", `Started ${created.name}`);
            } else {
              openPanel("browse", { purpose: "new" });
            }
            return;
          }
          case "new-worktree": {
            if (!sessionId) {
              setStatus("attach a session first");
              toast("warning", "attach a session first");
              return;
            }
            if (session?.worktree) {
              setStatus("this session already has a worktree");
              toast("warning", "this session already has a worktree");
              return;
            }
            if (session?.status === "running") {
              setStatus("wait for the turn to finish before creating a worktree");
              toast("warning", "wait for the turn to finish before creating a worktree");
              return;
            }
            setStatus("creating worktree…");
            const result = await rpc<{ session: Session }>("session.worktree.create", {
              session_id: sessionId,
              name: arg || undefined,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            setStatus(
              `worktree ready: ${result.session.worktree ?? result.session.cwd} · original kept in sessions`,
            );
            return;
          }
          case "ready": {
            if (!sessionId) {
              setError("no session to mark ready");
              return;
            }
            setStatus("queuing worktree for integration…");
            await rpc("session.ready", { session_id: sessionId });
            return;
          }
          case "integrate": {
            if (!sessionId) return;
            const result = await rpc<{ integrations?: Array<Record<string, any>> }>(
              "integration.list",
              { session_id: sessionId },
            );
            const stateEntry = (result.integrations ?? []).find(
              (entry) => entry.session_id === sessionId,
            );
            if (stateEntry) {
              const suffix = stateEntry.error
                ? ` · ${String(stateEntry.error).slice(0, 80)}`
                : "";
              setStatus(
                `integration ${stateEntry.status ?? "unknown"}${suffix}`,
              );
            } else {
              setStatus("no integration state yet");
            }
            return;
          }
          case "fzf":
          case "files":
          case "sessions": {
            if (!sessionId) {
              setStatus("attach a session first");
              return;
            }
            if (name === "sessions") openPanel("picker", { mode: "sessions", sessionId });
            else openPanel("picker", { mode: "data", kind: "files", sessionId });
            return;
          }
          case "grep": {
            if (!sessionId) {
              setStatus("attach a session first");
              return;
            }
            openPanel("picker", { mode: "data", kind: "grep", sessionId, query: arg });
            setStatus(arg ? "grep: searching…" : "grep: type to search");
            return;
          }
          case "processes":
            openPanel("processes", { sessionId: sessionId ?? undefined });
            return;
          case "approvals":
            openPanel("approvals", { sessionId: sessionId ?? undefined });
            return;
          case "project": {
            // Unified picker: search a project and open its coordinator,
            // matching the coordinator picker the TUI has for /project.
            openPanel("picker", { mode: "coordinators", sessionId: sessionId ?? undefined });
            return;
          }
          case "abort":
            if (sessionId) await cancelTurn(sessionId);
            return;
          case "clear": {
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            if (session?.status === "running" || Boolean(transcript?.streaming.turnId)) {
              setError("cancel the running turn before /clear");
              return;
            }
            setStatus("clearing session…");
            await rpc("context.clear", { session_id: sessionId });
            await reloadTranscript(sessionId);
            return;
          }
          case "compact": {
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            if (arg) {
              setError("usage: /compact · it takes no arguments");
              return;
            }
            setStatus("compacting the conversation…");
            await rpc("context.compact", { session_id: sessionId, generate: true });
            return;
          }
          case "btw": {
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            if (!arg) {
              setStatus("usage: /btw <question>");
              return;
            }
            setStatus("asking a side question…");
            await rpc("session.btw", { session_id: sessionId, question: arg });
            return;
          }
          case "side":
          case "peek": {
            if (["off", "close", "hide"].includes(arg)) {
              setStatus("side view closed");
              if (state.ui.panel === "side") closePanel();
              return;
            }
            let target = arg;
            if (!target) {
              const subagents = Object.values(transcript?.subagents ?? {});
              const running = subagents.find((agent) => agent.status === "running");
              target = running?.id ?? subagents[0]?.id ?? "";
            }
            if (!target) {
              setStatus("no sub-agent to peek at; use /side <session-id>");
              return;
            }
            setStatus("loading side view…");
            openPanel("side", { sessionId: target });
            return;
          }
          case "copy": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            let text = "";
            if (arg === "all") {
              text = (transcript?.events ?? [])
                .map((event) => {
                  const payload = event.payload as Record<string, any>;
                  return typeof payload?.text === "string" ? payload.text : "";
                })
                .filter(Boolean)
                .join("\n");
            } else {
              const events = transcript?.events ?? [];
              for (let index = events.length - 1; index >= 0; index--) {
                const event = events[index];
                if (event.kind === "assistant_message") {
                  const payload = event.payload as Record<string, any>;
                  if (typeof payload?.text === "string") {
                    text = payload.text;
                    break;
                  }
                }
              }
              if (!text) {
                text = events
                  .map((event) => {
                    const payload = event.payload as Record<string, any>;
                    return typeof payload?.text === "string" ? payload.text : "";
                  })
                  .filter(Boolean)
                  .join("\n");
              }
            }
            if (!text.trim()) {
              setStatus("nothing to copy");
              return;
            }
            try {
              await navigator.clipboard.writeText(text);
            } catch {
              const input = document.createElement("textarea");
              input.value = text;
              input.style.position = "fixed";
              input.style.opacity = "0";
              document.body.appendChild(input);
              input.select();
              document.execCommand("copy");
              input.remove();
            }
            setStatus("copied to clipboard");
            return;
          }
          case "cd":
          case "cwd": {
            if (!sessionId || !session) {
              setStatus("no session");
              return;
            }
            if (!arg) {
              setStatus(`cwd: ${session.cwd}`);
              return;
            }
            setStatus(`changing directory to ${arg}…`);
            const result = await rpc<{ session: Session }>("session.cd", {
              session_id: sessionId,
              path: arg,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            setStatus(`cwd: ${result.session.cwd}`);
            return;
          }
          case "init": {
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            dispatch({
              type: "composer/insert",
              sessionId,
              text: INIT_PROMPT,
              replace: true,
            });
            setStatus("review the /init prompt, then press Enter to run it");
            return;
          }
          case "config": {
            if (arg) {
              setError("usage: /config · it takes no arguments");
              return;
            }
            setStatus(`config: ${state.config?.config_path ?? "unknown"}`);
            return;
          }
          case "model": {
            if (!arg) {
              openPanel("picker", { mode: "models", sessionId: sessionId ?? undefined });
              return;
            }
            if (/^global(?:\s|$)/.test(arg)) {
              const rest = arg.slice("global".length).trim();
              const model = rest && rest !== "default" ? rest : null;
              setStatus("switching the daemon default model…");
              const result = await rpc<{ model?: string }>("model.use", { model });
              setStatus(`default model: ${result.model ?? "configured default"}`);
              return;
            }
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            const model = arg !== "default" ? arg : null;
            setStatus(`switching model to ${arg}…`);
            const result = await rpc<{ session: Session }>("session.model", {
              session_id: sessionId,
              model,
            });
            dispatch({ type: "session/upsert", session: result.session });
            setStatus(`model: ${result.session.model ?? "daemon default"}`);
            return;
          }
          case "model-plan": {
            if (!arg) {
              openPanel("picker", { mode: "plan-models", sessionId: sessionId ?? undefined });
              return;
            }
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            const model = arg !== "default" ? arg : null;
            setStatus(`switching Plan model to ${arg}…`);
            const result = await rpc<{ session: Session }>("session.plan_model", {
              session_id: sessionId,
              model,
            });
            dispatch({ type: "session/upsert", session: result.session });
            setStatus(`plan model: ${result.session.plan_model ?? "daemon default"}`);
            return;
          }
          case "agents": {
            if (!arg) {
              openPanel("picker", { mode: "agents", sessionId: sessionId ?? undefined });
              return;
            }
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            const agent = arg !== "default" ? arg : null;
            setStatus(`switching agent to ${arg}…`);
            const result = await rpc<{ session: Session }>("session.agent", {
              session_id: sessionId,
              agent,
            });
            dispatch({ type: "session/upsert", session: result.session });
            setStatus(`agent: ${result.session.agent ?? "default"}`);
            return;
          }
          case "subagents": {
            if (!arg) {
              const subagents = Object.values(transcript?.subagents ?? {});
              if (subagents.length > 0) {
                openPanel("picker", { mode: "subagent-activity", sessionId });
              } else {
                openPanel("picker", { mode: "subagents", sessionId });
              }
              return;
            }
            if (arg === "limit") {
              openPanel("picker", { mode: "subagents", sessionId });
              return;
            }
            if (!/^\d+$/.test(arg)) {
              setError(
                "usage: /subagents [n|limit] (2, 4, 8, 16, 32, 64, 128, or 256)",
              );
              return;
            }
            const value = Number(arg);
            if (!SUBAGENT_VALUES.includes(value)) {
              setError(
                "subagent concurrency must be 2, 4, 8, 16, 32, 64, 128, or 256",
              );
              return;
            }
            setStatus(`setting subagents to ${value}…`);
            await rpc("config.subagents", { max_parallel_subagents: value });
            setStatus(`subagents → ${value} (runtime)`);
            return;
          }
          case "mcp":
            openPanel("picker", { mode: "mcp", sessionId: sessionId ?? undefined });
            return;
          case "plugins": {
            const parts = arg.split(/\s+/).filter(Boolean);
            const first = parts[0] ?? "";
            switch (first) {
              case "": {
                openPanel("plugins", { tab: "list" });
                setStatus("plugins: loading…");
                return;
              }
              case "logs": {
                const pluginName = parts[1];
                openPanel("plugins", { tab: "logs", name: pluginName });
                setStatus("plugin logs: loading…");
                return;
              }
              case "doctor":
              case "check": {
                const pluginName = parts[1];
                openPanel("plugins", { tab: "doctor", name: pluginName });
                setStatus("plugin doctor: running…");
                return;
              }
              case "restart":
              case "start":
              case "stop":
              case "enable":
              case "disable":
              case "uninstall": {
                const pluginName = parts[1];
                if (!pluginName) {
                  setError(`usage: /plugins ${first} <name>`);
                  return;
                }
                setStatus(`plugin ${pluginName}: ${first}…`);
                await rpc(`plugin.${first}`, { name: pluginName });
                await refreshPluginHealth();
                return;
              }
              case "open": {
                const pluginName = parts[1];
                const surfaceId = parts[2];
                if (!pluginName || !surfaceId) {
                  setError("usage: /plugins open <plugin> <id> [surface]");
                  return;
                }
                const surface = parts[3] ?? "panel";
                setStatus("plugin panel: loading…");
                const rendered = await rpc<{ title?: string; node?: any; body?: string }>(
                  "plugin.ui.render",
                  { plugin: pluginName, surface, id: surfaceId },
                );
                showPluginPanel(pluginName, surfaceId, surface, rendered.title ?? "", rendered);
                return;
              }
              case "action":
              case "act": {
                let pluginName: string;
                let surfaceId: string;
                let rest: string[];
                if (first === "act") {
                  const panel = state.ui.pluginPanel;
                  if (!panel) {
                    setError("no plugin panel open; use /plugins open");
                    return;
                  }
                  pluginName = panel.plugin;
                  surfaceId = panel.id;
                  rest = parts.slice(1);
                } else {
                  const pluginArg = parts[1];
                  const idArg = parts[2];
                  if (!pluginArg || !idArg) {
                    setError("usage: /plugins action <plugin> <id> <action> [k=v]…");
                    return;
                  }
                  pluginName = pluginArg;
                  surfaceId = idArg;
                  rest = parts.slice(3);
                }
                const action = rest[0];
                if (!action) {
                  setError("usage: /plugins action <plugin> <id> <action> [k=v]…");
                  return;
                }
                const parsed = parseAssignments(rest.slice(1), (bad) =>
                  `plugin action values must be key=value (bad ${JSON.stringify(bad)})`,
                );
                if (!parsed.ok) {
                  setError(parsed.error);
                  return;
                }
                setStatus(`plugin action ${action}: sending…`);
                const result = await rpc<Record<string, any>>("plugin.ui.action", {
                  plugin: pluginName,
                  id: surfaceId,
                  action,
                  values: parsed.values,
                });
                await applyPluginUiActionResult(
                  pluginName,
                  surfaceId,
                  action,
                  result as never,
                );
                return;
              }
              case "pick": {
                const pluginName = parts[1];
                const surfaceId = parts[2];
                if (!pluginName || !surfaceId) {
                  setError("usage: /plugins pick <plugin> <id> [query]");
                  return;
                }
                const query = parts.slice(3).join(" ");
                openPanel("picker", {
                  mode: "plugin",
                  plugin: pluginName,
                  id: surfaceId,
                  title: surfaceId,
                  query,
                });
                setStatus(`${surfaceId}: loading…`);
                return;
              }
              case "set": {
                const pluginName = parts[1];
                if (!pluginName) {
                  setError("usage: /plugins set <name> <key>=<json>…");
                  return;
                }
                const parsed = parseAssignments(parts.slice(2), (bad) =>
                  `usage: /plugins set <name> <key>=<json>… (bad ${JSON.stringify(bad)})`,
                );
                if (!parsed.ok) {
                  setError(parsed.error);
                  return;
                }
                if (Object.keys(parsed.values).length === 0) {
                  setError("usage: /plugins set <name> <key>=<json>…");
                  return;
                }
                setStatus(`plugin ${pluginName}: updating settings…`);
                await rpc("plugin.settings.set", {
                  name: pluginName,
                  values: parsed.values,
                });
                return;
              }
              default: {
                openPanel("plugins", { tab: "list", filter: first });
                setStatus("plugins: loading…");
                return;
              }
            }
          }
          case "reload":
            setStatus("reloading config…");
            await rpc("config.reload", {});
            return;
          case "math": {
            const option = arg.split(/\s+/)[0] || "status";
            if (option === "on" || option === "off") {
              setMath(option === "on");
              setStatus(`math: ${option}`);
            } else if (option === "reload") {
              setMath(prefs.math);
              setStatus("math: reloaded");
            } else if (option === "status") {
              setStatus(`math: ${prefs.math ? "images on" : "off (ASCII fallback)"}`);
            } else {
              setError(
                `unknown /math option ${JSON.stringify(option)} · use on, off, reload or status`,
              );
            }
            return;
          }
          case "colorscheme": {
            if (!arg) {
              openPanel("picker", { mode: "themes" });
            } else {
              setError("usage: /colorscheme (opens the colorscheme picker)");
            }
            return;
          }
          case "editor": {
            if (!arg) {
              openPanel("picker", { mode: "editor" });
              return;
            }
            if (!["vim", "plain"].includes(arg)) {
              setError(`usage: /editor [vim|plain] (got ${JSON.stringify(arg)})`);
              return;
            }
            setEditor(arg === "plain" ? "plain" : "vim");
            setStatus(
              arg === "plain"
                ? "editor: plain — Enter sends, Shift/Alt-Enter adds a line"
                : "editor: vim — Esc leaves insert mode",
            );
            return;
          }
          case "timeline": {
            if (!sessionId) {
              setStatus("attach a session first");
              return;
            }
            openPanel("picker", { mode: "timeline", sessionId });
            return;
          }
          case "archive": {
            if (!sessionId || !session) return;
            setStatus("archiving…");
            const result = await rpc<{ session: Session }>("session.archive", {
              session_id: sessionId,
              archived: true,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            setStatus(`archived ${result.session.name}`);
            return;
          }
          case "delete": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            setStatus("deleting…");
            await rpc("session.delete", { session_id: sessionId });
            dispatch({ type: "session/remove", sessionId });
            await refreshSessions();
            setStatus("session deleted");
            return;
          }
          case "image": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            if (arg === "clear") {
              dispatch({
                type: "composer/insert",
                sessionId,
                clearImages: true,
              });
              setStatus("images cleared");
              return;
            }
            if (!arg) {
              openPanel("picker", { mode: "data", kind: "images", sessionId });
              return;
            }
            const cwd = session?.cwd ?? state.activeCwd;
            const paths = parseImagePaths(arg, cwd) ?? arg.split(/\s+/).filter(Boolean);
            dispatch({ type: "composer/insert", sessionId, images: paths });
            setStatus(
              `attached ${arg} · ${paths.length} image(s) for the next prompt`,
            );
            return;
          }
          case "todos": {
            if (!sessionId) {
              setStatus("attach a session first");
              return;
            }
            openPanel("picker", { mode: "todos", sessionId });
            return;
          }
          case "tasks": {
            if (!session?.project_id) {
              setStatus("tasks: this session belongs to no project");
              return;
            }
            openPanel("picker", {
              mode: "tasks",
              sessionId: sessionId ?? undefined,
              projectId: session.project_id,
            });
            return;
          }
          case "skills": {
            const cwd = session?.cwd ?? state.activeCwd;
            if (!arg) {
              openPanel("picker", {
                mode: "data",
                kind: "skills",
                sessionId: sessionId ?? undefined,
              });
              return;
            }
            const hit = arg.match(/^(\S+)\s*([\s\S]*)$/);
            const skillName = hit?.[1] ?? arg;
            const argumentsText = (hit?.[2] ?? "").trim();
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            const found = await rpc<{ items?: Array<{ value: string; label?: string }> }>(
              "picker.query",
              {
                kind: "skills",
                session_id: sessionId,
                query: skillName,
                limit: 50,
              },
            );
            const skill = (found.items ?? []).find(
              (item) => item.value === skillName || item.label === skillName,
            );
            if (!skill) {
              setError(`unknown skill ${JSON.stringify(skillName)}`);
              return;
            }
            const mention = argumentsText
              ? `@${skill.value} ${argumentsText}`
              : `@${skill.value}`;
            dispatch({ type: "composer/insert", sessionId, text: mention });
            setStatus(`inserted @${skill.value}`);
            return;
          }
          case "redo":
          case "undo": {
            if (!sessionId) return;
            const redo = name === "redo";
            setStatus(redo ? "redoing…" : "undoing…");
            const result = await rpc<{
              changed?: number;
              files_restored?: number;
              files_removed?: number;
            }>(redo ? "session.redo" : "session.undo", { session_id: sessionId });
            await reloadTranscript(sessionId);
            setStatus(
              `${redo ? "redid" : "undid"} ${result.changed ?? 0} events` +
                (result.files_restored || result.files_removed
                  ? ` · ${result.files_restored ?? 0} restored, ${result.files_removed ?? 0} removed`
                  : ""),
            );
            return;
          }
          case "rewind": {
            if (!arg) {
              if (!sessionId) {
                setStatus("attach a session first");
                return;
              }
              openPanel("picker", { mode: "rewind", sessionId });
              return;
            }
            if (!sessionId) return;
            const parts = arg.split(/\s+/);
            if (parts.length > 2) {
              setError("usage: /rewind [n|e<seq>] [both|chat|files]");
              return;
            }
            const [target, scopeArg] = parts;
            let scope: "both" | "chat" | "files";
            switch (scopeArg ?? "both") {
              case "both":
                scope = "both";
                break;
              case "chat":
              case "conversation":
                scope = "chat";
                break;
              case "files":
              case "file":
                scope = "files";
                break;
              default:
                setError(
                  `unknown rewind scope ${JSON.stringify(scopeArg)} · use both, chat or files`,
                );
                return;
            }
            const turns = userMessageSeqs(transcript?.events);
            const atSeq = findRewindTarget(target, turns);
            if (atSeq === null) {
              setError(`no checkpoint ${JSON.stringify(target)} · /rewind opens the picker`);
              return;
            }
            const label =
              scope === "both"
                ? "conversation and files"
                : scope === "chat"
                  ? "conversation"
                  : "files";
            setStatus(`rewinding to e${atSeq} · ${label}`);
            await rpc("session.rewind_to", {
              session_id: sessionId,
              at_seq: atSeq,
              scope,
            });
            await reloadTranscript(sessionId);
            await refreshSessions();
            return;
          }
          case "revert": {
            if (!arg) {
              if (!sessionId) {
                setStatus("attach a session first");
                return;
              }
              openPanel("picker", { mode: "revert", sessionId });
              return;
            }
            if (!sessionId) return;
            const turns = userMessageSeqs(transcript?.events);
            const atSeq = findRewindTarget(arg, turns);
            if (atSeq === null) {
              setError(`no user message ${JSON.stringify(arg)} · /revert opens the picker`);
              return;
            }
            openPanel("picker", { mode: "revert-confirm", sessionId, seq: atSeq });
            return;
          }
          case "context": {
            let all: boolean;
            if (!arg) all = false;
            else if (arg === "all" || arg === "full") all = true;
            else {
              setError("usage: /context [all]");
              return;
            }
            if (!sessionId) {
              setStatus("context: no session");
              return;
            }
            openPanel("context", { sessionId, all });
            setStatus("context: reading ledger…");
            return;
          }
          case "stats": {
            if (arg) {
              setError("usage: /stats");
              return;
            }
            if (state.ui.panel === "stats") closePanel();
            else openPanel("stats");
            return;
          }
          case "effort": {
            if (!arg) {
              openPanel("picker", { mode: "effort", sessionId: sessionId ?? undefined });
              return;
            }
            if (!sessionId || !session) {
              setStatus("effort: no session");
              return;
            }
            const selection = session.model ?? "";
            if (!selection || selection === "-") {
              setStatus("effort: no model");
              return;
            }
            const catalog = await rpc<{ models?: PickerModelInfo[] }>("model.list", { refresh: false });
            const levels = effortLevelsForModel(catalog?.models ?? [], selection);
            const level = levels.find((value) => value.toLowerCase() === arg.toLowerCase());
            if (!level) {
              setError(
                `unknown effort ${JSON.stringify(arg)} · supported by this model: ${levels.join(", ")}`,
              );
              return;
            }
            const base = selection.split("#")[0];
            const model = effortSelectionFor(base, level);
            await rpc("session.model", { session_id: sessionId, model });
            const fresh = await rpc<{ session: Session }>("session.get", {
              session_id: sessionId,
            });
            if (fresh.session) dispatch({ type: "session/upsert", session: fresh.session });
            setStatus(`effort: ${arg}`);
            return;
          }
          case "interrupt": {
            if (!arg) {
              openPanel("picker", { mode: "interrupt", sessionId: sessionId ?? undefined });
              return;
            }
            if (!["always", "focused", "never"].includes(arg)) {
              setError("usage: /interrupt [always|focused|never]");
              return;
            }
            if (!sessionId) {
              setStatus("interrupt: no session");
              return;
            }
            const policy = arg as InterruptPolicy;
            const result = await rpc<{ session: Session }>("session.interrupt", {
              session_id: sessionId,
              policy,
            });
            dispatch({ type: "session/upsert", session: result.session });
            setStatus(
              policy === "always"
                ? "interrupt: always"
                : policy === "focused"
                  ? "interrupt: focused (background panes wait)"
                  : "interrupt: never (no questions or approvals; runs until blocked)",
            );
            return;
          }
          case "voice":
            setError("voice: not available in the web client");
            return;
          case "projects":
            openPanel("picker", { mode: "projects" });
            return;
          case "rename": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            if (!arg) {
              setError("usage: /rename <name>");
              return;
            }
            setStatus(`renaming to ${arg}…`);
            const result = await rpc<{ session: Session }>("session.rename", {
              session_id: sessionId,
              name: arg,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            setStatus(`renamed to ${result.session.name}`);
            return;
          }
          case "diff": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            const staged = ["staged", "--staged", "cached"].includes(arg);
            if (arg && !staged) {
              setError("usage: /diff [staged]");
              return;
            }
            openPanel("picker", { mode: "diff", sessionId, staged });
            setStatus(staged ? "diff (staged): loading…" : "diff: loading…");
            return;
          }
          case "doctor":
            setStatus("running doctor…");
            openPanel("doctor");
            return;
          case "goal": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            let text: string | undefined;
            let status: string | undefined;
            let clear = false;
            if (!arg) {
              // no change
            } else if (arg === "clear" || arg === "off") clear = true;
            else if (arg === "pause" || arg === "paused") status = "paused";
            else if (arg === "resume" || arg === "active") status = "active";
            else {
              let trimmed = arg.trim();
              if (
                trimmed.length >= 2 &&
                (trimmed[0] === '"' || trimmed[0] === "'") &&
                trimmed[0] === trimmed[trimmed.length - 1]
              ) {
                trimmed = trimmed.slice(1, -1).trim();
              }
              text = trimmed;
            }
            setStatus("updating goal…");
            await rpc("session.goal", {
              session_id: sessionId,
              text,
              status,
              clear,
            });
            return;
          }
          case "loop": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            if (!arg || arg === "list") {
              setStatus("loading schedules…");
              openPanel("schedules", { sessionId });
              return;
            }
            if (arg === "stop" || arg === "clear") {
              await rpc("schedule.remove", {
                session_id: sessionId,
                kind: "loop",
              });
              return;
            }
            const hit = arg.match(/^(\S+)(?:\s+([\s\S]*))?$/);
            const interval = hit?.[1] ?? arg;
            const prompt = (hit?.[2] ?? "").trim();
            const seconds = parseDuration(interval);
            if (seconds === null) {
              setError(
                "usage: /loop <interval> <prompt> · e.g. /loop 10m check the build",
              );
              return;
            }
            if (!prompt) {
              setError("usage: /loop <interval> <prompt>");
              return;
            }
            setStatus(`starting a loop every ${interval}…`);
            await rpc("schedule.add", {
              session_id: sessionId,
              kind: "loop",
              prompt,
              interval_secs: seconds,
            });
            return;
          }
          case "schedule": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            if (!arg || arg === "list") {
              setStatus("loading schedules…");
              openPanel("schedules", { sessionId });
              return;
            }
            if (arg.startsWith("stop ")) {
              const id = arg.slice("stop ".length).trim();
              await rpc("schedule.remove", { id });
              return;
            }
            if (arg === "stop" || arg === "clear") {
              await rpc("schedule.remove", {
                session_id: sessionId,
                kind: "once",
              });
              return;
            }
            const hit = arg.match(/^(\S+)(?:\s+([\s\S]*))?$/);
            const when = hit?.[1] ?? arg;
            const prompt = (hit?.[2] ?? "").trim();
            const at = parseScheduleAt(when);
            if (at === null) {
              setError(
                "usage: /schedule <+duration|HH:MM> <prompt> · e.g. /schedule +30m run tests",
              );
              return;
            }
            if (!prompt) {
              setError("usage: /schedule <when> <prompt>");
              return;
            }
            setStatus(`scheduling for ${when}…`);
            await rpc("schedule.add", {
              session_id: sessionId,
              kind: "once",
              prompt,
              interval_secs: 0,
              at,
            });
            return;
          }
          case "perm":
          case "mode": {
            if (!sessionId) {
              setStatus("no session");
              return;
            }
            if (!arg) {
              openPanel("picker", { mode: "modes", sessionId });
              return;
            }
            if (!/^(chat|plan|build|auto|full)$/.test(arg)) {
              setError("usage: /perm chat | plan | build | auto | full");
              return;
            }
            const mode = arg as SessionMode;
            setStatus(`mode → ${MODE_LABELS[mode]}`);
            const result = await rpc<{ session: Session }>("session.mode", {
              session_id: sessionId,
              mode,
              temporary: false,
            });
            dispatch({ type: "session/upsert", session: result.session });
            return;
          }
          case "share": {
            if (!sessionId) {
              setStatus("share: no session");
              return;
            }
            if (!arg) {
              setStatus("share: creating link…");
              const result = await rpc<Record<string, any>>("share.create", {
                session_id: sessionId,
              });
              const url = result.url ?? result.share_url;
              if (typeof url === "string") {
                toast("success", `Share link: ${url}`);
                setStatus(`share: ${url}`);
              }
              return;
            }
            if (arg.toLowerCase() === "stop") {
              setStatus("share: revoking link…");
              await rpc("share.stop", { session_id: sessionId });
              setStatus("share: stopped");
              return;
            }
            setError("usage: /share [stop]");
            return;
          }
          case "fork": {
            if (!arg) {
              if (!sessionId) {
                setStatus("attach a session first");
                return;
              }
              openPanel("picker", { mode: "fork", sessionId });
              return;
            }
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            setStatus("forking…");
            const result = await rpc<{ session: Session }>("session.fork", {
              session_id: sessionId,
              at_seq: null,
              name: arg,
              worktree: false,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            await openSession(result.session.id, { focus: true });
            setStatus(`forked into ${result.session.name}`);
            return;
          }
          case "branch": {
            if (!sessionId) {
              setStatus("no session yet");
              return;
            }
            setStatus("branching…");
            const result = await rpc<{ session: Session }>("session.fork", {
              session_id: sessionId,
              at_seq: null,
              name: arg || undefined,
              worktree: true,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            await openSession(result.session.id, { focus: true });
            setStatus(
              `branched ${result.session.name} · original kept in sessions`,
            );
            return;
          }
          case "reset":
            return;
          case "help": {
            if (arg) openPanel("help", { query: arg });
            else openPanel("help");
            return;
          }
          case "exit":
          case "q":
          case "close": {
            if (name === "close") {
              if (sessionId && state.workspaces[state.activeCwd]) {
                await rpc("session.delete_if_empty", { session_id: sessionId }).catch(
                  () => undefined,
                );
              }
              if (sessionId) {
                dispatch({
                  type: "workspace/update",
                  cwd: state.activeCwd,
                  patch: {
                    sessions: (state.workspaces[state.activeCwd]?.sessions ?? []).filter(
                      (id) => id !== sessionId,
                    ),
                    dirty: true,
                  },
                });
              }
              return;
            }
            await logout();
            return;
          }
          case "quit":
            await logout();
            return;
          case "open":
            openPanel("browse", { purpose: "new", path: state.activeCwd || undefined });
            return;
          case "palette":
            dispatch({ type: "ui/patch", patch: { paletteOpen: !state.ui.paletteOpen } });
            return;
          case "toggle-rail":
          case "sidebar":
            dispatch({ type: "ui/patch", patch: { railOpen: !state.ui.railOpen } });
            setRailOpen(!state.ui.railOpen);
            return;
          case "terminal":
            if (state.ui.panel === "terminal") closePanel();
            else openPanel("terminal", { sessionId: sessionId ?? undefined });
            return;
          case "details":
            openPanel("details", { sessionId: sessionId ?? undefined });
            return;
          case "search":
            openPanel("search", {
              sessionId: sessionId ?? undefined,
              query: arg || state.ui.search,
            });
            return;
          case "import-session":
          case "import":
            openPanel("import", {});
            return;
          case "export": {
            if (!sessionId || !session) return;
            const result = await rpc<{ json: string }>("session.export", {
              session_id: sessionId,
            });
            const safe = session.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "eikasia-session";
            downloadText(`${safe}.json`, result.json);
            toast("success", "Thread exported");
            return;
          }
          case "git":
            if (state.ui.panel === "git") closePanel();
            else openPanel("git", { sessionId: sessionId ?? undefined });
            return;
          case "worktree":
            openPanel("worktree", { sessionId: sessionId ?? undefined });
            return;
          case "integrations":
            openPanel("integrations", { sessionId: sessionId ?? undefined });
            return;
          case "schedules":
            openPanel("schedules", { sessionId: sessionId ?? undefined });
            return;
          case "shares":
            openPanel("shares", { sessionId: sessionId ?? undefined });
            return;
          case "pairing":
          case "pair":
            openPanel("pairing");
            return;
          case "settings":
            openPanel("settings");
            return;
          case "theme": {
            const resolved =
              document.documentElement.dataset.theme === "light" ? "light" : "dark";
            setTheme(resolved === "dark" ? "light" : "dark");
            return;
          }
          case "text-larger":
            setFontSize(prefs.fontSize + 1);
            return;
          case "text-smaller":
            setFontSize(prefs.fontSize - 1);
            return;
          case "cycle-layout": {
            if (arg) {
              const wanted = normalizeLayoutName(arg);
              const config = state.config;
              const enabled =
                config?.layouts.enabled && config.layouts.enabled.length > 0
                  ? config.layouts.enabled
                  : [...DEFAULT_LAYOUTS];
              if (!enabled.includes(wanted)) {
                toast("warning", `Layout “${arg}” is not enabled in server config.`);
                return;
              }
              setLayout(wanted);
              toast("info", `Layout: ${wanted}`);
            } else {
              cycleLayout();
            }
            return;
          }
          default: {
            if (spec?.action) {
              if (!sessionId) {
                setStatus("no session yet");
                return;
              }
              setStatus(`/${spec.name}: running…`);
              const result = await rpc<Record<string, any>>("plugin.command.run", {
                session_id: sessionId,
                name: spec.name,
                arguments: arg,
              });
              await applyPluginCommandResult(sessionId, result as never);
              return;
            }
            if (spec?.template !== undefined) {
              const expanded = expandTemplate(spec.template, arg);
              if (!expanded.trim()) {
                setError(`/${spec.name} produced an empty prompt`);
                return;
              }
              if (!sessionId) {
                setStatus("no session yet");
                return;
              }
              if (spec.model) {
                const result = await rpc<{ session: Session }>("session.model", {
                  session_id: sessionId,
                  model: spec.model,
                });
                dispatch({ type: "session/upsert", session: result.session });
              }
              if (spec.agent) {
                const result = await rpc<{ session: Session }>("session.agent", {
                  session_id: sessionId,
                  agent: spec.agent,
                });
                dispatch({ type: "session/upsert", session: result.session });
              }
              const result = await sendPrompt(sessionId, expanded);
              if (result.queued) toast("info", "Prompt queued behind the running turn");
              return;
            }
            setError(`unknown command /${spec?.name ?? commandId} · /help lists them`);
          }
        }
      } catch (error) {
        notifyError(error, commandId);
      }
    },
    [
      applyPluginCommandResult,
      applyPluginUiActionResult,
      cancelTurn,
      catalog,
      closePanel,
      createSession,
      cycleLayout,
      dispatch,
      logout,
      notifyError,
      openPanel,
      openSession,
      prefs.fontSize,
      prefs.math,
      refreshPluginHealth,
      refreshSessions,
      reloadTranscript,
      resolveSession,
      rpc,
      sendPrompt,
      setError,
      setEditor,
      setFontSize,
      setLayout,
      setMath,
      setStatus,
      setTheme,
      showPluginPanel,
      getState,
      toast,
    ],
  );

  const runSlash = useCallback(
    async (text: string): Promise<boolean> => {
      const parsed = parseSlashInCatalog(catalog, text);
      if (parsed) {
        await runCommand(parsed.command.name, parsed.argument);
        return true;
      }
      const rest = text.trimStart();
      if (rest.startsWith("/") || rest.startsWith(":")) {
        const body = rest.slice(1);
        const match = body.match(/^(\S+)/);
        const typed = match?.[1] ?? "";
        if (!typed) {
          setError("unknown command / · /help lists them");
        } else {
          setError(`unknown command /${typed} · /help lists them`);
        }
        return true;
      }
      return false;
    },
    [catalog, runCommand, setError],
  );

  return {
    activeSession,
    activeSessionId: activeSession?.id ?? null,
    activeWorkspaceKey,
    catalog,
    runCommand,
    runSlash,
    openPanel,
    closePanel,
  };
}

export function resolvedWorkspaceLayout(state: RuntimeStateLike): {
  layout: string;
  enabled: string[];
} {
  const workspace = state.workspaces[state.activeCwd];
  const config = state.config;
  const enabled =
    config?.layouts.enabled && config.layouts.enabled.length > 0
      ? config.layouts.enabled
      : [...DEFAULT_LAYOUTS];
  const layout = resolveLayout(
    workspace?.layout ?? state.prefs?.defaultLayout ?? null,
    enabled,
    config?.layouts.default ?? enabled[0],
  );
  return { layout, enabled };
}

interface RuntimeStateLike {
  workspaces: Record<string, { layout: string | null }>;
  activeCwd: string;
  config: { layouts: { enabled: string[]; default: string } } | null;
  prefs?: { defaultLayout: string | null };
}

export type { GoalState, CommandDef };
export { TUI_ALIASES, commandLabel };
