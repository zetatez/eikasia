import { baseUrl, webFetch, EikasiaError } from "./client";
import type { Session, Event as SessionEvent } from "../../../clients/ts/src/index.ts";
import type { Keymap } from "../keymap";

export interface ThemeSlots {
  background?: string | null;
  normal?: string | null;
  comment?: string | null;
  string?: string | null;
  function?: string | null;
  error?: string | null;
  diff_add?: string | null;
  diff_delete?: string | null;
  panel?: string | null;
  stripe?: string | null;
  /** Quiet hairline tone; absent from older daemons, which only send ten slots. */
  border?: string | null;
}

export interface ThemePalette {
  name: string;
  description: string;
  slots: ThemeSlots;
}

export interface WebThemes {
  current: string;
  presets: ThemePalette[];
  custom: ThemePalette[];
}

export interface WebConfig {
  version: string;
  config_path?: string;
  /** Resolved shared TUI/Web keymap (defaults + `[keys]` overrides). */
  keymap?: Keymap;
  themes?: WebThemes;
  layouts: { enabled: string[]; default: string };
  /** Effective model for sessions without an explicit pin (execute role, then daemon default). */
  default_model?: string;
  /** Configured `plan` role model, when it differs from the execute/default fallback. */
  plan_default_model?: string | null;
  images: { max_prompt_images: number; max_image_bytes: number };
  features: Record<string, boolean>;
}

export interface WebProbe {
  web: boolean;
  authenticated: boolean;
  version: string;
  csrf: string;
}

export interface UploadedImage {
  blob: string;
  mime: string;
  bytes: number;
  name?: string;
}

export interface BrowseEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  git: boolean;
}

export interface BrowsePlace {
  label: string;
  path: string;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  entries: BrowseEntry[];
  truncated: boolean;
  places: BrowsePlace[];
}

export interface SharedWorkspace {
  sessions: string[];
  focused: string | null;
  layout: string | null;
}

export interface PendingApproval {
  approval_id: string;
  call_id?: string;
  tool: string;
  summary: string;
  arguments?: Record<string, unknown>;
  diff?: string | null;
  hunks?: Array<{
    index: number;
    header: string;
    lines: string[];
    path?: string | null;
  }>;
  risk?: string;
  risk_categories?: string[];
  reasons?: string[];
  rule?: string | null;
  justification?: string | null;
  rule_source?: string;
  sandbox?: string;
  parsed_command?: string | null;
  allow_always?: boolean;
  scopes?: string[];
  agent_id?: string | null;
  agent_name?: string | null;
  diagnostics?: unknown[];
  session_id?: string;
  session_name?: string;
  kind?: string;
  created_ms?: number;
  patch_id?: string;
  path?: string;
}

export interface InputQuestion {
  id: string;
  header?: string;
  question: string;
  options: Array<{ label: string; description?: string }>;
}

export interface PendingInput {
  input_id: string;
  call_id?: string;
  questions: InputQuestion[];
  session_id?: string;
  created_ms?: number;
}

export class WebLoginError extends EikasiaError {
  readonly retryAfter?: number;

  constructor(message: string, status: number, code: string, retryAfter?: number) {
    super(message, status, code);
    this.name = "WebLoginError";
    this.retryAfter = retryAfter;
  }
}

async function decodeError(response: Response, fallback: string): Promise<EikasiaError> {
  let code = "http_error";
  let message = `${fallback}: HTTP ${response.status}`;
  try {
    const data = (await response.json()) as { error?: string; message?: string };
    if (typeof data.error === "string") code = data.error;
    if (typeof data.message === "string") message = data.message;
    else if (typeof data.error === "string") message = data.error;
  } catch {
    // keep status-based message
  }
  const retryHeader = response.headers?.get?.("retry-after");
  if (response.status === 429) {
    const retryAfter = retryHeader ? Number(retryHeader) : undefined;
    const seconds = Number.isFinite(retryAfter) && (retryAfter ?? 0) > 0 ? retryAfter : 60;
    return new WebLoginError(message || "Too many login attempts", 429, "rate_limited", seconds);
  }
  return new EikasiaError(message, response.status, code);
}

async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await webFetch(`${baseUrl()}${path}`, init);
  if (!response.ok) throw await decodeError(response, path);
  return (await response.json()) as T;
}

export function probeSession(): Promise<WebProbe> {
  return jsonRequest<WebProbe>("/web/session");
}

export async function login(password: string): Promise<{ ok: boolean; expires_at: number }> {
  const response = await webFetch(`${baseUrl()}/web/login`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) {
    const err = await decodeError(response, "/web/login");
    throw err;
  }
  return (await response.json()) as { ok: boolean; expires_at: number };
}

export function logout(): Promise<{ ok: boolean }> {
  return jsonRequest("/web/logout", { method: "POST", headers: { accept: "application/json" } });
}

export function fetchWebConfig(): Promise<WebConfig> {
  return jsonRequest<WebConfig>("/web/config");
}

export async function uploadImage(file: File | Blob, name?: string): Promise<UploadedImage> {
  const headers: Record<string, string> = {
    accept: "application/json",
  };
  // Leave Content-Type unset when the browser cannot guess a MIME type: the
  // daemon sniffs the bytes itself, and an explicit octet-stream would be
  // rejected before sniffing.
  if (file.type) headers["content-type"] = file.type;
  const fileName = name ?? (typeof File !== "undefined" && file instanceof File ? file.name : undefined);
  if (fileName) headers["X-Eikasia-Filename"] = fileName.slice(0, 128);
  const response = await webFetch(`${baseUrl()}/web/uploads`, {
    method: "POST",
    headers,
    body: file,
  });
  if (!response.ok) throw await decodeError(response, "/web/uploads");
  return (await response.json()) as UploadedImage;
}

/**
 * Best-effort draft save that survives page unload. `fetch(..., {keepalive})`
 * lets the request outlive the document, unlike the regular RPC helper.
 */
export function flushDraftKeepalive(sessionId: string, text: string): void {
  if (typeof fetch !== "function") return;
  try {
    void webFetch(`${baseUrl()}/rpc`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        id: 0,
        method: "draft.set",
        params: { session_id: sessionId, text },
      }),
    }).catch(() => undefined);
  } catch {
    // Best effort only: a failed unload save must never block navigation.
  }
}

export function blobUrl(sessionId: string, blob: string): string {
  return `${baseUrl()}/api/v1/blob/${encodeURIComponent(sessionId)}/${encodeURIComponent(blob)}`;
}

export type { Session, SessionEvent };
