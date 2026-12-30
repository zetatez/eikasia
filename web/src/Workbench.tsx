import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Session } from "../../clients/ts/src/index.ts";
import { useCommandRunner, resolvedWorkspaceLayout } from "./commandRunner";
import { ConfirmHost, dismissConfirm, hasPendingConfirm } from "./components/confirm";
import { PanelHost } from "./components/PanelHost";
import { ToastHost } from "./components/ToastHost";
import { Composer } from "./composer/Composer";
import { useMediaQuery, useVisualViewportHeight } from "./layout/hooks";
import { PaneGrid } from "./panes/PaneGrid";
import { SessionRail } from "./panes/SessionRail";
import { TopbarMenu, WorkspaceControls, WorkspaceTitle } from "./panes/WorkspaceBar";
import {
  shallowEqual,
  useRuntimeActions,
  useRuntimeSelector,
  useRuntimeStateGetter,
} from "./state/runtime";
import { clampRailWidth } from "./state/prefs";
import { TranscriptIcon } from "./transcript/icons";
import {
  actionHint,
  actionLabel,
  chordFromEvent,
  formatChord,
  globalAction,
  isCharChord,
  isLeaderChord,
  isPlainChord,
  leaderAction,
  normalAction,
  resolveKeymap,
} from "./keymap";

