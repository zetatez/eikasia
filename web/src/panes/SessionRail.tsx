import { confirmAction } from "../components/confirm";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Session } from "../../../clients/ts/src/index.ts";
import { resolvedWorkspaceLayout, useCommandRunner } from "../commandRunner";
import { actionHint, resolveKeymap } from "../keymap";
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MIN_WIDTH,
  clampRailWidth,
  railMaxWidth,
} from "../state/prefs";
import {
  shallowEqual,
  useRuntimeActions,
  useRuntimeStateGetter,
  useRuntimeSelector,
  workspaceKeyForSession,
} from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";
import { sessionStatus, type StatusTone } from "./status";

interface SessionGroup {
  key: string;
  name: string;
  kind: string;
  root: string;
  sessions: Session[];
  isProject: boolean;
}

function baseName(path: string): string {
  if (!path) return "Workspace";
  const trimmed = path.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed || "/";
}

/** Cached lowercased search haystack per session object. Sessions are
 * immutable in the store, so an upsert produces a fresh object and a fresh
 * entry while unchanged rows skip the per-keystroke toLowerCase work. */
const sessionHaystacks = new WeakMap<Session, string>();

function sessionHaystack(session: Session): string {
  const cached = sessionHaystacks.get(session);
  if (cached !== undefined) return cached;
  const haystack = `${session.name}\n${session.cwd}\n${session.id}\n${session.project_id ?? ""}`.toLowerCase();
  sessionHaystacks.set(session, haystack);
  return haystack;
}

const ICONS = {
  plus: "M12 5v14 M5 12h14",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14 M16 16l4.5 4.5",
  sidebar: "M4 4h16v16H4z M9 4v16 M15 9l-3 3 3 3",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  branch: "M6 3v12 M18 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6 M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6 M18 9a9 9 0 0 1-9 9",
  archive: "M3 4h18v4H3z M5 8v11h14V8 M10 12h4",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M19.1 4.9l-1.4 1.4 M6.3 17.7l-1.4 1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  gear: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9",
} as const;

type IconName = keyof typeof ICONS;

function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="rail-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

function downloadSessionJson(name: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "eikasia-session"}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function closeDetails(target: EventTarget | null) {
  const element = target instanceof Element ? target.closest("details") : null;
  element?.removeAttribute("open");
}

interface RailSessionStatus {
  tone: StatusTone;
  busy: boolean;
  waiting: number;
  statusText: string;
}

function sameStatusMap(
  a: Record<string, RailSessionStatus>,
  b: Record<string, RailSessionStatus>,
): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const left = a[key];
    const right = b[key];
    if (left === right) continue;
    if (!left || !right) return false;
    if (
      left.tone !== right.tone ||
      left.busy !== right.busy ||
      left.waiting !== right.waiting ||
      left.statusText !== right.statusText
    ) {
      return false;
    }
  }
  return true;
}

