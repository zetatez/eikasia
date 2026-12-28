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

        <div className="rail-actions">
          <button
            type="button"
            className="primary new-thread-button"
            onClick={() => void runCommand("new")}
            title="New thread (Ctrl+N)"
          >
            <span aria-hidden="true">＋</span> New thread
          </button>
          <button
            type="button"
            className="ghost"
            title="Browse folders and open a project"
            aria-label="Browse folders"
            onClick={() => openPanel("browse", { purpose: "new" })}
          >
            📁
          </button>
        </div>
        <div className="rail-search">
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
                    {group.isProject ? <span className="badge badge-neutral">{group.kind}</span> : null}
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
                    ＋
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
          <label className="checkbox-row tiny">
            <input
              type="checkbox"
              checked={state.includeArchived}
              onChange={(event) => dispatch({ type: "sessions/archived", include: event.target.checked })}
            />
            <span>Show archived ({archivedCount})</span>
          </label>
          <div className="rail-footer-row">
            <button
              type="button"
              className="ghost tiny-button"
              onClick={() => setTheme(prefs.theme === "dark" ? "light" : "dark")}
              title="Toggle theme"
            >
              {prefs.theme === "dark" ? "☀ Light" : "☾ Dark"}
            </button>
            <button
              type="button"
              className="ghost tiny-button"
              onClick={() => openPanel("settings")}
              title="Settings (Ctrl+,)"
            >
              Settings
            </button>
            <button
              type="button"
              className="ghost tiny-button"
              onClick={() => void logout()}
              title="Sign out"
            >
              Sign out
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}
