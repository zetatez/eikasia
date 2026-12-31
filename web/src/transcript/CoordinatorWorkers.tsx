import { memo, useEffect, useMemo, useState } from "react";
import type { Session, SessionStatus } from "../../../clients/ts/src/index.ts";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { compactJson } from "./utils";
import { TranscriptIcon } from "./icons";

/**
 * The running-worker strip at the top of a coordinator pane, mirroring the TUI
 * `WorkerTile` grid (`crates/eikasia-tui/src/tui/widgets/blocks.rs` and
 * `app/view.rs::active_worker_tiles`): one tile per non-coordinator, non-agent
 * worker of the coordinator's project that is busy or has queued prompts.
 */

export interface WorkerItem {
  id: string;
  shortId: string;
  name: string;
  status: SessionStatus;
  busy: boolean;
  attention: boolean;
  running: number;
  queued: number;
  model: string;
  detail: string;
  updatedAt: number;
}

function isBusy(status: SessionStatus): boolean {
  return status === "running" || status === "awaiting_approval" || status === "awaiting_input";
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 12) : id;
}

function lastActivity(events: Array<Record<string, any>>): string | undefined {
  for (let index = events.length - 1; index >= Math.max(0, events.length - 12); index--) {
    const event = events[index];
    const payload = (event?.payload ?? {}) as Record<string, any>;
    if (event.kind === "tool_call") {
      const tool = String(payload.tool ?? "tool");
      const args = compactJson(payload.arguments, 64);
      return args && args !== "{}" ? `${tool} ${args}` : tool;
    }
    if (event.kind === "assistant_message" && typeof payload.text === "string") {
      const text = payload.text.trim();
      if (text) return text.slice(0, 120);
    }
  }
  return undefined;
}

type WorkerTranscript = {
  queued?: string[];
  pendingApprovals?: Array<{ summary?: string }>;
  pendingInputs?: unknown[];
  events?: Array<Record<string, any>>;
};

export function deriveWorkers(
  coordinatorProjectId: string,
  sessions: Session[],
  transcripts: Record<string, WorkerTranscript>,
): WorkerItem[] {
  const workers: WorkerItem[] = [];
  for (const session of sessions) {
    if (session.project_id !== coordinatorProjectId) continue;
    if (session.role === "coordinator" || session.origin === "agent" || session.archived) continue;
    const transcript = transcripts[session.id];
    const queued = transcript?.queued?.length ?? 0;
    const running = session.status === "running" ? 1 : 0;
    const busy = isBusy(session.status);
    if (!busy && queued === 0) continue;
    const approval = transcript?.pendingApprovals?.[0];
    const asked = (transcript?.pendingInputs?.length ?? 0) > 0;
    const attention = approval !== undefined || asked;
    let detail: string;
    if (approval) {
      detail = `awaiting approval: ${approval.summary ?? ""}`.trimEnd();
    } else if (asked) {
      detail = "awaiting input";
    } else if (transcript?.events && transcript.events.length > 0 && lastActivity(transcript.events)) {
      detail = lastActivity(transcript.events) as string;
    } else if (running > 0) {
      detail = "thinking…";
    } else if (session.status === "awaiting_approval") {
      detail = "awaiting approval";
    } else if (session.status === "awaiting_input") {
      detail = "awaiting input";
    } else {
      detail = "queued";
    }
    workers.push({
      id: session.id,
      shortId: shortId(session.id),
      name: session.name,
      status: session.status,
      busy,
      attention,
      running,
      queued,
      model: session.model ?? "",
      detail,
      updatedAt: session.updated_at,
    });
  }
  return workers;
}

function counts(worker: WorkerItem): string {
  return worker.queued === 0 ? `~${worker.running}` : `~${worker.running} +${worker.queued}`;
}

function sameWorkers(a: WorkerItem[], b: WorkerItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index];
    const right = b[index];
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.status !== right.status ||
      left.busy !== right.busy ||
      left.attention !== right.attention ||
      left.running !== right.running ||
      left.queued !== right.queued ||
      left.detail !== right.detail ||
      left.model !== right.model ||
      left.updatedAt !== right.updatedAt
    ) {
      return false;
    }
  }
  return true;
}

export const CoordinatorWorkers = memo(function CoordinatorWorkers({
  projectId,
  sessionId,
}: {
  projectId: string;
  sessionId: string;
}) {
  const { openSession } = useRuntimeActions();
  const [expanded, setExpanded] = useState(false);
  // Switching coordinators collapses the strip so one session's expansion
  // never leaks into another's header.
  useEffect(() => {
    setExpanded(false);
  }, [sessionId, projectId]);

  const workers = useRuntimeSelector(
    (state) => deriveWorkers(projectId, state.sessions, state.transcripts),
    sameWorkers,
  );

  const title = useMemo(() => {
    const running = workers.filter((worker) => worker.busy).length;
    const queued = workers.reduce((total, worker) => total + worker.queued, 0);
    const parts = [`${running} running`];
    if (queued > 0) parts.push(`${queued} queued`);
    return parts.join(", ");
  }, [workers]);

  if (workers.length === 0) return null;

  return (
    <section className="worker-strip" aria-label="Running sub-sessions">
      <button
        type="button"
        className="worker-strip-head"
        aria-expanded={expanded}
        aria-controls={`worker-strip-${sessionId}`}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={`worker-strip-caret${expanded ? " open" : ""}`} aria-hidden="true">
          <TranscriptIcon name="chevron-right" size={12} />
        </span>
        <span className="worker-strip-title">Sub-sessions</span>
        <span className="worker-strip-summary">{title}</span>
        <span className="worker-strip-toggle">{expanded ? "Hide" : "Show"}</span>
      </button>
      <div className="worker-strip-row" role="list">
        {workers.map((worker) => (
          <div
            key={worker.id}
            role="listitem"
            className={[
              "worker-tile",
              worker.attention ? "worker-tile-attention" : worker.busy ? "worker-tile-busy" : "",
            ].join(" ")}
          >
            <div className="worker-tile-head">
              <span className="worker-tile-id mono" title={worker.id}>{worker.shortId}</span>
              <span className="worker-tile-name" title={worker.name}>{worker.name}</span>
              <span className="worker-tile-counts mono">{counts(worker)}</span>
            </div>
            <div className="worker-tile-detail" title={worker.detail}>{worker.detail}</div>
          </div>
        ))}
      </div>
      {expanded ? (
        <div className="worker-strip-detail" id={`worker-strip-${sessionId}`}>
          {workers.map((worker) => (
            <div key={worker.id} className="worker-detail-row">
              <div className="worker-detail-main">
                <div className="row gap-sm wrap align-center">
                  <span className="badge badge-accent">{worker.status}</span>
                  <strong>{worker.name}</strong>
                  <span className="mono small muted">{worker.id}</span>
                </div>
                <div className="worker-detail-meta small muted">
                  <span>{counts(worker)}</span>
                  {worker.model ? <span>model {worker.model}</span> : null}
                  {worker.attention ? <span className="worker-detail-attention">needs attention</span> : null}
                </div>
                <div className="small">{worker.detail}</div>
              </div>
              <button
                type="button"
                className="ghost small-button"
                title={`Open ${worker.name}`}
                onClick={() => void openSession(worker.id, { focus: true })}
              >
                Open
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
});
