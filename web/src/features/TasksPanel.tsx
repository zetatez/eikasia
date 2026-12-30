import { confirmAction } from "../components/confirm";
import { useEffect, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import { Badge, ErrorNote, relativeTime, useRpcData } from "./common";

interface ProjectRow {
  id: string;
  name: string;
  root: string;
}
interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  body?: string;
  state: string;
  session_id?: string | null;
  priority?: number;
  conflict_group?: string | null;
  read_only?: boolean;
  attempts?: number;
  created_at?: number;
  updated_at?: number;
}
interface TaskLease {
  path: string;
  task_id: string;
  session_id: string;
}

export function TasksPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel, openSession, toast, notifyError } = useRuntimeActions();
  const initial = typeof context.projectId === "string" ? context.projectId : null;
  const projects = useRpcData<{ projects: ProjectRow[] }>(() => rpc("project.list", {}), []);
  const [projectId, setProjectId] = useState<string | null>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [writes, setWrites] = useState("");
  const [priority, setPriority] = useState(0);
  const [conflict, setConflict] = useState("");
  const [assignees, setAssignees] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!projectId && projects.data?.projects.length) {
      setProjectId(projects.data.projects[0].id);
    }
  }, [projectId, projects.data]);

  const tasks = useRpcData<{ project_id: string; tasks: TaskRow[]; leases: TaskLease[] }>(
    () => rpc("task.list", { project_id: projectId }),
    [projectId],
  );

  const create = async () => {
    if (!projectId || !title.trim()) return;
    setBusy("create");
    setError(null);
    try {
      const write_set = writes
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((path) => ({ path }));
      await rpc("task.create", {
        project_id: projectId,
        title: title.trim(),
        body,
        write_set,
        read_set: [],
        commands: [],
        conflict_group: conflict.trim() || null,
        priority,
      });
      setTitle("");
      setBody("");
      setWrites("");
      setConflict("");
      setPriority(0);
      toast("success", "Task queued");
      tasks.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "create task");
    } finally {
      setBusy(null);
    }
  };

  const assign = async (task: TaskRow) => {
    setBusy(`assign:${task.id}`);
    try {
      const sessionId = (assignees[task.id] ?? "").trim();
      await rpc("task.assign", sessionId ? { task_id: task.id, session_id: sessionId } : { task_id: task.id });
      toast("success", "Task assigned");
      tasks.reload();
    } catch (err) {
      notifyError(err, "assign task");
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (task: TaskRow) => {
    if (!(await confirmAction({ message: `Cancel task "${task.title}"?` }))) return;
    setBusy(`cancel:${task.id}`);
    try {
      await rpc("task.cancel", { task_id: task.id });
      toast("success", "Task cancelled");
      tasks.reload();
    } catch (err) {
      notifyError(err, "cancel task");
    } finally {
      setBusy(null);
    }
  };

  const project = projects.data?.projects.find((item) => item.id === projectId);

  return (
    <Panel
      title="Tasks"
      subtitle={project ? `${project.name} · ${project.root}` : "Project task board"}
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost" onClick={tasks.reload} disabled={tasks.loading}>
          Refresh
        </button>
      }
    >
      <ErrorNote message={error ?? projects.error ?? tasks.error} />
      {projects.loading && !projects.data ? <LoadingRow /> : null}
      {projects.data && projects.data.projects.length === 0 ? (
        <EmptyState title="No projects" body="Open a folder as a project first." />
      ) : null}
      {projects.data && projects.data.projects.length > 0 ? (
        <label className="field">
          <span>Project</span>
          <select value={projectId ?? ""} onChange={(event) => setProjectId(event.target.value || null)}>
            {projects.data.projects.map((item) => (
              <option key={item.id} value={item.id}>{item.name} — {item.root}</option>
            ))}
          </select>
        </label>
      ) : null}
      {projectId ? (
        <>
          <section className="panel-section">
            <h3>New task</h3>
            <div className="form-grid">
              <label className="field span-2">
                <span>Title</span>
                <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Short task goal" />
              </label>
              <label className="field span-2">
                <span>Body</span>
                <textarea rows={2} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Details the worker should know" />
              </label>
              <label className="field">
                <span>Write paths (one per line, optional)</span>
                <textarea rows={2} className="mono" value={writes} onChange={(event) => setWrites(event.target.value)} placeholder="src/lib.rs" />
              </label>
              <label className="field">
                <span>Conflict group (optional)</span>
                <input value={conflict} onChange={(event) => setConflict(event.target.value)} placeholder="auth-refactor" />
              </label>
              <label className="field">
                <span>Priority</span>
                <input type="number" value={priority} onChange={(event) => setPriority(Number(event.target.value) || 0)} />
              </label>
              <div className="field row align-end">
                <button type="button" className="primary" disabled={busy !== null || !title.trim()} onClick={() => void create()}>
                  {busy === "create" ? "Creating…" : "Create task"}
                </button>
              </div>
            </div>
          </section>
          <h3>Board</h3>
          {tasks.loading && !tasks.data ? <LoadingRow /> : null}
          {tasks.data?.tasks.length === 0 ? <EmptyState title="No tasks" body="Queue a task above for the project coordinator to dispatch." /> : null}
          <div className="list">
            {(tasks.data?.tasks ?? []).map((task) => (
              <div key={task.id} className="list-row column">
                <div className="row between wrap gap-sm">
                  <div className="row gap-sm wrap">
                    <Badge tone={task.state === "failed" ? "error" : task.state === "running" ? "accent" : task.state === "done" || task.state === "completed" ? "ok" : "neutral"}>
                      {task.state}
                    </Badge>
                    <strong>{task.title}</strong>
                    {task.read_only ? <Badge tone="neutral">read-only</Badge> : null}
                    {task.priority ? <Badge tone="warn">P{task.priority}</Badge> : null}
                  </div>
                  <div className="row wrap gap-sm">
                    {task.session_id ? (
                      <button type="button" className="ghost tiny" onClick={() => { void openSession(task.session_id as string); closePanel(); }}>
                        Open thread
                      </button>
                    ) : null}
                    <input
                      className="compact-input mono"
                      placeholder="session id (auto if empty)"
                      value={assignees[task.id] ?? ""}
                      onChange={(event) => setAssignees({ ...assignees, [task.id]: event.target.value })}
                    />
                    <button type="button" className="primary tiny-button" disabled={busy !== null} onClick={() => void assign(task)}>
                      {busy === `assign:${task.id}` ? "…" : "Assign"}
                    </button>
                    <button type="button" className="ghost tiny" disabled={busy !== null || task.state === "cancelled" || task.state === "completed" || task.state === "done"} onClick={() => void cancel(task)}>
                      Cancel
                    </button>
                  </div>
                </div>
                {task.body ? <p className="small">{task.body}</p> : null}
                <div className="row wrap gap-sm small muted">
                  <span className="mono">{task.id}</span>
                  {task.session_id ? <span className="mono">session {task.session_id}</span> : null}
                  {task.conflict_group ? <span>group: {task.conflict_group}</span> : null}
                  {task.attempts ? <span>attempts: {task.attempts}</span> : null}
                  {task.updated_at ? <span>{relativeTime(task.updated_at)}</span> : null}
                </div>
              </div>
            ))}
          </div>
          {(tasks.data?.leases.length ?? 0) > 0 ? (
            <>
              <h3>Write leases</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Path</th><th>Task</th><th>Session</th></tr></thead>
                  <tbody>
                    {tasks.data?.leases.map((lease) => (
                      <tr key={`${lease.task_id}-${lease.path}`}>
                        <td className="mono small">{lease.path}</td>
                        <td className="mono small">{lease.task_id}</td>
                        <td className="mono small">{lease.session_id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </Panel>
  );
}
