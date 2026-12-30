import { useEffect, useState } from "react";
import type { PendingApproval } from "../api/web";
import { useRuntimeActions } from "../state/runtime";
import { HunkPreview, DiffView } from "./DiffView";
import { TranscriptIcon } from "./icons";
import { prettyJson } from "./utils";

type ApprovalDecision = "approve" | "deny" | "always";
type ApprovalScope = "once" | "session" | "project" | "user";

function isPatchApproval(approval: PendingApproval): boolean {
  return (
    approval.kind === "patch" ||
    Boolean(approval.patch_id) ||
    (Array.isArray(approval.hunks) && approval.hunks.length > 0 && approval.kind !== "tool")
  );
}

function riskTone(risk: string | undefined): "neutral" | "ok" | "warn" | "error" | "accent" {
  const value = (risk || "").toLowerCase();
  if (value === "critical" || value === "high") return "error";
  if (value === "medium") return "warn";
  if (value === "low") return "ok";
  return "neutral";
}

export function ApprovalCard({
  approval,
  sessionId,
}: {
  approval: PendingApproval;
  sessionId: string;
}) {
  const { rpc, dispatch, refreshApprovals, toast, notifyError } = useRuntimeActions();
  const patch = isPatchApproval(approval);
  const patchId = approval.patch_id ?? approval.approval_id;
  const hunks = Array.isArray(approval.hunks) ? approval.hunks : [];
  const [selectedHunks, setSelectedHunks] = useState<Set<number>>(
    () => new Set(hunks.map((hunk) => hunk.index)),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showReason, setShowReason] = useState(false);
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState<ApprovalScope>("once");
  const [showArgs, setShowArgs] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loadingPatch, setLoadingPatch] = useState(false);
  const [patchText, setPatchText] = useState("");

  useEffect(() => {
    setSelectedHunks(new Set(hunks.map((hunk) => hunk.index)));
    setBusy(null);
    setError(null);
    setShowReason(false);
    setReason("");
    setEditing(false);
    setPatchText("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approval.approval_id, approval.diff?.length, hunks.length]);

  const afterAccepted = async (message: string) => {
    toast("success", message);
    dispatch({ type: "approvals/remove", sessionId, approvalId: approval.approval_id });
    await refreshApprovals(sessionId);
  };

  const respondTool = async (decision: ApprovalDecision) => {
    setBusy(decision);
    setError(null);
    try {
      const result = await rpc<{ accepted: boolean }>("approval.respond", {
        session_id: sessionId,
        approval_id: approval.approval_id,
        decision,
        reason: decision === "deny" && reason.trim() ? reason.trim() : undefined,
        scope: decision === "always" ? scope : "once",
      });
      if (!result.accepted) {
        setError("This approval is no longer pending.");
        await refreshApprovals(sessionId);
        return;
      }
      await afterAccepted(
        decision === "approve"
          ? "Approved"
          : decision === "always"
            ? `Always allowed (${scope})`
            : "Denied",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, decision === "deny" ? "deny tool" : "approve tool");
    } finally {
      setBusy(null);
    }
  };

  const applyPatch = async () => {
    setBusy("apply");
    setError(null);
    try {
      const ordered = [...selectedHunks].sort((a, b) => a - b);
      const result = await rpc<{
        accepted: boolean;
        applied?: boolean;
        conflict?: boolean;
        message?: string | null;
      }>("patch.apply", {
        session_id: sessionId,
        patch_id: patchId,
        hunks: hunks.length > 0 && ordered.length < hunks.length ? ordered : undefined,
      });
      if (!result.accepted) {
        setError(result.message ?? "This patch is no longer pending.");
        await refreshApprovals(sessionId);
        return;
      }
      if (result.conflict) {
        setError(result.message ?? "The file changed after this patch was staged.");
        toast("warning", result.message ?? "Patch conflict");
      } else {
        toast("success", result.applied === false ? result.message ?? "Patch handled" : "Patch applied");
      }
      dispatch({ type: "approvals/remove", sessionId, approvalId: approval.approval_id });
      await refreshApprovals(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "apply patch");
    } finally {
      setBusy(null);
    }
  };

  const rejectPatch = async () => {
    setBusy("reject");
    setError(null);
    try {
      const result = await rpc<{ accepted: boolean }>("patch.reject", {
        session_id: sessionId,
        patch_id: patchId,
        reason: reason.trim() || undefined,
      });
      if (!result.accepted) {
        setError("This patch is no longer pending.");
        await refreshApprovals(sessionId);
        return;
      }
      await afterAccepted("Patch rejected");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "reject patch");
    } finally {
      setBusy(null);
    }
  };

  const beginRevise = async () => {
    setLoadingPatch(true);
    setError(null);
    try {
      const patchGet = await rpc<{ text: string; path: string }>("patch.get", {
        session_id: sessionId,
        patch_id: patchId,
      });
      setPatchText(patchGet.text ?? "");
      setEditing(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "load staged patch");
    } finally {
      setLoadingPatch(false);
    }
  };

  const saveRevise = async () => {
    setBusy("revise");
    setError(null);
    try {
      const result = await rpc<{ accepted: boolean; message?: string | null }>("patch.revise", {
        session_id: sessionId,
        patch_id: patchId,
        text: patchText,
      });
      if (!result.accepted) {
        setError(result.message ?? "This patch is no longer pending.");
        return;
      }
      setEditing(false);
      toast("success", "Patch revised; review the updated diff");
      await refreshApprovals(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "revise patch");
    } finally {
      setBusy(null);
    }
  };

  const toggleHunk = (index: number) => {
    setSelectedHunks((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const risks = approval.risk_categories ?? [];

  return (
    <section className={`approval-card ${patch ? "approval-patch" : "approval-tool"}`} aria-label="Pending approval">
      <header className="approval-head">
        <div className="row gap-sm wrap align-center">
          <span className="approval-icon" aria-hidden="true"><TranscriptIcon name="shield" /></span>
          <strong>{patch ? "Patch approval" : "Tool approval"}</strong>
          <span className="badge badge-neutral mono">{approval.tool || (patch ? "patch" : "tool")}</span>
          {approval.risk ? (
            <span className={`badge badge-${riskTone(approval.risk)}`}>{approval.risk} risk</span>
          ) : null}
          {approval.agent_name ? (
            <span className="badge badge-accent">from {approval.agent_name}</span>
          ) : null}
        </div>
        {approval.summary ? <p className="approval-summary">{approval.summary}</p> : null}
        {approval.path ? (
          <div className="mono small muted wrap-any">path: {approval.path}</div>
        ) : null}
      </header>

      {approval.reasons && approval.reasons.length > 0 ? (
        <ul className="approval-reasons">
          {approval.reasons.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : null}
      {approval.justification ? (
        <p className="approval-justification small">{approval.justification}</p>
      ) : null}
      {risks.length > 0 || approval.rule || approval.sandbox || approval.parsed_command ? (
        <div className="chip-list">
          {risks.map((item) => (
            <span key={item} className="chip mono">{item}</span>
          ))}
          {approval.rule ? (
            <span className="chip mono" title={approval.rule_source || "rule"}>
              rule: {approval.rule}
            </span>
          ) : null}
          {approval.rule_source ? <span className="chip">source: {approval.rule_source}</span> : null}
          {approval.sandbox ? <span className="chip">sandbox: {approval.sandbox}</span> : null}
          {approval.parsed_command ? (
            <span className="chip mono wrap-any">cmd: {approval.parsed_command}</span>
          ) : null}
        </div>
      ) : null}

      {approval.arguments && Object.keys(approval.arguments).length > 0 ? (
        <div className="approval-args">
          <button
            type="button"
            className="ghost tiny"
            onClick={() => setShowArgs((value) => !value)}
            aria-expanded={showArgs}
          >
            {showArgs ? "Hide arguments" : "Show arguments"}
          </button>
          {showArgs ? <pre className="tool-pre">{prettyJson(approval.arguments)}</pre> : null}
        </div>
      ) : null}

      {patch ? (
        editing ? (
          <div className="revise-box">
            <div className="row between gap-sm wrap">
              <strong className="small">Revise proposed file content</strong>
              <span className="mono small muted">{approval.path ?? patchId}</span>
            </div>
            <textarea
              className="mono revise-textarea"
              rows={14}
              value={patchText}
              onChange={(event) => setPatchText(event.target.value)}
            />
            <div className="row gap-sm wrap">
              <button type="button" className="ghost" disabled={busy !== null} onClick={() => setEditing(false)}>
                Cancel edit
              </button>
              <button type="button" className="primary" disabled={busy !== null} onClick={() => void saveRevise()}>
                {busy === "revise" ? "Saving…" : "Save revised patch"}
              </button>
            </div>
          </div>
        ) : hunks.length > 0 ? (
          <div className="hunk-list">
            {hunks.map((hunk) => (
              <HunkPreview
                key={hunk.index}
                index={hunk.index}
                header={hunk.header}
                path={hunk.path ?? undefined}
                lines={hunk.lines ?? []}
                selected={selectedHunks.has(hunk.index)}
                onToggle={() => toggleHunk(hunk.index)}
              />
            ))}
          </div>
        ) : approval.diff ? (
          <DiffView diff={approval.diff} />
        ) : (
          <p className="muted small">No diff preview was included for this patch.</p>
        )
      ) : approval.diff ? (
        <DiffView diff={approval.diff} />
      ) : null}

      {showReason || editing ? (
        !editing ? (
          <label className="field compact-field">
            <span>Reason (optional)</span>
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={patch ? "Why this change should not be applied" : "Why this tool call is denied"}
            />
          </label>
        ) : null
      ) : null}

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      {editing ? null : (
        <footer className="approval-actions">
          {patch ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={busy !== null || (hunks.length > 0 && selectedHunks.size === 0)}
                onClick={() => void applyPatch()}
              >
                {busy === "apply"
                  ? "Applying…"
                  : hunks.length > 0 && selectedHunks.size < hunks.length
                    ? `Apply ${selectedHunks.size}/${hunks.length} hunks`
                    : "Apply patch"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={busy !== null || loadingPatch}
                onClick={() => void beginRevise()}
              >
                {loadingPatch ? "Loading…" : "Revise…"}
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy !== null}
                onClick={() => void rejectPatch()}
              >
                {busy === "reject" ? "Rejecting…" : "Reject"}
              </button>
              <button
                type="button"
                className="ghost tiny"
                onClick={() => setShowReason((value) => !value)}
              >
                {showReason ? "Hide reason" : "Add reason"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="primary"
                disabled={busy !== null}
                onClick={() => void respondTool("approve")}
              >
                {busy === "approve" ? "Approving…" : "Approve"}
              </button>
              {approval.allow_always ? (
                <label className="inline-field">
                  <span className="muted small">Always for</span>
                  <select
                    value={scope}
                    disabled={busy !== null}
                    onChange={(event) => setScope(event.target.value as ApprovalScope)}
                  >
                    <option value="session">this session</option>
                    <option value="project">this project</option>
                    <option value="user">this user</option>
                    <option value="once">once</option>
                  </select>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy !== null || scope === "once"}
                    onClick={() => void respondTool("always")}
                  >
                    {busy === "always" ? "Saving…" : "Always allow"}
                  </button>
                </label>
              ) : null}
              <button
                type="button"
                className="danger"
                disabled={busy !== null}
                onClick={() => void respondTool("deny")}
              >
                {busy === "deny" ? "Denying…" : "Deny"}
              </button>
              <button
                type="button"
                className="ghost tiny"
                onClick={() => setShowReason((value) => !value)}
              >
                {showReason ? "Hide reason" : "Add reason"}
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  );
}
