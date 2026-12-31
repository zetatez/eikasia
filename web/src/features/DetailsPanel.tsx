import { confirmAction } from "../components/confirm";
import { useEffect, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { workspaceKeyForSession, useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";
import { formatTime, relativeTime, useActiveSession, useRpcData, ErrorNote } from "./common";

interface TodoItem {
  content: string;
  status: string;
}
interface TimelineItem {
  seq: number;
  ts: number;
  kind: string;
  preview?: string;
}
interface Goal {
  text: string;
  done?: boolean;
  status?: string;
  reason?: string | null;
  rounds?: number;
  created_at?: number;
  updated_at?: number;
}

export function DetailsPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, dispatch, closePanel, openPanel, toast, notifyError, reloadTranscript, refreshSessions } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const { session, transcript, projects } = useRuntimeSelector(
    (s) => ({
      session: s.sessions.find((item) => item.id === sessionId) ?? active.session,
      transcript: sessionId ? s.transcripts[sessionId] : undefined,
      projects: s.projects,
    }),
    shallowEqual,
  );
  const [goalText, setGoalText] = useState("");
  const [goalStatus, setGoalStatus] = useState("active");
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const todos = useRpcData<{ items: TodoItem[] }>(
    () => rpc("session.todos", { session_id: sessionId }),
    [sessionId],
  );
  const timeline = useRpcData<{ items: TimelineItem[] }>(
    () => rpc("session.timeline", { session_id: sessionId, limit: 30 }),
    [sessionId],
  );
  const goalData = useRpcData<{ goal?: Goal | null }>(
    () => rpc("session.goal", { session_id: sessionId }),
    [sessionId],
  );
  const goal: Goal | null | undefined = transcript?.goal ?? goalData.data?.goal;

  useEffect(() => {
    if (goal) {
      setGoalText(goal.text ?? "");
      setGoalStatus(goal.status ?? (goal.done ? "complete" : "active"));
    } else if (goal === null && goalData.data) {
      setGoalText("");
    }
  }, [goal]);

  if (!sessionId || !session) {
    return (
      <Panel title="Thread details" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }

  const saveGoal = async (clear = false) => {
    setGoalBusy(true);
    setGoalError(null);
    try {
      const result = clear
        ? await rpc<{ goal?: Goal | null }>("session.goal", { session_id: sessionId, clear: true })
        : await rpc<{ goal?: Goal | null }>("session.goal", {
            session_id: sessionId,
            text: goalText.trim() || undefined,
            status: goalStatus,
          });
      dispatch({ type: "transcript/goal", sessionId, goal: (result.goal as Goal | null) ?? null });
      if (clear) {
        setGoalText("");
        toast("success", "Goal cleared");
      } else {
        toast("success", "Goal updated");
      }
    } catch (err) {
      setGoalError(err instanceof Error ? err.message : String(err));
      notifyError(err, "update goal");
    } finally {
      setGoalBusy(false);
    }
  };

  const quickAction = async (kind: "undo" | "redo") => {
    setActionBusy(kind);
    try {
      const result = await rpc<{ changed: number; files_restored: number; files_removed: number }>(
        kind === "undo" ? "session.undo" : "session.redo",
        { session_id: sessionId },
      );
      toast(
        "success",
        `${kind === "undo" ? "Undid" : "Redid"} ${result.changed} events` +
          (result.files_restored || result.files_removed
            ? ` · ${result.files_restored} files restored, ${result.files_removed} removed`
            : ""),
      );
      await reloadTranscript(sessionId);
      todos.reload();
      timeline.reload();
    } catch (err) {
      notifyError(err, kind);
    } finally {
      setActionBusy(null);
    }
  };

  const rewindTo = async (seq: number, scope: "both" | "chat" | "files") => {
    const label = scope === "both" ? "conversation and files" : scope === "chat" ? "conversation only" : "files only";
    if (!(await confirmAction({ message: `Rewind ${label} to the checkpoint before event #${seq}?` }))) return;
    setActionBusy(`rewind:${seq}`);
    try {
      const result = await rpc<{
        at_seq: number;
        scope: string;
        changed: number;
        files_restored: number;
        files_removed: number;
        warnings?: string[];
      }>("session.rewind_to", { session_id: sessionId, at_seq: seq, scope });
      toast(
        "success",
        `Rewound to e${result.at_seq} (${result.scope}) · ${result.changed} events` +
          (result.files_restored || result.files_removed
            ? ` · ${result.files_restored} restored, ${result.files_removed} removed`
            : ""),
      );
      for (const warning of result.warnings ?? []) toast("warning", warning);
      await reloadTranscript(sessionId);
      await refreshSessions();
      todos.reload();
      timeline.reload();
    } catch (err) {
      notifyError(err, "rewind");
    } finally {
      setActionBusy(null);
    }
  };

  const revertTo = async (seq: number) => {
    if (!(await confirmAction({ message: `Revert request at event #${seq} and roll back only its file changes?` }))) return;
    setActionBusy(`revert:${seq}`);
    try {
      const result = await rpc<{
        at_seq: number;
        message: string;
        already_gone?: boolean;
        events_removed?: number;
        files_reverted?: number;
        files_skipped?: number;
        warnings?: string[];
      }>("session.revert", { session_id: sessionId, at_seq: seq, allow_commit_window: false });
      if (result.message) {
        dispatch({ type: "composer/insert", sessionId, text: result.message, replace: true });
      }
      toast(
        "success",
        result.already_gone
          ? `e${result.at_seq} was already removed`
          : `Reverted e${result.at_seq} · ${result.events_removed ?? 0} events removed · ${result.files_reverted ?? 0} files reverted`,
      );
      for (const warning of result.warnings ?? []) toast("warning", warning);
      await reloadTranscript(sessionId);
      await refreshSessions();
      todos.reload();
      timeline.reload();
    } catch (err) {
      notifyError(err, "revert");
    } finally {
      setActionBusy(null);
    }
  };

  const downloadExport = async () => {
    setActionBusy("export");
    try {
      const result = await rpc<{ json: string }>("session.export", { session_id: sessionId });
      const blob = new Blob([result.json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${session.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "eikasia-session"}.json`;
      link.click();
      URL.revokeObjectURL(url);
      toast("success", "Thread exported");
    } catch (err) {
      notifyError(err, "export thread");
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <Panel
      title="Thread details"
      subtitle={session.name}
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <button type="button" className="ghost small-button" disabled={actionBusy !== null} onClick={() => void quickAction("undo")}>
            Undo turn
          </button>
          <button type="button" className="ghost small-button" disabled={actionBusy !== null} onClick={() => void quickAction("redo")}>
            Redo
          </button>
          <button type="button" className="ghost small-button" onClick={() => openPanel("picker", { mode: "rewind", sessionId })}>
            Rewind checkpoint…
          </button>
          <button type="button" className="ghost small-button" onClick={() => openPanel("picker", { mode: "revert", sessionId })}>
            Revert request…
          </button>
          <button type="button" className="ghost small-button" onClick={() => openPanel("diff", { sessionId })}>
            Workspace diff
          </button>
          <button type="button" className="ghost small-button" onClick={() => openPanel("terminal", { sessionId })}>
            Terminal
          </button>
          <button type="button" className="ghost small-button" onClick={() => openPanel("worktree", { sessionId })}>
            Worktree
          </button>
          <button type="button" className="ghost small-button" disabled={actionBusy !== null} onClick={() => void downloadExport()}>
            Export JSON
          </button>
        </div>
      }
    >
      <div className="detail-grid">
        <div><span className="muted small">Session ID</span><span className="mono small">{session.id}</span></div>
        <div><span className="muted small">Status</span><span>{session.status}</span></div>
        <div><span className="muted small">Mode</span><span>{session.mode}</span></div>
        <div><span className="muted small">Interrupt</span><span>{session.interrupt}</span></div>
        <div><span className="muted small">Model</span><span className="mono small">{session.model ?? "daemon default"}</span></div>
        <div><span className="muted small">Plan model</span><span className="mono small">{session.plan_model ?? "—"}</span></div>
        <div><span className="muted small">Agent</span><span>{session.agent ?? "default"}</span></div>
        <div><span className="muted small">Origin</span><span>{session.origin}</span></div>
        <div><span className="muted small">Role</span><span>{session.role}</span></div>
        <div><span className="muted small">Project</span><span className="mono small">{session.project_id ?? "—"}</span></div>
        <div className="span-2"><span className="muted small">Working directory</span><span className="mono small wrap-any">{session.cwd}</span></div>
        <div className="span-2"><span className="muted small">Worktree</span><span className="mono small wrap-any">{session.worktree ?? "—"}</span></div>
        <div><span className="muted small">Workspace key</span><span className="mono small wrap-any">{workspaceKeyForSession(session, projects)}</span></div>
        <div><span className="muted small">Created</span><span>{formatTime(session.created_at)}</span></div>
        <div><span className="muted small">Updated</span><span>{relativeTime(session.updated_at)}</span></div>
        <div><span className="muted small">Forked from</span><span className="mono small">{session.parent_id ? `${session.parent_id} @ ${session.forked_from_seq}` : "—"}</span></div>
      </div>

      <h3>Goal</h3>
      {goal ? (
        <div className="goal-summary">
          <p>{goal.text}</p>
          <div className="row wrap gap-sm small muted">
            <span className="badge badge-accent">{goal.status ?? (goal.done ? "complete" : "active")}</span>
            {goal.reason ? <span>{goal.reason}</span> : null}
            {typeof goal.rounds === "number" ? <span>{goal.rounds} continuation rounds</span> : null}
            {goal.updated_at ? <span>updated {relativeTime(goal.updated_at)}</span> : null}
          </div>
        </div>
      ) : null}
      <ErrorNote message={goalError} />
      <div className="form-grid">
        <label className="field span-2">
          <span>Objective</span>
          <textarea
            rows={2}
            value={goalText}
            placeholder="Set an objective the agent keeps working toward across turns"
            onChange={(event) => setGoalText(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={goalStatus} onChange={(event) => setGoalStatus(event.target.value)}>
            <option value="active">active</option>
            <option value="paused">paused</option>
            <option value="complete">complete</option>
          </select>
        </label>
        <div className="field row align-end gap-sm">
          <button type="button" className="primary" disabled={goalBusy || !goalText.trim()} onClick={() => void saveGoal(false)}>
            {goalBusy ? "Saving…" : goal ? "Update goal" : "Set goal"}
          </button>
          {goal ? (
            <button type="button" className="ghost" disabled={goalBusy} onClick={() => void saveGoal(true)}>
              Clear
            </button>
          ) : null}
        </div>
      </div>

      <h3>Todos</h3>
      {todos.loading && !todos.data ? <LoadingRow /> : null}
      <ErrorNote message={todos.error} />
      {todos.data?.items.length === 0 ? <p className="muted small">No todos in this thread.</p> : null}
      <ul className="todo-list">
        {(todos.data?.items ?? []).map((item, index) => (
          <li key={index} className={`todo-item status-${item.status}`}>
            <span className="todo-box" aria-hidden="true">
              <TranscriptIcon
                name={item.status === "completed" ? "dot" : item.status === "in_progress" ? "half" : "circle"}
                size={12}
              />
            </span>
            <span>{item.content}</span>
            <span className="muted small">{item.status}</span>
          </li>
        ))}
      </ul>

      <h3>Recent timeline</h3>
      {timeline.data?.items.length === 0 ? <p className="muted small">No messages yet.</p> : null}
      <div className="timeline-list">
        {(timeline.data?.items ?? []).map((item) => (
          <div key={`${item.seq}-${item.kind}`} className="timeline-row">
            <span className="mono small muted">#{item.seq}</span>
            <span className="badge badge-neutral">{item.kind}</span>
            <span className="timeline-preview">{item.preview ?? ""}</span>
            <div className="row gap-sm wrap">
              <button
                type="button"
                className="ghost tiny"
                onClick={() => {
                  closePanel();
                  dispatch({ type: "ui/historyJump", sessionId, seq: item.seq });
                }}
              >
                Jump
              </button>
              <button type="button" className="ghost tiny" disabled={actionBusy !== null} onClick={() => void rewindTo(item.seq, "both")}>
                Rewind
              </button>
              <button type="button" className="ghost tiny" disabled={actionBusy !== null} onClick={() => void rewindTo(item.seq, "chat")}>
                Chat
              </button>
              <button type="button" className="ghost tiny" disabled={actionBusy !== null} onClick={() => void rewindTo(item.seq, "files")}>
                Files
              </button>
              <button type="button" className="ghost tiny" disabled={actionBusy !== null} onClick={() => void revertTo(item.seq)}>
                Revert
              </button>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
