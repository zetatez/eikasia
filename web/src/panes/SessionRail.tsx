import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../../../clients/ts/src/index.ts";
import { useCommandRunner } from "../commandRunner";
import { useRuntime, workspaceKeyForSession } from "../state/runtime";
import { sessionStatus } from "./status";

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

const ICONS = {
  plus: "M8 3v10 M3 8h10",
  folder: "M2 4.2h4l1.2 1.4H14v6.2H2z",
  branch:
    "M4.5 4.5v7 M4.5 3a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M4.5 11a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M11.5 3a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M11.5 6v1.5a3 3 0 0 1-3 3H4.5",
  archive: "M2 3h12v2.5H2z M3 5.5v7.5h10V5.5 M6.3 8h3.4",
  sun: "M8 5.2a2.8 2.8 0 1 0 0 5.6a2.8 2.8 0 1 0 0-5.6 M8 1.5v1.5 M8 13v1.5 M1.5 8H3 M13 8h1.5 M3.4 3.4l1 1 M11.6 11.6l1 1 M12.6 3.4l-1 1 M4.4 11.6l-1 1",
  moon: "M12.5 9.5A5 5 0 0 1 6.5 3.5A5 5 0 1 0 12.5 9.5Z",
  gear: "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5 M8 1.5v2 M8 12.5v2 M1.5 8h2 M12.5 8h2 M3.4 3.4l1.4 1.4 M11.2 11.2l1.4 1.4 M12.6 3.4l-1.4 1.4 M4.8 11.2l-1.4 1.4",
  logout: "M6 2.5H3v11h3 M6.5 8h7 M10.5 5l3 3-3 3",
} as const;

type IconName = keyof typeof ICONS;

function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="rail-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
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

