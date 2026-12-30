import { confirmAction } from "../components/confirm";
import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Badge, ErrorNote, relativeTime, useRpcData } from "./common";

interface ProjectRow {
  id: string;
  kind: string;
  name: string;
  root: string;
  coordinator_id?: string | null;
  updated_at?: number;
}
interface ProjectCounts {
  project_id: string;
  sessions?: number;
  running?: number;
  queued?: number;
  attention?: number;
}
interface InboxItem {
  session_id: string;
  session_name: string;
  kind: string;
  id: string;
  tool: string;
  summary: string;
  options?: string[];
  queued?: boolean;
  created_ms?: number;
}

export function ProjectsPanel() {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, openPanel, openSession, toast, notifyError, refreshSessions } = useRuntimeActions();
  const [selected, setSelected] = useState<string | null>(null);
  const [inboxProject, setInboxProject] = useState<string | null>(null);
  const [inbox, setInbox] = useState<InboxItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, error: loadError, loading, reload } = useRpcData<{ projects: ProjectRow[]; counts?: ProjectCounts[] }>(
    () => rpc("project.list", {}),
    [],
  );

  const projects = data?.projects ?? [];
  const counts = new Map((data?.counts ?? []).map((row) => [row.project_id, row]));

  const openCoordinator = async (projectId: string) => {
    setBusy(`open:${projectId}`);
    setError(null);
    try {
      const result = await rpc<{ project: ProjectRow; session: Session }>("project.coordinator", {
        project_id: projectId,
      });
      dispatch({ type: "session/upsert", session: result.session });
      await refreshSessions();
      await openSession(result.session.id);
      toast("success", `Coordinator ready: ${result.session.name}`);
      closePanel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "open coordinator");
    } finally {
      setBusy(null);
    }
  };

  const showInbox = async (projectId: string) => {
    if (inboxProject === projectId) {
      setInboxProject(null);
      setInbox(null);
      return;
    }
    setInboxProject(projectId);
    setInbox(null);
    setBusy(`inbox:${projectId}`);
    try {
      const result = await rpc<{ project_id: string; items: InboxItem[]; queued?: number }>("project.inbox", {
        project_id: projectId,
      });
      setInbox(result.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (projectId: string, name: string) => {
    if (!(await confirmAction({ message: `Remove project grouping "${name}"? Threads and files are untouched.` }))) return;
    setBusy(`delete:${projectId}`);
    try {
      await rpc("project.delete", { project_id: projectId });
      toast("success", "Project grouping removed");
      await refreshSessions();
      reload();
    } catch (err) {
      notifyError(err, "delete project");
    } finally {
      setBusy(null);
    }
  };

  const openInThread = (sessionId: string) => {
    const session = state.sessions.find((item) => item.id === sessionId);
    if (session) {
      void openSession(sessionId);
      closePanel();
    } else {
      toast("warning", "That thread is not in the current list; refresh threads first.");
    }
  };

  return (
    <Panel
      title="Projects"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <button type="button" className="ghost" onClick={() => openPanel("browse", { purpose: "project" })}>
            Open project from folder…
          </button>
          <button type="button" className="ghost" onClick={reload} disabled={loading}>
            Refresh
          </button>
        </div>
      }
    >
      <ErrorNote message={error ?? loadError} />
      {loading && !data ? <LoadingRow /> : null}
      {data && projects.length === 0 ? (
        <EmptyState title="No projects yet" body="Open a Git repository or folder to create a coordinator project." />
      ) : null}
      <div className="list">
        {projects.map((project) => {
          const count = counts.get(project.id);
          const expanded = inboxProject === project.id;
          return (
            <div key={project.id} className={`list-row column ${selected === project.id ? "selected" : ""}`}>
              <div className="row between wrap gap-sm">
                <button type="button" className="link-button column align-start" onClick={() => setSelected(project.id)}>
                  <span className="row gap-sm wrap">
                    <strong>{project.name}</strong>
                    <Badge tone="neutral">{project.kind}</Badge>
                    {count?.attention ? <Badge tone="warn">{count.attention} attention</Badge> : null}
                    {count?.running ? <Badge tone="accent">{count.running} running</Badge> : null}
                  </span>
                  <span className="mono small muted wrap-any">{project.root}</span>
                </button>
                <div className="row wrap gap-sm">
                  <button type="button" className="primary small-button" disabled={busy !== null} onClick={() => void openCoordinator(project.id)}>
                    {busy === `open:${project.id}` ? "Opening…" : project.coordinator_id ? "Open coordinator" : "Create coordinator"}
                  </button>
                  <button type="button" className="ghost small-button" disabled={busy !== null} onClick={() => void showInbox(project.id)}>
                    {expanded ? "Hide inbox" : "Inbox"}
                  </button>
                  <button
                    type="button"
                    className="ghost small-button"
                    onClick={() => {
                      const inProject = state.sessions.find((session) => session.project_id === project.id);
                      if (inProject) {
                        openPanel("picker", { mode: "tasks", sessionId: inProject.id });
                      } else {
                        openPanel("tasks", { projectId: project.id });
                      }
                    }}
                  >
                    Tasks
                  </button>
                  <button type="button" className="ghost small-button" disabled={busy !== null} onClick={() => void remove(project.id, project.name)}>
                    Remove
                  </button>
                </div>
              </div>
              <div className="row wrap gap-sm small muted">
                {count ? (
                  <>
                    <span>{count.sessions ?? 0} threads</span>
                    <span>{count.queued ?? 0} queued</span>
                    <span>{count.attention ?? 0} waiting on you</span>
                  </>
                ) : null}
                {project.coordinator_id ? <span className="mono">coordinator {project.coordinator_id}</span> : <span>no coordinator yet</span>}
              </div>
              {expanded ? (
                <div className="inbox-box">
                  {busy === `inbox:${project.id}` ? <LoadingRow label="Loading inbox…" /> : null}
                  {inbox && inbox.length === 0 ? <p className="muted small">Inbox is clear.</p> : null}
                  {(inbox ?? []).map((item) => (
                    <div key={`${item.session_id}-${item.kind}-${item.id}`} className={`inbox-row ${item.queued ? "queued" : ""}`}>
                      <div className="row gap-sm wrap">
                        <Badge tone={item.kind === "input" ? "accent" : item.kind === "patch" ? "warn" : "neutral"}>{item.kind}</Badge>
                        {item.queued ? <Badge tone="neutral">queued</Badge> : null}
                        <strong className="small">{item.session_name}</strong>
                        <span className="muted small">{item.tool}</span>
                        {item.created_ms ? <span className="muted small">{relativeTime(item.created_ms)}</span> : null}
                      </div>
                      <p className="small">{item.summary}</p>
                      {item.options && item.options.length > 0 ? (
                        <div className="row wrap gap-sm">
                          {item.options.map((option) => <span key={option} className="chip">{option}</span>)}
                        </div>
                      ) : null}
                      <button type="button" className="ghost small-button" onClick={() => openInThread(item.session_id)}>
                        Open thread to respond
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="muted small">
        Project inbox cards are answered inside their owning thread; the coordinator shares the same approvals and questions.
      </p>
    </Panel>
  );
}
