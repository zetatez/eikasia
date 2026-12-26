import { useMemo } from "react";
import type { Session } from "../../../clients/ts/src/index.ts";
import { useCommandRunner, resolvedWorkspaceLayout } from "../commandRunner";
import { DEFAULT_LAYOUTS, LAYOUT_LABELS, layoutLabel } from "../layout/layoutNames";
import { useRuntime, workspaceKeyForSession } from "../state/runtime";

function baseName(path: string): string {
  if (!path) return "";
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

export function WorkspaceBar({
  sessions,
  focused,
}: {
  sessions: Session[];
  focused: Session | null;
}) {
  const { state, setLayout, cycleLayout, openSession, openPanel, createSession, rotatePane } = useRuntime();
  const { runCommand } = useCommandRunner();
  const { layout, enabled } = resolvedWorkspaceLayout(state);
  const cwd = state.activeCwd;
  const project = state.projects.find((item) => item.root === cwd);
  const title = project?.name || baseName(cwd) || "No workspace";

  const enabledList = useMemo(
    () => (enabled.length > 0 ? enabled : [...DEFAULT_LAYOUTS]),
    [enabled],
  );

  const addPane = async () => {
    const key = state.activeCwd;
    const options = state.sessions
      .filter(
        (session) =>
          !session.archived &&
          workspaceKeyForSession(session, state.projects) === key &&
          !sessions.some((open) => open.id === session.id),
      )
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 20);
    if (options.length === 0) {
      await runCommand("new");
      return;
    }
    openPanel("open-pane", { sessions: options.map((item) => item.id) });
  };

  return (
    <div className="workspace-bar">
      <div className="workspace-title">
        <span className="workspace-label">workspace</span>
        <strong title={cwd}>{title}</strong>
        {cwd ? <code className="workspace-path mono" title={cwd}>{cwd}</code> : null}
        {project ? <span className="badge badge-accent">{project.kind}</span> : null}
        {focused ? (
          <span className="muted small workspace-focused">
            · {focused.name} <span className="status-inline">{focused.status}</span>
          </span>
        ) : null}
      </div>
      <div className="workspace-actions">
        {sessions.length > 1 ? (
          <div className="row gap-sm">
            <button
              type="button"
              className="icon-button tiny"
              title="Rotate panes (Alt+←/→)"
              aria-label="Rotate panes backward"
              onClick={() => rotatePane(-1)}
            >
              ↺
            </button>
            <button
              type="button"
              className="icon-button tiny"
              title="Rotate panes (Alt+←/→)"
              aria-label="Rotate panes forward"
              onClick={() => rotatePane(1)}
            >
              ↻
            </button>
          </div>
        ) : null}
        <label className="layout-select-wrap" title="Layout (Space l cycles)">
          <span className="sr-only">Layout</span>
          <select
            className="layout-select"
            value={layout}
            onChange={(event) => setLayout(event.target.value)}
          >
            {enabledList.map((name) => (
              <option key={name} value={name}>{LAYOUT_LABELS[name] ?? name}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="ghost tiny-button"
          onClick={() => cycleLayout()}
          title="Cycle layout (Space l)"
        >
          {layoutLabel(layout)} ↻
        </button>
        {sessions.length > 0 ? (
          <button type="button" className="ghost tiny-button" onClick={() => void addPane()}>
            + pane
          </button>
        ) : null}
        <button
          type="button"
          className="ghost tiny-button"
          onClick={() => void runCommand("new")}
          title="New thread (Ctrl+N)"
        >
          + thread
        </button>
      </div>
    </div>
  );
}