const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((module) => ({ default: module.CommandPalette })),
);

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
    removePane,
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
      railOpen: appState.ui.railOpen,
      paletteOpen: appState.ui.paletteOpen,
    }),
    shallowEqual,
  );
  const getState = useRuntimeStateGetter();
  const { runCommand, activeSession } = useCommandRunner();
  const [leaderOpen, setLeaderOpen] = useState(false);

  const keymap = useMemo(() => resolveKeymap(state.config), [state.config]);
  const leaderHintEntries = useMemo(() => {
    const entries = new Map<string, string[]>();
    for (const binding of keymap.bindings) {
      if (!binding.leader) continue;
      const label = formatChord(binding.key);
      const keys = entries.get(binding.action) ?? [];
      if (!keys.includes(label)) keys.push(label);
      entries.set(binding.action, keys);
    }
    return [...entries.entries()].map(([action, keys]) => ({
      action,
      label: keys.join("/"),
    }));
  }, [keymap]);
  const paletteHint = actionHint(keymap, "palette");

  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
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
  const railOpen = state.railOpen;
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
    const hideLeader = () => {
      clearSpace();
      setLeaderOpen(false);
    };
    const currentFocused = () => {
      const current = getState();
      const workspace = current.workspaces[current.activeCwd];
      const id = workspace?.focused ?? null;
      return {
        current,
        workspace,
        session: id ? current.sessions.find((item) => item.id === id) ?? null : null,
      };
    };
    const cyclePane = (direction: 1 | -1) => {
      const { workspace } = currentFocused();
      if (!workspace || workspace.sessions.length < 2) return;
      const index = workspace.focused ? workspace.sessions.indexOf(workspace.focused) : 0;
      if (index < 0) return;
      const target =
        workspace.sessions[(index + direction + workspace.sessions.length) % workspace.sessions.length];
      if (target && target !== workspace.focused) focusPane(target);
    };
    const scrollFocused = (lines: number) => {
      const element =
        document.querySelector<HTMLElement>(".pane-session.focused .transcript") ??
        document.querySelector<HTMLElement>('.pane-session[data-focused="true"] .transcript');
      if (!element) return;
      element.scrollTop += lines * 32;
    };
    const runKeyAction = (action: string) => {
      const { current, workspace, session } = currentFocused();
      const sessionId = session?.id;
      const tab = /^tab_(\d+)$/.exec(action);
      if (tab) {
        const target = workspace?.sessions[Number(tab[1]) - 1];
        if (target) focusPane(target);
        return;
      }
      switch (action) {
        case "quit":
          void runCommandRef.current("quit");
          break;
        case "help":
          void runCommandRef.current("help");
          break;
        case "new_session":
          void runCommandRef.current("new");
          break;
        case "new_worktree":
          void runCommandRef.current("new-worktree");
          break;
        case "sessions":
          void runCommandRef.current("sessions");
          break;
        case "palette":
          if (current.ui.panel) closePanel();
          dispatch({
            type: "ui/patch",
            patch: { paletteOpen: !current.ui.paletteOpen },
          });
          break;
        case "files":
          void runCommandRef.current("files");
          break;
        case "grep":
          void runCommandRef.current("grep");
          break;
        case "stats":
          void runCommandRef.current("stats");
          break;
        case "models":
          void runCommandRef.current("model");
          break;
        case "git":
          openPanel("diff", { sessionId: sessionId ?? undefined });
          break;
        case "processes":
          void runCommandRef.current("processes");
          break;
        case "inbox":
        case "attention":
          void runCommandRef.current("approvals");
          break;
        case "fork":
          void runCommandRef.current("fork");
          break;
        case "abort":
          if (sessionId) void cancelTurn(sessionId);
          break;
        case "next_session":
        case "pane_next":
          cyclePane(1);
          break;
        case "prev_session":
        case "pane_prev":
          cyclePane(-1);
          break;
        case "scroll_down":
          scrollFocused(1);
          break;
        case "scroll_up":
          scrollFocused(-1);
          break;
        case "page_down":
          scrollFocused(10);
          break;
        case "page_up":
          scrollFocused(-10);
          break;
        case "timeline":
          void runCommandRef.current("timeline");
          break;
        case "todos":
          void runCommandRef.current("todos");
          break;
        case "undo":
          void runCommandRef.current("undo");
          break;
        case "redo":
          void runCommandRef.current("redo");
          break;
        case "close_pane":
          if (workspace && workspace.sessions.length > 1 && sessionId) removePane(sessionId);
          break;
        case "mode":
          void runCommandRef.current("perm");
          break;
        case "colorscheme":
          void runCommandRef.current("colorscheme");
          break;
        case "layout_rows":
          void runCommandRef.current("cycle-layout", "rows");
          break;
        case "layout_tabby":
          void runCommandRef.current("cycle-layout", "tabby");
          break;
        case "layout_fibonacci":
          void runCommandRef.current("cycle-layout", "fibonacci");
          break;
        case "layout_hacker":
          void runCommandRef.current("cycle-layout", "hacker");
          break;
        case "layout_cycle":
          void runCommandRef.current("cycle-layout");
          break;
        case "coordinators":
          void runCommandRef.current("project");
          break;
        case "git_changes":
          if (current.ui.panel === "diff") closePanel();
          else openPanel("diff", { sessionId: sessionId ?? undefined });
          break;
        case "cycle_mode":
        case "cycle_mode_back": {
          if (!session) break;
          const modes = ["chat", "plan", "build", "auto", "full"] as const;
          const found = modes.indexOf(session.mode as (typeof modes)[number]);
          const currentIndex = found < 0 ? 1 : found;
          const delta = action === "cycle_mode" ? 1 : -1;
          const next = modes[(currentIndex + delta + modes.length) % modes.length];
          void runCommandRef.current("perm", next);
          break;
        }
        case "cycle_reasoning": {
          const selection = session?.model ?? "";
          const hash = selection.lastIndexOf("#");
          const currentVariant = hash >= 0 && hash < selection.length - 1 ? selection.slice(hash + 1) : null;
          const next =
            currentVariant === "low"
              ? "medium"
              : currentVariant === "medium"
                ? "high"
                : currentVariant === "high" || currentVariant === "none"
                  ? "low"
                  : currentVariant === null
                    ? "high"
                    : "low";
          void runCommandRef.current("effort", next);
          break;
        }
        case "voice":
        case "voice_toggle":
          void runCommandRef.current("voice");
          break;
        default:
          break;
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const current = getState();
      const key = event.key;

      if (hasPendingConfirm()) {
        if (key === "Escape") {
          event.preventDefault();
          dismissConfirm();
        }
        hideLeader();
        return;
      }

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
        hideLeader();
        return;
      }

      const map = resolveKeymap(current.config);
      const chord = chordFromEvent(event);
      if (!chord) {
        hideLeader();
        return;
      }

      // Global shortcuts work from any focus, including the composer; overlays
      // still own their own keys (Esc above, panel/palette handlers below).
      const global = globalAction(map, chord);
      if (global) {
        event.preventDefault();
        hideLeader();
        runKeyAction(global);
        return;
      }

      // Modal panels and the palette own plain keys; only global actions pass.
      if (current.ui.panel || current.ui.paletteOpen) {
        hideLeader();
        return;
      }

      if (isTypingTarget(event.target)) {
        hideLeader();
        return;
      }

      if (isCharChord(chord, ":")) {
        event.preventDefault();
        if (current.ui.railOpen && narrow) toggleRail(false);
        if (current.ui.panel) closePanel();
        dispatch({ type: "ui/patch", patch: { paletteOpen: true } });
        return;
      }

      if (pendingSpace) {
        event.preventDefault();
        const action = leaderAction(map, chord);
        hideLeader();
        if (action) runKeyAction(action);
        return;
      }

      if (isLeaderChord(map, chord)) {
        // Leave Space alone when a button is focused so it still activates it.
        if (isPlainChord(chord) && isButtonLike(event.target) && isCharChord(chord, " ")) {
          return;
        }
        event.preventDefault();
        pendingSpace = true;
        setLeaderOpen(true);
        spaceTimer = setTimeout(() => {
          pendingSpace = false;
          spaceTimer = undefined;
          setLeaderOpen(false);
        }, 1500);
        return;
      }

      const normal = normalAction(map, chord);
      if (normal) {
        event.preventDefault();
        hideLeader();
        runKeyAction(normal);
        return;
      }

      if (isCharChord(chord, "i")) {
        event.preventDefault();
        window.dispatchEvent(new Event("eikasia:focus-composer"));
        return;
      }
      if (isCharChord(chord, "?")) {
        event.preventDefault();
        void runCommandRef.current("help");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearSpace();
    };
  }, [cancelTurn, closePanel, dispatch, focusPane, getState, keymap, narrow, openPanel, removePane, toggleRail]);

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
              title="Toggle sidebar"
              onClick={() => toggleRail(!railOpen)}
            >
              <TranscriptIcon name="menu" size={15} />
            </button>
            {focusedSession ? (
              <button
                type="button"
                className="topbar-title"
                title={`${focusedSession.name} — thread details`}
                onClick={() => openPanel("details", { sessionId: focusedSession.id })}
              >
                <span
                  className={`conn-dot tone-${state.connection === "open" ? "ok" : state.connection === "reconnecting" ? "warn" : "neutral"}`}
                  aria-hidden="true"
                />
                <span className="topbar-title-text">{focusedSession.name}</span>
              </button>
            ) : (
              <div className="topbar-title" title={`eikasia workbench · connection ${state.connection}`}>
                <span
                  className={`conn-dot tone-${state.connection === "open" ? "ok" : state.connection === "reconnecting" ? "warn" : "neutral"}`}
                  aria-hidden="true"
                />
                <span className="topbar-title-text">eikasia workbench</span>
              </div>
            )}
            <WorkspaceTitle />
          </div>
          <div className="topbar-actions">
            {state.activeCwd ? <WorkspaceControls /> : null}
            <button
              type="button"
              className="primary tiny-button palette-button"
              aria-label="Commands"
              title={paletteHint ? `Command palette (${paletteHint} or :)` : "Command palette (:)"}
              onClick={() => dispatch({ type: "ui/patch", patch: { paletteOpen: true } })}
            >
              <span aria-hidden="true">⌘</span>
              <span className="topbar-label">Commands</span>
            </button>
            <TopbarMenu sessions={openSessions} focusedId={focusedId} />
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
      {leaderOpen ? (
        <div className="leader-hint" role="status" aria-live="polite">
          <span className="leader-hint-key">{formatChord(keymap.leader)}</span>
          <span className="leader-hint-keys">
            {leaderHintEntries.map((entry, index) => (
              <span key={entry.action}>
                {index > 0 ? " · " : ""}
                {entry.label} {actionLabel(entry.action).toLowerCase()}
              </span>
            ))}
          </span>
        </div>
      ) : null}
      <PanelHost />
      <ConfirmHost />
      {state.paletteOpen ? (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      ) : null}
      <ToastHost />
    </div>
  );
}
