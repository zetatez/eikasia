import { useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";
import { DiffView } from "../transcript/DiffView";
import { ErrorNote, useActiveSession, useRpcData } from "./common";

export function DiffPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const [staged, setStaged] = useState(context.staged === true);
  const { data, error, loading, reload } = useRpcData<{ diff: string }>(
    () => rpc("session.diff", { session_id: sessionId, staged }),
    [sessionId, staged],
  );
  if (!sessionId) {
    return (
      <Panel title="Workspace diff" onClose={closePanel}>
        <EmptyState title="No active thread" />
      </Panel>
    );
  }
  return (
    <Panel
      title="Workspace diff"
      subtitle={staged ? "Index vs HEAD" : "Working tree vs HEAD"}
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          <label className="checkbox-row">
            <input type="checkbox" checked={staged} onChange={(event) => setStaged(event.target.checked)} />
            <span>Staged only</span>
          </label>
          <button type="button" className="ghost" onClick={reload} disabled={loading}>
            Refresh
          </button>
        </div>
      }
    >
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow label="Reading git diff…" /> : null}
      {data && !data.diff?.trim() ? (
        <EmptyState title="No changes" body="The workspace matches HEAD." />
      ) : null}
      {data?.diff?.trim() ? <DiffView diff={data.diff} /> : null}
    </Panel>
  );
}
