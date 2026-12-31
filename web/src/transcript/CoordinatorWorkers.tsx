import { memo, useCallback } from "react";
import type { Session, SessionStatus } from "../../../clients/ts/src/index.ts";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { compactJson } from "./utils";

/**
 * The running-worker strip at the top of a coordinator pane, mirroring the TUI
 * `WorkerTile` grid (`crates/eikasia-tui/src/tui/widgets/blocks.rs` and
 * `app/view.rs::active_worker_tiles`): one tile per non-coordinator, non-agent
 * worker of the coordinator's project that is busy or has queued prompts.
 */

export interface WorkerItem {
  id: string;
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

const NO_OPEN_PANES: string[] = [];

function sameIds(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function isBusy(status: SessionStatus): boolean {
  return status === "running" || status === "awaiting_approval" || status === "awaiting_input";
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
}: {
  projectId: string;
}) {
  const { openSession, removePane } = useRuntimeActions();

  const workers = useRuntimeSelector(
    (state) => deriveWorkers(projectId, state.sessions, state.transcripts),
    sameWorkers,
  );
  const openIds = useRuntimeSelector(
    (state) => state.workspaces[state.activeCwd]?.sessions ?? NO_OPEN_PANES,
    sameIds,
  );

  const toggleWorker = useCallback(
    (workerId: string, open: boolean) => {
      if (open) removePane(workerId);
      else void openSession(workerId, { focus: true });
    },
    [openSession, removePane],
  );

  if (workers.length === 0) return null;

  return (
    <section className="worker-strip" aria-label="Running sub-sessions">
      <div className="worker-strip-row" role="list">
        {workers.map((worker) => {
          const open = openIds.includes(worker.id);
          return (
            <div
              key={worker.id}
              role="listitem"
              data-open={open ? "true" : "false"}
              className={[
                "worker-tile",
                worker.attention ? "worker-tile-attention" : worker.busy ? "worker-tile-busy" : "",
                open ? "worker-tile-open" : "",
              ].join(" ")}
            >
              <button
                type="button"
                className="worker-tile-main"
                aria-pressed={open}
                aria-label={`${open ? "Close" : "Open"} sub-session ${worker.name}`}
                title={`${open ? "Close" : "Open"} ${worker.name} (${worker.id})`}
                onClick={() => toggleWorker(worker.id, open)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  toggleWorker(worker.id, open);
                }}
              >
                <span className="worker-tile-head">
                  <span className="worker-tile-name" title={worker.name}>{worker.name}</span>
                </span>
                <span className="worker-tile-detail" title={worker.detail}>{worker.detail}</span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
});
