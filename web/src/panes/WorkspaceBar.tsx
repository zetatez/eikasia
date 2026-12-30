import { useEffect, useRef } from "react";
import type { Session } from "../../../clients/ts/src/index.ts";
import { useCommandRunner, resolvedWorkspaceLayout } from "../commandRunner";
import { LAYOUT_LABELS } from "../layout/layoutNames";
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

function closeMenu(target: EventTarget | null) {
  const element = target instanceof Element ? target.closest("details") : null;
  element?.removeAttribute("open");
}

/** Workspace name and project kind, shown inline in the top bar; the full path is the tooltip. */
export function WorkspaceTitle() {
  const { openPanel } = useRuntimeActions();
  const { activeCwd, projects } = useRuntimeSelector(
    (state) => ({ activeCwd: state.activeCwd, projects: state.projects }),
    shallowEqual,
  );
  const cwd = activeCwd;
  if (!cwd) return null;
  const project = projects.find((item) => item.root === cwd);
  const title = project?.name || baseName(cwd) || "No workspace";
  return (
    <button
      type="button"
      className="workspace-title"
      title={cwd}
      aria-label={`Switch workspace (${title})`}
      onClick={() => openPanel("projects")}
    >
      <span className="workspace-name">{title}</span>
      {project ? <span className="badge badge-accent">{project.kind}</span> : null}
    </button>
  );
}

/** Compact layout cycle control. Every other workspace action lives in the ⋯ menu or command palette. */
export function WorkspaceControls() {
  const { cycleLayout } = useRuntimeActions();
  const { activeCwd, workspaces, config } = useRuntimeSelector(
    (state) => ({
      activeCwd: state.activeCwd,
      workspaces: state.workspaces,
      config: state.config,
    }),
    shallowEqual,
  );
  const { layout } = resolvedWorkspaceLayout({ activeCwd, workspaces, config });
  const label = LAYOUT_LABELS[layout] ?? layout;
  return (
    <button
      type="button"
      className="icon-button tiny topbar-layout"
      aria-label={`Cycle layout (${label})`}
      title={`Layout: ${label} — click or Space l to cycle`}
      onClick={() => cycleLayout()}
    >
      <TranscriptIcon name="stack" size={14} />
      <span className="topbar-label">{label}</span>
    </button>
  );
}

/** Overflow menu for secondary top-bar actions, keeping the header minimal. */
export function TopbarMenu({
  sessions,
  focusedId,
}: {
  sessions: Session[];
  focusedId: string | null;
}) {
  const { openPanel, rotatePane } = useRuntimeActions();
  const { activeCwd, sessions: allSessions, projects } = useRuntimeSelector(
    (state) => ({
      activeCwd: state.activeCwd,
      sessions: state.sessions,
      projects: state.projects,
    }),
    shallowEqual,
  );
  const { runCommand } = useCommandRunner();
  const menuRef = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.open) return;
      if (event.target instanceof Node && menu.contains(event.target)) return;
      menu.removeAttribute("open");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menu.open) return;
      event.preventDefault();
      event.stopPropagation();
      menu.removeAttribute("open");
      menu.querySelector<HTMLElement>("summary")?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const addPane = async () => {
    const options = allSessions
      .filter(
        (session) =>
          !session.archived &&
          workspaceKeyForSession(session, projects) === activeCwd &&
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

  const item = (
    label: string,
    keys: string | undefined,
    action: () => void,
    options: { disabled?: boolean; dividerBefore?: boolean } = {},
  ) => (
    <>
      {options.dividerBefore ? <hr /> : null}
      <button
        key={label}
        type="button"
        role="menuitem"
        disabled={options.disabled}
        onClick={(event) => {
          closeMenu(event.currentTarget);
          action();
        }}
      >
        <span>{label}</span>
        {keys ? <kbd>{keys}</kbd> : null}
      </button>
    </>
  );

  return (
    <details className="row-menu topbar-menu" ref={menuRef}>
      <summary className="icon-button tiny" aria-label="More actions" title="More actions">
        ⋯
      </summary>
      <div className="row-menu-pop topbar-menu-pop" role="menu">
        {item("New thread", "Ctrl+N", () => void runCommand("new"))}
        {item("New worktree", "Space W", () => void runCommand("new-worktree"), {
          disabled: !focusedId,
        })}
        {item("Add pane", "", () => void addPane())}
        {sessions.length > 1
          ? item("Rotate panes", "Alt+←/→", () => rotatePane(1))
          : null}
        {item("Terminal", "Ctrl+`", () => void runCommand("terminal"), { dividerBefore: true })}
        {item("Search transcript", "Ctrl+F", () => void runCommand("search"))}
        {item("Context ledger", "", () => {
          openPanel("context", { sessionId: focusedId ?? undefined });
        })}
        {item("Workspace diff", "Space g", () =>
          openPanel("diff", { sessionId: focusedId ?? undefined }),
        )}
        {item("Thread details", "Ctrl+I", () => openPanel("details", { sessionId: focusedId ?? undefined }))}
        {item("Settings", "Ctrl+,", () => openPanel("settings"), { dividerBefore: true })}
        {item("Keyboard shortcuts", "F1", () => openPanel("help"))}
      </div>
    </details>
  );
}
