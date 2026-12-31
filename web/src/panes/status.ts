import type { Session } from "../../../clients/ts/src/index.ts";
import type { TranscriptState } from "../state/store";

export type StatusTone = "neutral" | "accent" | "warn" | "error" | "ok";

export interface SessionStatusInfo {
  label: string;
  tone: StatusTone;
  busy: boolean;
  /** Human readable state for the dot title/aria-label, aligned with the TUI. */
  statusText: string;
}

export function sessionStatus(
  session: Session,
  transcript?: Pick<TranscriptState, "pendingApprovals" | "pendingInputs" | "streaming" | "error">,
): SessionStatusInfo {
  if (transcript && transcript.pendingInputs.length > 0) {
    return { label: "input", tone: "accent", busy: true, statusText: "Awaiting input" };
  }
  if (transcript && transcript.pendingApprovals.length > 0) {
    return { label: "approval", tone: "warn", busy: true, statusText: "Awaiting approval" };
  }
  if (session.status === "running" || Boolean(transcript?.streaming.turnId)) {
    return { label: "running", tone: "accent", busy: true, statusText: "Running" };
  }
  if (session.status === "awaiting_approval") {
    return { label: "approval", tone: "warn", busy: true, statusText: "Awaiting approval" };
  }
  if (session.status === "awaiting_input") {
    return { label: "input", tone: "accent", busy: true, statusText: "Awaiting input" };
  }
  if (session.status === "error" || transcript?.error) {
    return { label: "error", tone: "error", busy: false, statusText: "Error" };
  }
  if (session.status === "paused") {
    return { label: "paused", tone: "neutral", busy: false, statusText: "Paused" };
  }
  // Idle marks a finished turn in the TUI: green once read, matching composer
  // success, and distinct from running (accent) and error (error).
  return {
    label: session.status || "idle",
    tone: "ok",
    busy: false,
    statusText: "Finished",
  };
}
