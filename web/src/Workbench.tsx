import { useCallback, useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { Session } from "../../clients/ts/src/index.ts";
import { useCommandRunner, resolvedWorkspaceLayout } from "./commandRunner";
import { CommandPalette } from "./components/CommandPalette";
import { PanelHost } from "./components/PanelHost";
import { ToastHost } from "./components/ToastHost";
import { Composer } from "./composer/Composer";
import { useMediaQuery, useVisualViewportHeight } from "./layout/hooks";
import { PaneGrid } from "./panes/PaneGrid";
import { SessionRail } from "./panes/SessionRail";
import { WorkspaceControls, WorkspaceTitle } from "./panes/WorkspaceBar";
import {
  shallowEqual,
  useRuntimeActions,
  useRuntimeSelector,
} from "./state/runtime";
import { clampRailWidth } from "./state/prefs";
import { TranscriptIcon } from "./transcript/icons";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function isButtonLike(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("button, a, summary, [role='button'], [role='tab']"));
}

export function Workbench() {
  useVisualViewportHeight();
  const {
    dispatch,
    prefs,
    setRailOpen,
    cancelTurn,
    focusPane,
    rotatePane,
    openPanel,
    closePanel,
  } = useRuntimeActions();
  const state = useRuntimeSelector(
    (appState) => ({
      workspaces: appState.workspaces,
      activeCwd: appState.activeCwd,
      sessions: appState.sessions,
      error: appState.error,
      connection: appState.connection,
      config: appState.config,
      ui: appState.ui,
    }),
    shallowEqual,
  );
  const { runCommand, activeSession } = useCommandRunner();

  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeRef = useRef(activeSession);
  activeRef.current = activeSession;

  const workspace = state.workspaces[state.activeCwd];
  const openSessions = useMemo(
    () =>
      (workspace?.sessions ?? [])
        .map((id) => state.sessions.find((session) => session.id === id))
        .filter((session): session is Session => Boolean(session)),
    [state.sessions, workspace],
  );
  const focusedId =
    workspace?.focused && openSessions.some((session) => session.id === workspace.focused)
      ? workspace.focused
      : openSessions[0]?.id ?? null;
  const focusedSession = openSessions.find((session) => session.id === focusedId) ?? null;
  const { layout } = resolvedWorkspaceLayout(state);
  const narrow = useMediaQuery("(max-width: 959px)");
  const railOpen = state.ui.railOpen;
  // Persist a manual toggle so the next visit restores it (first visit is closed).
  const toggleRail = useCallback(
    (open: boolean) => {
      dispatch({ type: "ui/patch", patch: { railOpen: open } });
      setRailOpen(open);
    },
    [dispatch, setRailOpen],
  );
  const railWidth = prefs.railWidth === null ? undefined : `${clampRailWidth(prefs.railWidth)}px`;
  const onPaneFocus = useCallback((id: string) => focusPane(id), [focusPane]);
  const onPaneNew = useCallback(() => {
    void runCommandRef.current("new");
  }, []);
  const onPaneBrowse = useCallback(() => openPanel("browse", { purpose: "new" }), [openPanel]);

  useEffect(() => {
    // The top status row is gone; keep failures visible by surfacing them as
    // toasts (the same channel RPC errors already use) and clearing the slot.
    if (!state.error) return;
    dispatch({ type: "toast/push", kind: "error", message: state.error });
    dispatch({ type: "error/set", error: null });
  }, [dispatch, state.error]);

  useEffect(() => {
    let pendingSpace = false;
    let spaceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearSpace = () => {
      pendingSpace = false;
      if (spaceTimer) clearTimeout(spaceTimer);
      spaceTimer = undefined;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const current = stateRef.current;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;
      const lower = key.toLowerCase();

      if (key === "Escape") {
        if (current.ui.paletteOpen) {
          event.preventDefault();
          dispatch({ type: "ui/patch", patch: { paletteOpen: false } });
        } else if (current.ui.panel) {
          event.preventDefault();
          closePanel();
        } else if (current.ui.railOpen && (narrow || isTypingTarget(event.target))) {
          event.preventDefault();
          toggleRail(false);
        }
        clearSpace();
        return;
      }

      // While typing or inside modal panels/palette, leave plain keys alone
      // except for the global shortcuts that the app promises.
      if (current.ui.panel && !mod && key !== "F1") return;
      if (current.ui.paletteOpen && !mod && key !== "F1") return;

      if (key === "F1") {
        event.preventDefault();
        void runCommandRef.current("help");
        return;
      }

      if (mod && !event.altKey) {
        if (lower === "n") {
          event.preventDefault();
          void runCommandRef.current("new");
          return;
        }
        if (lower === "p") {
          event.preventDefault();
          if (current.ui.panel) closePanel();
          dispatch({ type: "ui/patch", patch: { paletteOpen: !current.ui.paletteOpen } });
          return;
        }
        if (lower === "b") {
          event.preventDefault();
          if (event.shiftKey) {
            toggleRail(!current.ui.railOpen);
          } else if (narrow) {
            toggleRail(!current.ui.railOpen);
          } else if (!current.ui.railOpen) {
            dispatch({ type: "ui/patch", patch: { paletteOpen: false } });
            toggleRail(true);
            setTimeout(() => window.dispatchEvent(new Event("eikasia:focus-rail")), 40);
          } else {
            window.dispatchEvent(new Event("eikasia:focus-rail"));
          }
          return;
        }
        if (lower === "/") {
          event.preventDefault();
          openPanel("picker", { mode: "models", sessionId: activeRef.current?.id });
          return;
        }
        if (lower === ".") {
          event.preventDefault();
          const session = activeRef.current;
          if (session) void cancelTurn(session.id);
          return;
        }
        if (lower === "i") {
          event.preventDefault();
          openPanel("details", { sessionId: activeRef.current?.id });
          return;
        }
        if (lower === "f") {
          event.preventDefault();
          openPanel("search", { sessionId: activeRef.current?.id });
          return;
        }
        if (key === "`" || event.code === "Backquote") {
          event.preventDefault();
          void runCommandRef.current("terminal");
          return;
        }
        if (lower === ",") {
          event.preventDefault();
          openPanel("settings");
          return;
        }
        return;
      }

      if (isTypingTarget(event.target)) {
        clearSpace();
        return;
      }

      if (event.altKey && !mod) {
        if (/^[1-9]$/.test(key)) {
          const ws = current.workspaces[current.activeCwd];
          const target = ws?.sessions[Number(key) - 1];
          if (target) {
            event.preventDefault();
            focusPane(target);
          }
          return;
        }
        if (key === "ArrowLeft") {
          event.preventDefault();
          rotatePane(-1);
          return;
        }
        if (key === "ArrowRight") {
          event.preventDefault();
          rotatePane(1);
          return;
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (pendingSpace) {
        event.preventDefault();
        clearSpace();
        if (lower === "l") void runCommandRef.current("cycle-layout");
        else if (lower === "n") void runCommandRef.current("new");
        else if (lower === "p") {
          dispatch({ type: "ui/patch", patch: { paletteOpen: !stateRef.current.ui.paletteOpen } });
        } else if (lower === "t") void runCommandRef.current("terminal");
        else if (lower === "?") void runCommandRef.current("help");
        return;
      }

      if (key === " " && !isButtonLike(event.target)) {
        pendingSpace = true;
        spaceTimer = setTimeout(() => {
          pendingSpace = false;
        }, 1200);
        return;
      }

      if (key === "?") {
        event.preventDefault();
        void runCommandRef.current("help");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearSpace();
    };
  }, [cancelTurn, closePanel, dispatch, focusPane, openPanel, rotatePane, narrow, toggleRail]);

  return (
    <div
      className={`app-shell ${railOpen ? "rail-open" : "rail-closed"}`}
      style={railWidth ? ({ "--rail-width": railWidth } as CSSProperties) : undefined}
    >
      <SessionRail />
      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-button rail-toggle"
              aria-label={railOpen ? "Hide sidebar" : "Show sidebar"}
              title="Toggle sidebar (Ctrl+B)"
              onClick={() => toggleRail(!railOpen)}
            >
              <TranscriptIcon name="menu" size={15} />
            </button>
            <div className="topbar-title">
              <span className={`conn-dot tone-${state.connection === "open" ? "ok" : state.connection === "reconnecting" ? "warn" : "neutral"}`} aria-hidden="true" />
              <span className="topbar-title-text">{focusedSession ? focusedSession.name : "eikasia workbench"}</span>
            </div>
            <WorkspaceTitle />
          </div>
          {state.activeCwd ? (
            <div className="topbar-workspace">
              <WorkspaceControls sessions={openSessions} />
            </div>
          ) : null}
          <div className="topbar-actions">
            <button
              type="button"
              className="ghost tiny-button optional"
              title="Context ledger (/context)"
              onClick={() => openPanel("context", { sessionId: focusedSession?.id })}
            >
              Context
            </button>
            <button
              type="button"
              className="ghost tiny-button optional"
              title="Workspace diff (/diff)"
              onClick={() => openPanel("diff", { sessionId: focusedSession?.id })}
            >
              Diff
            </button>
            <button
              type="button"
              className="ghost tiny-button"
              aria-label="Terminal"
              title="Terminal panel (Ctrl+`)"
              onClick={() => void runCommand("terminal")}
            >
              <span className="mono" aria-hidden="true">&gt;_</span>
              <span className="topbar-label">Terminal</span>
            </button>
            <button
              type="button"
              className="primary tiny-button palette-button"
              aria-label="Commands"
              title="Command palette (Ctrl+P)"
              onClick={() => dispatch({ type: "ui/patch", patch: { paletteOpen: true } })}
            >
              <span className="topbar-label">⌘ Commands</span>
            </button>
            <button
              type="button"
              className="icon-button"
              title="Help (F1)"
              aria-label="Help"
              onClick={() => openPanel("help")}
            >
              ?
            </button>
          </div>
        </header>

        {state.connection === "reconnecting" || state.connection === "connecting" ? (
          <div className="connection-banner" role="status">
            <span className="spinner tiny" aria-hidden="true" />
            {state.connection === "connecting" ? "Connecting to eikasiad…" : "Connection lost — reconnecting and filling missed events…"}
          </div>
        ) : null}

        <main className="workspace-main">
          <PaneGrid
            sessions={openSessions}
            focusedId={focusedId}
            layout={layout}
            onFocus={onPaneFocus}
            onNew={onPaneNew}
            onBrowse={onPaneBrowse}
          />
        </main>
        {focusedSession ? <Composer session={focusedSession} /> : null}
      </div>
      <PanelHost />
      <CommandPalette />
      <ToastHost />
    </div>
  );
}