export function SessionRail() {
  const {
    state,
    dispatch,
    rpc,
    prefs,
    setTheme,
    openSession,
    createSession,
    refreshSessions,
    openPanel,
    closePanel,
    toast,
    notifyError,
    logout,
  } = useRuntime();
  const { runCommand } = useCommandRunner();
  const [query, setQuery] = useState("");
  // Workspaces start collapsed; expanding one is a per-view choice, not persisted.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const railOpen = state.ui.railOpen;
  const searching = query.trim().length > 0;

  const activeWorkspace = state.workspaces[state.activeCwd];
  const openIds = new Set(activeWorkspace?.sessions ?? []);

  const groups = useMemo(() => {
    const map = new Map<string, SessionGroup>();
    const needle = query.trim().toLowerCase();
    const visible = state.sessions.filter((session) => state.includeArchived || !session.archived);
    for (const session of visible) {
      if (needle) {
        const haystack = `${session.name}\n${session.cwd}\n${session.id}\n${session.project_id ?? ""}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      const key = workspaceKeyForSession(session, state.projects);
      const project = state.projects.find((item) => item.root === key);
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
    if (!needle && state.activeCwd && !map.has(state.activeCwd)) {
      const project = state.projects.find((item) => item.root === state.activeCwd);
      map.set(state.activeCwd, {
        key: state.activeCwd,
        name: project?.name || baseName(state.activeCwd),
        kind: project?.kind || "directory",
        root: state.activeCwd,
        sessions: [],
        isProject: Boolean(project),
      });
    }
    const list = [...map.values()];
    for (const group of list) {
      group.sessions.sort((a, b) => b.updated_at - a.updated_at);
    }
    list.sort((a, b) => {
      if (a.key === state.activeCwd) return -1;
      if (b.key === state.activeCwd) return 1;
      const aLatest = a.sessions[0]?.updated_at ?? 0;
      const bLatest = b.sessions[0]?.updated_at ?? 0;
      return bLatest - aLatest;
    });
    return list;
  }, [state.sessions, state.projects, state.includeArchived, state.activeCwd, query]);

  const archivedCount = state.sessions.filter((session) => session.archived).length;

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
  // filtering and return to the collapsed default when the query is cleared.
  const wasSearching = useRef(false);
  useEffect(() => {
    if (searching === wasSearching.current) return;
    wasSearching.current = searching;
    setExpanded(searching ? new Set(groups.map((group) => group.key)) : new Set());
  }, [searching, groups]);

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
    if (!window.confirm(`Delete thread “${session.name}” permanently?`)) return;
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
    await openSession(session.id);
    if (typeof window !== "undefined" && window.innerWidth < 960) {
      dispatch({ type: "ui/patch", patch: { railOpen: false } });
    }
  };

  return (
    <>
      {railOpen ? (
        <div
          className="rail-backdrop"
          aria-hidden="true"
          onMouseDown={() => dispatch({ type: "ui/patch", patch: { railOpen: false } })}
        />
      ) : null}
      <aside className={`session-rail ${railOpen ? "open" : "closed"}`} aria-label="Threads and workspaces">
        <header className="rail-header">
          <div className="brand">
            <span className="brand-mark small" aria-hidden="true">e</span>
            <strong>eikasia</strong>
          </div>
          <div className="row gap-sm align-center">
            <span
              className={`conn-dot tone-${state.connection === "open" ? "ok" : state.connection === "reconnecting" ? "warn" : "neutral"}`}
              title={`connection: ${state.connection}`}
            />
            <button
              type="button"
              className="icon-button tiny"
              aria-label="Hide sidebar"
              title="Hide sidebar (Ctrl+B)"
              onClick={() => dispatch({ type: "ui/patch", patch: { railOpen: false } })}
            >
              ⇤
            </button>
          </div>
        </header>

        <div className="rail-tools">
          <input
            ref={searchRef}
            id="rail-search"
            className="search-input full"
            placeholder="Search threads and workspaces…"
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
          <button
            type="button"
            className="icon-button rail-tool-button"
            aria-label="New thread"
            title="New thread (Ctrl+N)"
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
            const activeGroup = group.key === state.activeCwd;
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
                    <span className="caret" aria-hidden="true">{isCollapsed ? "▸" : "▾"}</span>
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
                    className="icon-button tiny"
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
                      const transcript = state.transcripts[session.id];
                      const status = sessionStatus(session, transcript);
                      const waiting =
                        (transcript?.pendingApprovals.length ?? 0) +
                        (transcript?.pendingInputs.length ?? 0);
                      const isFocused = state.activeCwd === group.key && activeWorkspace?.focused === session.id;
                      const inPane = state.activeCwd === group.key && openIds.has(session.id);
                      return (
                        <div
                          key={session.id}
                          className={`rail-session ${isFocused ? "active" : ""} ${inPane ? "in-pane" : ""} ${session.archived ? "archived" : ""}`}
                        >
                          <button
                            type="button"
                            className="rail-session-main"
                            onClick={() => void openFromRail(session)}
                            title={`${session.name}\n${session.cwd}`}
                            aria-current={isFocused ? "true" : undefined}
                          >
                            <span className={`status-dot tone-${status.tone} ${status.busy ? "pulse" : ""}`} aria-hidden="true" />
                            <span className="rail-session-text">
                              <span className="rail-session-name">{session.name}</span>
                              {session.model ? (
                                <span className="rail-session-meta muted tiny mono">{session.model}</span>
                              ) : null}
                            </span>
                            {waiting > 0 ? <span className="badge badge-warn">{waiting}</span> : null}
                            {session.archived ? <span className="badge badge-neutral">archived</span> : null}
                            {inPane && !isFocused ? <span className="pane-mark" title="Open in pane">▣</span> : null}
                          </button>
                          <details className="row-menu">
                            <summary className="icon-button tiny" aria-label={`Actions for ${session.name}`} title="Thread actions">
                              ⋯
                            </summary>
                            <div className="row-menu-pop" role="menu">
                              <button type="button" role="menuitem" onClick={(event) => { closeDetails(event.currentTarget); void openFromRail(session); }}>
                                Open / focus
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { closeDetails(event.currentTarget); openPanel("details", { sessionId: session.id }); }}>
                                Details
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { closeDetails(event.currentTarget); openPanel("rename", { sessionId: session.id }); }}>
                                Rename…
                              </button>
                              <button type="button" role="menuitem" onClick={(event) => { closeDetails(event.currentTarget); openPanel("picker", { mode: "fork", sessionId: session.id }); }}>
                                Fork…
                              </button>
                              <button type="button" role="menuitem" disabled={busy !== null} onClick={(event) => { closeDetails(event.currentTarget); void exportSession(session); }}>
                                Export JSON
                              </button>
                              <button type="button" role="menuitem" disabled={busy !== null} onClick={(event) => { closeDetails(event.currentTarget); void toggleArchive(session); }}>
                                {session.archived ? "Restore" : "Archive"}
                              </button>
                              <hr />
                              <button type="button" role="menuitem" className="danger-text" disabled={busy !== null} onClick={(event) => { closeDetails(event.currentTarget); void deleteSession(session); }}>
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
              <Icon name={prefs.theme === "dark" ? "sun" : "moon"} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Show archived"
              aria-pressed={state.includeArchived}
              title={
                state.includeArchived
                  ? `Hide archived (${archivedCount})`
                  : `Show archived (${archivedCount})`
              }
              onClick={() =>
                dispatch({ type: "sessions/archived", include: !state.includeArchived })
              }
            >
              <Icon name="archive" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Settings"
              onClick={() => openPanel("settings")}
              title="Settings (Ctrl+,)"
            >
              <Icon name="gear" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Sign out"
              onClick={() => void logout()}
              title="Sign out"
            >
              <Icon name="logout" />
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}
