import { useCallback, useMemo } from "react";
import type { InterruptPolicy, Session, SessionMode } from "../../clients/ts/src/index.ts";
import { parseSlash } from "./commands";
import { normalizeLayoutName } from "./layout/geometry";
import { DEFAULT_LAYOUTS, resolveLayout } from "./layout/layoutNames";
import { useRuntime, workspaceKeyForSession } from "./state/runtime";
import type { GoalState } from "./state/store";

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

export function useCommandRunner() {
  const runtime = useRuntime();
  const {
    state,
    dispatch,
    prefs,
    setTheme,
    setFontSize,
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
    openPanel,
    closePanel,
  } = runtime;

  const activeSession = useMemo(() => {
    const workspace = state.workspaces[state.activeCwd];
    const id = workspace?.focused ?? null;
    return state.sessions.find((session) => session.id === id) ?? null;
  }, [state.activeCwd, state.sessions, state.workspaces]);

  const resolveSession = useCallback((): Session | null => activeSession, [activeSession]);

  const runCommand = useCallback(
    async (commandId: string, argument?: string | null): Promise<void> => {
      const arg = (argument ?? "").trim();
      const session = resolveSession();
      const sessionId = session?.id;
      const requireSession = (): string | null => {
        if (!sessionId) {
          toast("warning", "Focus a thread first.");
          return null;
        }
        return sessionId;
      };
      try {
        switch (commandId) {
          case "new": {
            if (state.activeCwd) {
              const created = await createSession({ cwd: state.activeCwd });
              if (created) toast("success", `Started ${created.name}`);
            } else {
              openPanel("browse", { purpose: "new" });
            }
            return;
          }
          case "sessions":
          case "toggle-rail":
            dispatch({ type: "ui/patch", patch: { railOpen: !state.ui.railOpen } });
            return;
          case "open":
            openPanel("browse", { purpose: "new", path: state.activeCwd || undefined });
            return;
          case "palette":
            dispatch({ type: "ui/patch", patch: { paletteOpen: !state.ui.paletteOpen } });
            return;
          case "model":
            if (arg && sessionId) {
              const result = await rpc<{ session: Session }>("session.model", {
                session_id: sessionId,
                model: arg,
              });
              dispatch({ type: "session/upsert", session: result.session });
              toast("success", `Model: ${result.session.model ?? "daemon default"}`);
            } else {
              openPanel("models", { sessionId: sessionId ?? undefined });
            }
            return;
          case "mode":
            if (arg) {
              if (!/^(chat|plan|build|auto|full)$/.test(arg)) {
                toast("warning", "Mode must be chat, plan, build, auto or full.");
                return;
              }
              const sid = requireSession();
              if (!sid) return;
              const result = await rpc<{ session: Session }>("session.mode", {
                session_id: sid,
                mode: arg as SessionMode,
              });
              dispatch({ type: "session/upsert", session: result.session });
              toast("success", `Mode: ${result.session.mode}`);
            } else {
              openPanel("mode", { sessionId: sessionId ?? undefined });
            }
            return;
          case "interrupt":
            if (arg) {
              if (!/^(always|focused|never)$/.test(arg)) {
                toast("warning", "Interrupt policy must be always, focused or never.");
                return;
              }
              const sid = requireSession();
              if (!sid) return;
              const result = await rpc<{ session: Session }>("session.interrupt", {
                session_id: sid,
                policy: arg as InterruptPolicy,
              });
              dispatch({ type: "session/upsert", session: result.session });
              toast("success", `Interrupt policy: ${result.session.interrupt}`);
            } else {
              openPanel("interrupt", { sessionId: sessionId ?? undefined });
            }
            return;
          case "abort":
            if (sessionId) await cancelTurn(sessionId);
            return;
          case "context":
            openPanel("context", { sessionId: sessionId ?? undefined });
            return;
          case "details":
            openPanel("details", { sessionId: sessionId ?? undefined });
            return;
          case "diff":
            openPanel("diff", { sessionId: sessionId ?? undefined });
            return;
          case "search":
            openPanel("search", {
              sessionId: sessionId ?? undefined,
              query: arg || state.ui.search,
            });
            return;
          case "undo":
          case "redo": {
            const sid = requireSession();
            if (!sid) return;
            const result = await rpc<{ changed?: number; files_restored?: number; files_removed?: number }>(
              commandId === "undo" ? "session.undo" : "session.redo",
              { session_id: sid },
            );
            toast(
              "success",
              `${commandId === "undo" ? "Undid" : "Redid"} ${result.changed ?? 0} events` +
                (result.files_restored || result.files_removed
                  ? ` · ${result.files_restored ?? 0} restored, ${result.files_removed ?? 0} removed`
                  : ""),
            );
            await reloadTranscript(sid);
            return;
          }
          case "compact": {
            const sid = requireSession();
            if (!sid) return;
            const result = await rpc<{ accepted?: boolean; merged?: boolean }>("context.compact", {
              session_id: sid,
              generate: true,
            });
            toast("success", result.merged ? "Compaction merged into the running one" : "Compaction started");
            return;
          }
          case "clear": {
            const sid = requireSession();
            if (!sid) return;
            if (!window.confirm("Clear the entire context and stored history for this thread?")) return;
            await rpc("context.clear", { session_id: sid });
            toast("success", "Context cleared");
            await reloadTranscript(sid);
            return;
          }
          case "rename": {
            const sid = requireSession();
            if (!sid) return;
            if (!arg) {
              openPanel("rename", { sessionId: sid });
              return;
            }
            const result = await rpc<{ session: Session }>("session.rename", {
              session_id: sid,
              name: arg,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            toast("success", `Renamed to ${result.session.name}`);
            return;
          }
          case "cwd": {
            const sid = requireSession();
            if (!sid) return;
            if (!arg) {
              openPanel("browse", { purpose: "cd", sessionId: sid, path: session?.cwd });
              return;
            }
            const result = await rpc<{ session: Session }>("session.cd", {
              session_id: sid,
              path: arg,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            toast("success", `Working directory: ${result.session.cwd}`);
            return;
          }
          case "archive": {
            const sid = requireSession();
            if (!sid || !session) return;
            const result = await rpc<{ session: Session }>("session.archive", {
              session_id: sid,
              archived: !session.archived,
            });
            dispatch({ type: "session/upsert", session: result.session });
            await refreshSessions();
            toast("success", result.session.archived ? "Thread archived" : "Thread restored");
            return;
          }
          case "delete": {
            const sid = requireSession();
            if (!sid || !session) return;
            if (!window.confirm(`Delete thread “${session.name}” permanently?`)) return;
            await rpc("session.delete", { session_id: sid });
            dispatch({ type: "session/remove", sessionId: sid });
            await refreshSessions();
            toast("success", "Thread deleted");
            return;
          }
          case "fork": {
            const sid = requireSession();
            if (sid) openPanel("fork", { sessionId: sid, name: arg || undefined });
            return;
          }
          case "import-session":
            openPanel("import", {});
            return;
          case "export": {
            const sid = requireSession();
            if (!sid || !session) return;
            const result = await rpc<{ json: string }>("session.export", { session_id: sid });
            const safe = session.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "eikasia-session";
            downloadText(`${safe}.json`, result.json);
            toast("success", "Thread exported");
            return;
          }
          case "terminal":
            if (state.ui.panel === "terminal") closePanel();
            else openPanel("terminal", { sessionId: sessionId ?? undefined });
            return;
          case "worktree":
            openPanel("worktree", { sessionId: sessionId ?? undefined });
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
          case "help":
            openPanel("help");
            return;
          case "quit":
            await logout();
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
          case "projects":
            openPanel("projects");
            return;
          case "tasks":
            openPanel("tasks", { projectId: session?.project_id ?? undefined });
            return;
          case "schedules":
            openPanel("schedules", { sessionId: sessionId ?? undefined });
            return;
          case "integrations":
            openPanel("integrations", { sessionId: sessionId ?? undefined });
            return;
          case "shares":
            openPanel("shares", { sessionId: sessionId ?? undefined });
            return;
          case "pairing":
            openPanel("pairing");
            return;
          case "mcp":
            openPanel("mcp");
            return;
          case "plugins":
            openPanel("plugins");
            return;
          case "stats":
            openPanel("stats");
            return;
          case "doctor":
            openPanel("doctor");
            return;
          default:
            toast("warning", `Unknown command: ${commandId}`);
        }
      } catch (error) {
        notifyError(error, commandId);
      }
    },
    [
      activeSession,
      cancelTurn,
      closePanel,
      createSession,
      cycleLayout,
      dispatch,
      logout,
      notifyError,
      openPanel,
      prefs.fontSize,
      refreshSessions,
      reloadTranscript,
      resolveSession,
      rpc,
      setFontSize,
      setLayout,
      setTheme,
      state.activeCwd,
      state.config,
      state.ui.panel,
      state.ui.search,
      toast,
    ],
  );

  const runSlash = useCallback(
    async (text: string): Promise<boolean> => {
      const parsed = parseSlash(text);
      if (!parsed) return false;
      await runCommand(parsed.command.id, parsed.argument);
      return true;
    },
    [runCommand],
  );

  return {
    activeSession,
    activeSessionId: activeSession?.id ?? null,
    activeWorkspaceKey: activeSession
      ? workspaceKeyForSession(activeSession, state.projects)
      : state.activeCwd,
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

export type { GoalState };
