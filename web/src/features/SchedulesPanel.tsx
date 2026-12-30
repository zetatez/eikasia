import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { Badge, ErrorNote, formatTime, useActiveSession, useRpcData } from "./common";

interface Schedule {
  id: string;
  session_id: string;
  kind: string;
  prompt: string;
  interval_secs?: number;
  next_at: number;
  created_at: number;
}

export function SchedulesPanel({ context = {} }: { context?: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, closePanel, toast, notifyError } = useRuntimeActions();
  const focused = useActiveSession();
  const scopedId = typeof context.sessionId === "string" ? context.sessionId : focused.sessionId;
  const scopedSession = state.sessions.find((item) => item.id === scopedId) ?? focused.session;
  const active = { sessionId: scopedId, session: scopedSession };
  const [all, setAll] = useState(false);
  const [kind, setKind] = useState<"loop" | "once">("loop");
  const [prompt, setPrompt] = useState("");
  const [interval, setIntervalSecs] = useState(300);
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const params = all || !active.sessionId ? {} : { session_id: active.sessionId };
  const { data, error: loadError, loading, reload } = useRpcData<{ schedules: Schedule[] }>(
    () => rpc("schedule.list", params),
    [all, active.sessionId],
  );

  const add = async () => {
    if (!active.sessionId || !prompt.trim()) return;
    setBusy("add");
    setError(null);
    try {
      await rpc("schedule.add", {
        session_id: active.sessionId,
        prompt: prompt.trim(),
        kind,
        interval_secs: kind === "loop" ? Number(interval) || 0 : 0,
        at: kind === "once" ? new Date(at || Date.now()).getTime() : undefined,
      });
      setPrompt("");
      toast("success", "Schedule added");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "add schedule");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (schedule: Schedule) => {
    setBusy(`remove:${schedule.id}`);
    try {
      await rpc("schedule.remove", { id: schedule.id });
      toast("success", "Schedule removed");
      reload();
    } catch (err) {
      notifyError(err, "remove schedule");
    } finally {
      setBusy(null);
    }
  };

  const sessionName = (id: string) => state.sessions.find((item) => item.id === id)?.name ?? id.slice(0, 8);

  return (
    <Panel
      title="Schedules"
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <label className="checkbox-row">
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
            <span>Show schedules for all threads</span>
          </label>
          <button type="button" className="ghost" onClick={reload} disabled={loading}>Refresh</button>
        </div>
      }
    >
      <ErrorNote message={error ?? loadError} />
      {active.sessionId ? (
        <section className="panel-section">
          <h3>Add to {active.session?.name ?? "active thread"}</h3>
          <div className="form-grid">
            <label className="field">
              <span>Kind</span>
              <select value={kind} onChange={(event) => setKind(event.target.value as "loop" | "once")}>
                <option value="loop">loop every interval</option>
                <option value="once">once at time</option>
              </select>
            </label>
            {kind === "loop" ? (
              <label className="field">
                <span>Interval seconds</span>
                <input type="number" min={1} value={interval} onChange={(event) => setIntervalSecs(Number(event.target.value) || 0)} />
              </label>
            ) : (
              <label className="field">
                <span>Run at</span>
                <input type="datetime-local" value={at} onChange={(event) => setAt(event.target.value)} />
              </label>
            )}
            <label className="field span-2">
              <span>Prompt</span>
              <textarea rows={2} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Check the build and report regressions" />
            </label>
          </div>
          <button type="button" className="primary" disabled={busy !== null || !prompt.trim()} onClick={() => void add()}>
            {busy === "add" ? "Adding…" : "Add schedule"}
          </button>
        </section>
      ) : (
        <p className="muted small">Focus a thread to add a schedule, or show all threads to manage existing ones.</p>
      )}
      <h3>Schedules</h3>
      {loading && !data ? <LoadingRow /> : null}
      {data && data.schedules.length === 0 ? <EmptyState title="No schedules" body="Scheduled prompts fire when the daemon is running." /> : null}
      <div className="list">
        {(data?.schedules ?? []).map((schedule) => (
          <div key={schedule.id} className="list-row column">
            <div className="row between wrap gap-sm">
              <div className="row gap-sm wrap">
                <Badge tone={schedule.kind === "loop" ? "accent" : "neutral"}>{schedule.kind}</Badge>
                <strong>{sessionName(schedule.session_id)}</strong>
                {schedule.kind === "loop" ? <span className="muted small">every {schedule.interval_secs}s</span> : null}
              </div>
              <button type="button" className="ghost small-button" disabled={busy !== null} onClick={() => void remove(schedule)}>
                Remove
              </button>
            </div>
            <p className="small">{schedule.prompt}</p>
            <span className="muted small">Next run: {formatTime(schedule.next_at)}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}
