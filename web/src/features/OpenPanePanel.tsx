import { useEffect, useMemo, useState } from "react";
import { Panel, EmptyState } from "../components/Panel";
import { workspaceKeyForSession, useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";

function baseName(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

export function OpenPanePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, projects: s.projects, sessions: s.sessions, workspaces: s.workspaces }),
    shallowEqual,
  );
  const { closePanel, openSession, createSession, openPanel } = useRuntimeActions();
  const key = state.activeCwd;
  const openIds = new Set(state.workspaces[key]?.sessions ?? []);
  const sessions = useMemo(
    () =>
      state.sessions
        .filter(
          (session) =>
            !session.archived &&
            workspaceKeyForSession(session, state.projects) === key &&
            !openIds.has(session.id),
        )
        .sort((a, b) => b.updated_at - a.updated_at),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.sessions, state.projects, key, openIds.size],
  );
  const [query, setQuery] = useState("");
  const filtered = sessions.filter((session) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return (
      session.name.toLowerCase().includes(needle) ||
      session.cwd.toLowerCase().includes(needle) ||
      session.id.includes(needle)
    );
  });

  const pick = async (session: Session) => {
    // Adding a pane always makes it the focused pane, so the shared composer
    // immediately targets the newly opened thread.
    await openSession(session.id, { focus: true });
    closePanel();
  };

  const create = async () => {
    if (!key) return;
    const created = await createSession({ cwd: key });
    if (created) closePanel();
  };

  return (
    <Panel
      title="Open pane"
      subtitle={key ? `Threads in ${baseName(key)} — ${key}` : "Choose a workspace first"}
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button type="button" className="ghost" onClick={() => { closePanel(); openPanel("browse", { purpose: "new" }); }}>
            Browse folders…
          </button>
          <button type="button" className="primary" disabled={!key} onClick={() => void create()}>
            New thread here
          </button>
        </div>
      }
    >
      <input
        autoFocus
        className="search-input full"
        placeholder="Filter threads…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {filtered.length === 0 ? (
        <EmptyState
          title={sessions.length === 0 ? "Every workspace thread is already open" : "No matching threads"}
          body={sessions.length === 0 ? "Start a new thread in this workspace." : undefined}
        />
      ) : (
        <div className="list">
          {filtered.map((session) => (
            <button key={session.id} type="button" className="list-row search-hit" onClick={() => void pick(session)}>
              <span>
                <strong>{session.name}</strong>
                <span className="muted small block mono">{session.cwd}</span>
              </span>
              <span className="badge badge-neutral">{session.status}</span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}
