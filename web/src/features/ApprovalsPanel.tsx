import { useMemo } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import type { PendingApproval } from "../api/web";
import { useRuntimeActions } from "../state/runtime";
import { ApprovalCard } from "../transcript/ApprovalCard";
import { ErrorNote, relativeTime, useRpcData } from "./common";

interface ApprovalRow {
  session_id: string;
  session_name: string;
  approval_id: string;
  kind: string;
  tool: string;
  summary: string;
  agent_name?: string;
  created_ms?: number;
}

export function ApprovalsPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel, openPanel } = useRuntimeActions();
  const sessionId = typeof context.sessionId === "string" ? context.sessionId : undefined;
  const { data, error, loading, reload } = useRpcData<{ approvals: ApprovalRow[] }>(
    () => rpc("approval.list", sessionId ? { session_id: sessionId } : {}),
    [sessionId],
  );
  const approvals = useMemo(() => data?.approvals ?? [], [data]);

  return (
    <Panel
      title="Approvals"
      subtitle={sessionId ? "This thread" : "All threads"}
      size="wide"
      onClose={closePanel}
      footer={<button type="button" className="ghost small-button" onClick={reload}>Refresh</button>}
    >
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow /> : null}
      {data && approvals.length === 0 ? <EmptyState title="No pending approvals" body="Tool calls and staged patches that need your decision appear here." /> : null}
      <div className="pending-dock" style={{ position: "static", maxHeight: "none", boxShadow: "none", border: "none", background: "transparent", padding: 0 }}>
        {approvals.map((row) => {
          const approval = {
            approval_id: row.approval_id,
            kind: row.kind,
            patch_id: row.kind === "patch" ? row.approval_id : undefined,
            tool: row.tool,
            summary: row.summary,
            agent_name: row.agent_name,
            session_id: row.session_id,
            session_name: row.session_name,
            created_ms: row.created_ms ?? Date.now(),
          } as PendingApproval;
          return (
            <div key={`${row.session_id}-${row.approval_id}`} className="approval-wrap">
              <div className="row between gap-sm wrap small muted">
                <button type="button" className="link-button" onClick={() => openPanel("details", { sessionId: row.session_id })}>
                  {row.session_name || row.session_id.slice(0, 8)}
                </button>
                <span>{row.created_ms ? relativeTime(row.created_ms) : ""}</span>
              </div>
              <ApprovalCard approval={approval} sessionId={row.session_id} />
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
