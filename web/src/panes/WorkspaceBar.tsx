import { useMemo } from "react";
import type { Session } from "../../../clients/ts/src/index.ts";
import { useCommandRunner, resolvedWorkspaceLayout } from "../commandRunner";
import { DEFAULT_LAYOUTS, LAYOUT_LABELS } from "../layout/layoutNames";
import {
  shallowEqual,
  useRuntimeActions,
  useRuntimeSelector,
  workspaceKeyForSession,
} from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";

function baseName(path: string): string {
  if (!path) return "";
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/** Workspace name and project kind, shown inline in the top bar; the full path is the tooltip. */
export function WorkspaceTitle() {
  const { activeCwd, projects } = useRuntimeSelector(
    (state) => ({ activeCwd: state.activeCwd, projects: state.projects }),
    shallowEqual,
  );
  const cwd = activeCwd;
  if (!cwd) return null;
  const project = projects.find((item) => item.root === cwd);
  const title = project?.name || baseName(cwd) || "No workspace";
  return (
    <span className="workspace-title" title={cwd}>
      <span className="workspace-name">{title}</span>
      {project ? <span className="badge badge-accent">{project.kind}</span> : null}
    </span>
  );
}

/** Layout, pane and thread controls that used to live on the second workspace row. */
export function WorkspaceControls({ sessions }: { sessions: Session[] }) {
  const { setLayout, openPanel, rotatePane } = useRuntimeActions();
  const { activeCwd, sessions: allSessions, projects, workspaces, config } = useRuntimeSelector(
    (state) => ({
      activeCwd: state.activeCwd,
      sessions: state.sessions,
      projects: state.projects,
      workspaces: state.workspaces,
      config: state.config,
    }),
    shallowEqual,
  );
  const { runCommand } = useCommandRunner();
  const { layout, enabled } = resolvedWorkspaceLayout({ activeCwd, workspaces, config });
  const cwd = activeCwd;

  const enabledList = useMemo(
    () => (enabled.length > 0 ? enabled : [...DEFAULT_LAYOUTS]),
    [enabled],
  );

  const addPane = async () => {
    const options = allSessions
      .filter(
        (session) =>
          !session.archived &&
          workspaceKeyForSession(session, projects) === cwd &&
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
    <div className="workspace-actions">
      {sessions.length > 1 ? (
        <>
          <button
            type="button"
            className="icon-button tiny workspace-rotate"
            title="Rotate panes backward (Alt+←)"
            aria-label="Rotate panes backward"
            onClick={() => rotatePane(-1)}
          >
            <TranscriptIcon name="rotate-left" size={13} />
          </button>
          <button
            type="button"
            className="icon-button tiny workspace-rotate"
            title="Rotate panes forward (Alt+→)"
            aria-label="Rotate panes forward"
            onClick={() => rotatePane(1)}
          >
            <TranscriptIcon name="rotate-right" size={13} />
          </button>
        </>
      ) : null}
      <label className="layout-select-wrap" title="Layout (Space l cycles)">
        <span className="sr-only">Layout</span>
        <select
          className="layout-select"
          aria-label="Layout"
          value={layout}
          onChange={(event) => setLayout(event.target.value)}
        >
          {enabledList.map((name) => (
            <option key={name} value={name}>{LAYOUT_LABELS[name] ?? name}</option>
          ))}
        </select>
      </label>
      {sessions.length > 0 ? (
        <button
          type="button"
          className="ghost tiny-button workspace-add-pane"
          title="Add a pane"
          onClick={() => void addPane()}
        >
          + pane
        </button>
      ) : null}
      <button
        type="button"
        className="ghost tiny-button workspace-new-thread"
        onClick={() => void runCommand("new")}
        title="New thread (Ctrl+N)"
      >
        + thread
      </button>
    </div>
  );
}