export function SessionRail() {
  const {
    dispatch,
    rpc,
    prefs,
    setTheme,
    setRailOpen,
    setRailWidth,
    openSession,
    removePane,
    createSession,
    refreshSessions,
    openPanel,
    closePanel,
    toast,
    notifyError,
    logout,
  } = useRuntimeActions();
  const {
    activeCwd,
    connection,
    config,
    includeArchived,
    projects,
    sessions: allSessions,
    workspaces,
    railOpen: railOpenState,
  } = useRuntimeSelector(
    (state) => ({
      activeCwd: state.activeCwd,
      connection: state.connection,
      config: state.config,
      includeArchived: state.includeArchived,
      projects: state.projects,
      sessions: state.sessions,
      workspaces: state.workspaces,
      railOpen: state.ui.railOpen,
    }),
    shallowEqual,
  );
  // Derive only the fields the rail renders: a streamed delta that leaves
  // tone/busy/waiting unchanged must not re-render the sidebar.
  const sessionStatuses = useRuntimeSelector((state) => {
    const statuses: Record<string, RailSessionStatus> = {};
    for (const session of state.sessions) {
      const transcript = state.transcripts[session.id];
      const status = sessionStatus(session, transcript);
      statuses[session.id] = {
        tone: status.tone,
        busy: status.busy,
        statusText: status.statusText,
        waiting:
          (transcript?.pendingApprovals.length ?? 0) +
          (transcript?.pendingInputs.length ?? 0),
      };
    }
    return statuses;
  }, sameStatusMap);
  const { runCommand } = useCommandRunner();
  const getRuntimeState = useRuntimeStateGetter();
  const keymap = useMemo(() => resolveKeymap(config), [config]);
  const newThreadShortcut = actionHint(keymap, "new_session");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [, bumpPromotion] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  // Pending workspace promotions started from an async openSession; applied on
  // the next render once the store reflects the opened workspace.
  const pendingPromotionsRef = useRef<Map<string, string>>(new Map());
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const railOpen = railOpenState;
  const railWidth = clampRailWidth(prefs.railWidth ?? RAIL_DEFAULT_WIDTH);
  const searching = query.trim().length > 0;

  const closeRail = () => {
    dispatch({ type: "ui/patch", patch: { railOpen: false } });
    setRailOpen(false);
  };

  const applyRailWidth = (width: number) => {
    const shell = asideRef.current?.closest(".app-shell") as HTMLElement | null;
    shell?.style.setProperty("--rail-width", `${width}px`);
  };

  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add("rail-resizing");
    return () => document.body.classList.remove("rail-resizing");
  }, [dragging]);

  const onResizerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (typeof window !== "undefined" && window.innerWidth < 960) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const box = asideRef.current?.getBoundingClientRect().width ?? 0;
    const startWidth = box > 0 ? box : railWidth;
    const clamped = clampRailWidth(startWidth);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      width: clamped,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
  };

  const onResizerPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = clampRailWidth(drag.startWidth + (event.clientX - drag.startX));
    if (next === drag.width) return;
    drag.width = next;
    applyRailWidth(next);
  };

  const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // The capture may already be gone if the pointer was cancelled.
    }
    setDragging(false);
    // Persist once per gesture rather than on every pointermove.
    setRailWidth(drag.width);
  };

  const onResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 12;
    let next: number;
    if (event.key === "ArrowLeft") next = clampRailWidth(railWidth - step);
    else if (event.key === "ArrowRight") next = clampRailWidth(railWidth + step);
    else if (event.key === "Home") next = RAIL_MIN_WIDTH;
    else if (event.key === "End") next = railMaxWidth();
    else return;
    event.preventDefault();
    applyRailWidth(next);
    setRailWidth(next);
  };

  const resetRailWidth = () => {
    const shell = asideRef.current?.closest(".app-shell") as HTMLElement | null;
    shell?.style.removeProperty("--rail-width");
    setRailWidth(null);
  };

  const activeWorkspace = workspaces[activeCwd];
  const openIds = new Set(activeWorkspace?.sessions ?? []);
  const focusedSessionId = activeWorkspace?.focused ?? null;
  const focusedSession = focusedSessionId
    ? allSessions.find((session) => session.id === focusedSessionId)
    : undefined;
  const focusedGroupKey = focusedSession
    ? workspaceKeyForSession(focusedSession, projects)
    : null;
  // Only the focused session's project opens by default; manual toggles are
  // per-view and not persisted.
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    focusedGroupKey ? new Set([focusedGroupKey]) : new Set(),
  );

  const needle = query.trim().toLowerCase();
  // Query filtering is separate from grouping/sorting: typing only re-filters
  // through cached haystacks (O(n) substring checks, no toLowerCase), and the
  // group/sort pass is skipped while the filtered list is unchanged.
  const visibleSessions = useMemo(() => {
    return allSessions.filter((session) => {
      if (!includeArchived && session.archived) return false;
      if (needle && !sessionHaystack(session).includes(needle)) return false;
      return true;
    });
  }, [allSessions, includeArchived, needle]);

  const groups = useMemo(() => {
    const map = new Map<string, SessionGroup>();
    for (const session of visibleSessions) {
      const key = workspaceKeyForSession(session, projects);
      const project = projects.find((item) => item.root === key);
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          name: project?.name || baseName(key),
          kind: project?.kind || "directory",
          root: key,
          sessions: [],
          isProject: Boolean(project),
        };
        map.set(key, group);
      }
      group.sessions.push(session);
    }
    if (!needle && activeCwd && !map.has(activeCwd)) {
      const project = projects.find((item) => item.root === activeCwd);
      map.set(activeCwd, {
        key: activeCwd,
        name: project?.name || baseName(activeCwd),
        kind: project?.kind || "directory",
        root: activeCwd,
        sessions: [],
        isProject: Boolean(project),
      });
    }
    const list = [...map.values()];
    for (const group of list) {
      group.sessions.sort((a, b) => b.updated_at - a.updated_at);
    }
    list.sort((a, b) => {
      if (a.key === activeCwd) return -1;
      if (b.key === activeCwd) return 1;
      const aLatest = a.sessions[0]?.updated_at ?? 0;
      const bLatest = b.sessions[0]?.updated_at ?? 0;
      return bLatest - aLatest;
    });
    return list;
  }, [visibleSessions, projects, activeCwd, needle]);

  const archivedCount = useMemo(
    () => allSessions.reduce((count, session) => count + (session.archived ? 1 : 0), 0),
    [allSessions],
  );

  // Focus the rail search when the sidebar command runs on a wide screen.
  useEffect(() => {
    if (!railOpen) return;
    const handler = () => searchRef.current?.focus();
    window.addEventListener("eikasia:focus-rail", handler);
    return () => window.removeEventListener("eikasia:focus-rail", handler);
  }, [railOpen]);

  const toggleGroup = (key: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // A search must surface its matches, so expand the matching groups while
  // filtering and return to the focused-project rule when the query is cleared.
  const wasSearching = useRef(false);
  const searchingRef = useRef(searching);
  searchingRef.current = searching;
  useEffect(() => {
    if (searching === wasSearching.current) return;
    wasSearching.current = searching;
    setExpanded(
      searching
        ? new Set(groups.map((group) => group.key))
        : focusedGroupKey
          ? new Set([focusedGroupKey])
          : new Set(),
    );
  }, [searching, groups, focusedGroupKey]);

  // Only the focused session's project is expanded by default. Reconcile when
  // focus changes (or project data for it arrives later); manual toggles and
  // streaming refreshes keep the same identity and are left alone.
  const focusKey =
    focusedGroupKey && focusedSessionId ? `${focusedGroupKey}\0${focusedSessionId}` : null;
  const lastFocusKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastFocusKeyRef.current === focusKey) return;
    lastFocusKeyRef.current = focusKey;
    // While searching, the search effect owns the expanded set.
    if (searchingRef.current) return;
    setExpanded((previous) => {
      if (!focusedGroupKey) return previous.size === 0 ? previous : new Set();
      if (previous.size === 1 && previous.has(focusedGroupKey)) return previous;
      return new Set([focusedGroupKey]);
    });
  }, [focusKey, focusedGroupKey]);

  const newThreadIn = async (cwd: string) => {
    if (!cwd) {
      openPanel("browse", { purpose: "new" });
      return;
    }
    setBusy(`new:${cwd}`);
    try {
      const created = await createSession({ cwd });
      if (created) {
        toast("success", `Started ${created.name}`);
        if (typeof window !== "undefined" && window.innerWidth < 960) {
          dispatch({ type: "ui/patch", patch: { railOpen: false } });
        }
      }
    } finally {
      setBusy(null);
    }
  };

  const exportSession = async (session: Session) => {
    setBusy(`export:${session.id}`);
    try {
      const result = await rpc<{ json: string }>("session.export", { session_id: session.id });
      downloadSessionJson(session.name, result.json);
      toast("success", "Thread exported");
    } catch (err) {
      notifyError(err, "export thread");
    } finally {
      setBusy(null);
    }
  };

  const toggleArchive = async (session: Session) => {
    setBusy(`archive:${session.id}`);
    try {
      const result = await rpc<{ session: Session }>("session.archive", {
        session_id: session.id,
        archived: !session.archived,
      });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      toast("success", result.session.archived ? "Thread archived" : "Thread restored");
    } catch (err) {
      notifyError(err, session.archived ? "restore thread" : "archive thread");
    } finally {
      setBusy(null);
    }
  };

  const deleteSession = async (session: Session) => {
    if (!(await confirmAction({ message: `Delete thread “${session.name}” permanently?` }))) return;
    setBusy(`delete:${session.id}`);
    try {
      await rpc("session.delete", { session_id: session.id });
      dispatch({ type: "session/remove", sessionId: session.id });
      await refreshSessions();
      toast("success", "Thread deleted");
    } catch (err) {
      notifyError(err, "delete thread");
    } finally {
      setBusy(null);
    }
  };

  const openFromRail = async (session: Session) => {
    await openSession(session.id, { focus: true });
    if (typeof window !== "undefined" && window.innerWidth < 960) {
      closeRail();
    }
  };

  // Promotions are only used by the Hacker layout: opening a row moves its
  // pane to the front of workspace.sessions and persists the order.
  const promotePane = (key: string, sessionId: string): boolean => {
    const workspace = getRuntimeState().workspaces[key];
    const sessions = workspace?.sessions ?? [];
    if (!workspace || !sessions.includes(sessionId)) return false;
    const promoted = [sessionId, ...sessions.filter((id) => id !== sessionId)];
    const changedOrder =
      promoted.length !== sessions.length ||
      promoted.some((id, index) => id !== sessions[index]);
    if (changedOrder || workspace.focused !== sessionId) {
      dispatch({
        type: "workspace/update",
        cwd: key,
        patch: { sessions: promoted, focused: sessionId, dirty: true },
      });
    }
    return true;
  };

  useEffect(() => {
    for (const [key, sessionId] of pendingPromotionsRef.current) {
      if (promotePane(key, sessionId)) pendingPromotionsRef.current.delete(key);
    }
  });

  const closeNarrowRail = () => {
    if (typeof window !== "undefined" && window.innerWidth < 960) {
      closeRail();
    }
  };

  const openRowFromRail = async (session: Session) => {
    const state = getRuntimeState();
    const key = workspaceKeyForSession(session, state.projects);
    const { layout } = resolvedWorkspaceLayout({
      activeCwd: key,
      workspaces: state.workspaces,
      config: state.config,
      prefs,
    });
    await openSession(session.id, { focus: true });
    if (layout === "hacker") {
      pendingPromotionsRef.current.set(key, session.id);
      // Trigger a render so the effect can promote against the post-open store
      // state, even if openSession flushed before this continuation ran.
      bumpPromotion((value) => value + 1);
    }
    closeNarrowRail();
  };

  // Row clicks toggle: an open row closes its pane; a closed row (or one in a
  // non-active workspace) opens and focuses. Ordinary layouts keep the
  // existing session order; only Hacker reorders the opened pane to the front.
  const toggleFromRail = (session: Session) => {
    const current = getRuntimeState();
    const key = workspaceKeyForSession(session, current.projects);
    const workspace = current.workspaces[key];
    const isActive = key === current.activeCwd;
    const open = workspace?.sessions.includes(session.id) ?? false;
    if (isActive && open) {
      removePane(session.id);
      closeNarrowRail();
      return;
    }
    void openRowFromRail(session);
  };

  return (
    <>
      {railOpen ? (
        <div
          className="rail-backdrop"
          aria-hidden="true"
          onMouseDown={closeRail}
        />
      ) : null}
      <aside
        ref={asideRef}
        className={`session-rail ${railOpen ? "open" : "closed"}`}
        aria-label="Threads and workspaces"
        aria-hidden={!railOpen}
      >
        <header className="rail-header">
          <div className="brand">
            <span className="brand-mark small" aria-hidden="true">e</span>
            <strong>eikasia</strong>
          </div>
          <div className="row gap-sm align-center">
            <span
              className={`conn-dot tone-${connection === "open" ? "ok" : connection === "reconnecting" ? "warn" : "neutral"}`}
              title={`connection: ${connection}`}
            />
            <button
              type="button"
              className="icon-button tiny"
              aria-label="Hide sidebar"
              title="Hide sidebar"
              onClick={closeRail}
            >
              <Icon name="sidebar" size={14} />
            </button>
          </div>
        </header>

        <div className="rail-tools">
          <div className="rail-search-field">
            <span className="rail-search-icon" aria-hidden="true">
              <Icon name="search" size={13} />
            </span>
            <input
              ref={searchRef}
              id="rail-search"
              placeholder="Search…"
              title="Search threads and workspaces…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("");
                  event.currentTarget.blur();
                }
              }}
              aria-label="Search threads"
            />
          </div>
          <button
            type="button"
            className="icon-button rail-tool-button"
            aria-label="New thread"
            title={
              newThreadShortcut ? `New thread (${newThreadShortcut})` : "New thread"
            }
            onClick={() => void runCommand("new")}
          >
            <Icon name="plus" />
          </button>
          <button
            type="button"
            className="icon-button rail-tool-button"
            aria-label="Browse folders"
            title="Browse folders and open a project"
            onClick={() => openPanel("browse", { purpose: "new" })}
          >
            <Icon name="folder" />
          </button>
        </div>

        <div className="rail-scroll">
          {groups.length === 0 ? (
            <p className="muted small rail-empty">
              {query.trim() ? "No threads match the search." : "No workspaces yet. Open a folder to get started."}
            </p>
          ) : null}
          {groups.map((group) => {
            const isCollapsed = !expanded.has(group.key);
            const activeGroup = group.key === activeCwd;
            return (
              <section key={group.key} className={`rail-group ${activeGroup ? "active" : ""}`}>
                <header className="rail-group-head">
                  <button
                    type="button"
                    className="rail-group-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleGroup(group.key)}
                    title={group.root}
                  >
                    <span className={`caret ${isCollapsed ? "" : "open"}`} aria-hidden="true">
                      <TranscriptIcon name="chevron-right" size={12} />
                    </span>
                    <span className="rail-group-name">{group.name}</span>
                    <span
                      className={`rail-kind ${group.isProject ? "kind-project" : "kind-dir"}`}
                      role="img"
                      aria-label={group.kind}
                      title={group.kind}
                    >
                      <Icon name={group.isProject ? "branch" : "folder"} />
                    </span>
                    <span className="rail-group-count muted tiny">{group.sessions.length}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-button tiny rail-group-add"
                    title={`New thread in ${group.name}`}
                    aria-label={`New thread in ${group.name}`}
                    disabled={busy !== null}
                    onClick={() => void newThreadIn(group.key)}
                  >
                    <Icon name="plus" />
                  </button>
                </header>
                {!isCollapsed ? (
                  <div className="rail-group-list">
                    {group.sessions.length === 0 ? (
                      <button
                        type="button"
                        className="rail-empty-session"
                        onClick={() => void newThreadIn(group.key)}
                      >
                        Start a thread in this folder…
                      </button>
                    ) : null}
                    {group.sessions.map((session) => {
                      const status = sessionStatuses[session.id] ?? {
                        tone: "neutral" as StatusTone,
                        busy: false,
                        waiting: 0,
                        statusText: "Unknown",
                      };
                      const shape = status.busy ? "filled" : status.tone === "error" ? "filled" : status.tone === "ok" ? "hollow" : "dot";
                      const waiting = status.waiting;
                      const isFocused = activeCwd === group.key && activeWorkspace?.focused === session.id;
                      const inPane = activeCwd === group.key && openIds.has(session.id);
                      const rowLabel = inPane ? "Close" : "Open";
                      return (
                        <div
                          key={session.id}
                          className={`rail-session ${isFocused ? "active" : ""} ${inPane ? "in-pane" : ""} ${session.archived ? "archived" : ""}`}
                        >
                          <button
                            type="button"
                            className="rail-session-main"
                            onClick={() => toggleFromRail(session)}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              toggleFromRail(session);
                            }}
                            aria-label={`${rowLabel} session ${session.name}`}
                            title={`${rowLabel} session ${session.name}\n${session.cwd}`}
                            aria-pressed={inPane}
                            aria-current={isFocused ? "true" : undefined}
                          >
                            <span
                              className={`status-dot tone-${status.tone} ${status.busy ? "pulse" : ""}`}
                              data-shape={shape}
                              data-status={status.busy ? "busy" : status.tone === "error" ? "error" : status.tone === "ok" ? "done" : "idle"}
                              role="img"
                              aria-label={`${status.statusText} session`}
                              title={status.statusText}
                            />
                            <span className="rail-session-text">
                              <span className="rail-session-name" title={session.name}>{session.name}</span>
                            </span>
                            {waiting > 0 ? <span className="badge badge-warn">{waiting}</span> : null}
                            {session.archived ? <span className="badge badge-neutral">archived</span> : null}
                            {inPane && !isFocused ? (
                              <span
                                className="pane-mark"
                                title="Open in pane"
                                aria-hidden="true"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <TranscriptIcon name="pane" size={12} />
                              </span>
                            ) : null}
                          </button>
                          <details className="row-menu">
                            <summary className="icon-button tiny" aria-label={`Actions for ${session.name}`} title="Thread actions">
                              ⋯
                            </summary>
                            <div className="row-menu-pop" role="menu">
                              <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); void openFromRail(session); }}>
                                Open / focus
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); openPanel("details", { sessionId: session.id }); }}>
                                Details
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); openPanel("rename", { sessionId: session.id }); }}>
                                Rename…
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); openPanel("picker", { mode: "fork", sessionId: session.id }); }}>
                                Fork…
                              </button>
                              <button type="button" role="menuitem" disabled={busy !== null} onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); void exportSession(session); }}>
                                Export JSON
                              </button>
                              <button type="button" role="menuitem" disabled={busy !== null} onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); void toggleArchive(session); }}>
                                {session.archived ? "Restore" : "Archive"}
                              </button>
                              <hr />
                              <button type="button" role="menuitem" className="danger-text" disabled={busy !== null} onClick={(event) => { event.stopPropagation(); closeDetails(event.currentTarget); void deleteSession(session); }}>
                                Delete…
                              </button>
                            </div>
                          </details>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>

        <footer className="rail-footer">
          <div className="rail-footer-row">
            <button
              type="button"
              className="icon-button"
              aria-label="Toggle theme"
              onClick={() => setTheme(prefs.theme === "dark" ? "light" : "dark")}
              title="Toggle theme"
            >
              <Icon name={prefs.theme === "dark" ? "sun" : "moon"} size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Show archived"
              aria-pressed={includeArchived}
              title={
                includeArchived
                  ? `Hide archived (${archivedCount})`
                  : `Show archived (${archivedCount})`
              }
              onClick={() =>
                dispatch({ type: "sessions/archived", include: !includeArchived })
              }
            >
              <Icon name="archive" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Settings"
              onClick={() => openPanel("settings")}
              title="Settings"
            >
              <Icon name="gear" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Sign out"
              onClick={() => void logout()}
              title="Sign out"
            >
              <Icon name="logout" size={16} />
            </button>
          </div>
        </footer>
        {railOpen ? (
          <div
            className={`rail-resizer ${dragging ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuemin={RAIL_MIN_WIDTH}
            aria-valuemax={railMaxWidth()}
            aria-valuenow={Math.round(railWidth)}
            tabIndex={0}
            title="Drag to resize · double-click to reset"
            onPointerDown={onResizerPointerDown}
            onPointerMove={onResizerPointerMove}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onKeyDown={onResizerKeyDown}
            onDoubleClick={resetRailWidth}
          />
        ) : null}
      </aside>
    </>
  );
}
