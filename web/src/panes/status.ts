import type { Session } from "../../../clients/ts/src/index.ts";
import type { TranscriptState } from "../state/store";

export type StatusTone = "neutral" | "accent" | "warn" | "error" | "ok";

export interface SessionStatusInfo {
  label: string;
  tone: StatusTone;
  busy: boolean;
}

export function sessionStatus(
  session: Session,
  transcript?: Pick<TranscriptState, "pendingApprovals" | "pendingInputs" | "streaming" | "error">,
): SessionStatusInfo {
  if (transcript && transcript.pendingInputs.length > 0) {
    return { label: "input", tone: "accent", busy: true };
  }
  if (transcript && transcript.pendingApprovals.length > 0) {
    return { label: "approval", tone: "warn", busy: true };
  }
  if (session.status === "running" || Boolean(transcript?.streaming.turnId)) {
    return { label: "running", tone: "accent", busy: true };
  }
  if (session.status === "awaiting_approval") {
    return { label: "approval", tone: "warn", busy: true };
  }
  if (session.status === "awaiting_input") {
    return { label: "input", tone: "accent", busy: true };
  }
  if (session.status === "error" || transcript?.error) {
    return { label: "error", tone: "error", busy: false };
  }
  return { label: session.status || "idle", tone: "neutral", busy: false };
}
