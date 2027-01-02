import type {
  Session,
  Event as SessionEvent,
  Notification,
  CustomCommand,
  PluginCommandInfo,
} from "../../../clients/ts/src/index.ts";
import type {
  PendingApproval,
  PendingInput,
  SharedWorkspace,
  WebConfig,
} from "../api/web";
import type { PluginUiContribution } from "../plugins/contributions";
import { loadPrefs } from "./prefs";

export type AuthState = "probing" | "unauthenticated" | "authenticated";
export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

export interface ProjectRow {
  id: string;
  kind: string;
  name: string;
  root: string;
  coordinator_id?: string | null;
}

export interface WorkspaceState {
  sessions: string[];
  focused: string | null;
  layout: string | null;
  loaded: boolean;
  dirty: boolean;
}

export interface GoalState {
  text: string;
  done?: boolean;
  status?: string;
  created_at?: number;
  updated_at?: number;
}

export interface ToolStatus {
  running: boolean;
  startedAt?: number;
  ok?: boolean;
  denied?: boolean;
  durationMs?: number;
}

export interface SubagentState {
  id: string;
  name: string;
  callId?: string;
  parentTurnId?: string;
  status: "running" | "completed" | "failed";
  ok?: boolean;
  startedAt: number;
  completedAt?: number;
  result?: string;
  error?: string;
  events?: Array<Record<string, any>>;
  reasoning?: string;
  text?: string;
}

export interface ProjectCounts {
  project_id: string;
  sessions: number;
  running: number;
  queued: number;
  attention: number;
}

export interface TranscriptState {
  session: Session | null;
  events: SessionEvent[];
  hasMore: boolean;
  queued: string[];
  goal: GoalState | null;
  loaded: boolean;
  loading: boolean;
  streaming: { turnId: string | null; text: string; reasoning: string };
  toolStatus: Record<string, ToolStatus>;
  pendingApprovals: PendingApproval[];
  pendingInputs: PendingInput[];
  btw: {
    btwId?: string;
    question: string;
    text: string;
    error?: string;
    done: boolean;
  } | null;
  memorySuggestion: { text: string; source: string } | null;
  subagents: Record<string, SubagentState>;
  error?: string;
}

/** A one-shot request from a command or panel that inserts text or attaches
 * workspace images to the composer of a session. */
export interface ComposerSignal {
  nonce: number;
  sessionId: string;
  images?: string[];
  clearImages?: boolean;
}

export interface Toast {
  id: number;
  kind: "info" | "error" | "success" | "warning";
  message: string;
}

export interface PluginPanelState {
  plugin: string;
  id: string;
  surface: string;
  title: string;
}

export interface HistoryJump {
  sessionId: string;
  seq: number;
  nonce: number;
}

export interface UiState {
  panel: string | null;
  panelContext: Record<string, unknown>;
  paletteOpen: boolean;
  railOpen: boolean;
  terminalOpen: boolean;
  search: string;
  pluginPanel: PluginPanelState | null;
  historyJump: HistoryJump | null;
  /** Sequence for rewind-scope, set while a picker sub-mode is open. */
  pendingRewind?: number | null;
  /** Sequence for revert-confirm/message-actions, set on picker open. */
  pendingMessageSeq?: number | null;
}

export interface AppState {
  auth: AuthState;
  probeVersion: string;
  config: WebConfig | null;
  connection: ConnectionState;
  sessions: Session[];
  projects: ProjectRow[];
  projectCounts: ProjectCounts[];
  includeArchived: boolean;
  workspaces: Record<string, WorkspaceState>;
  activeCwd: string;
  transcripts: Record<string, TranscriptState>;
  drafts: Record<string, string>;
  toasts: Toast[];
  status: string;
  error: string | null;
  customCommands: CustomCommand[];
  pluginCommands: PluginCommandInfo[];
  /** Validated declarative Web UI contributions from enabled, healthy plugins. */
  pluginContributions: PluginUiContribution[];
  ui: UiState;
  processes: { version: number; streams: Record<string, string> };
  composerSignal: ComposerSignal | null;
  nextToastId: number;
  /** Last SSE event sequence used to resynchronise missed ranges. */
  eventStreamOpened: number;
}

export function emptyTranscript(session: Session | null = null): TranscriptState {
  return {
    session,
    events: [],
    hasMore: false,
    queued: [],
    goal: null,
    loaded: false,
    loading: false,
    streaming: { turnId: null, text: "", reasoning: "" },
    toolStatus: {},
    pendingApprovals: [],
    pendingInputs: [],
    btw: null,
    memorySuggestion: null,
    subagents: {},
  };
}

export function initialAppState(): AppState {
  return {
    auth: "probing",
    probeVersion: "",
    config: null,
    connection: "closed",
    sessions: [],
    projects: [],
    projectCounts: [],
    includeArchived: false,
    workspaces: {},
    activeCwd: "",
    transcripts: {},
    drafts: {},
    toasts: [],
    status: "",
    error: null,
    customCommands: [],
    pluginCommands: [],
    pluginContributions: [],
    ui: {
      panel: null,
      panelContext: {},
      paletteOpen: false,
      // Closed on a first visit; the stored preference remembers a manual toggle.
      railOpen: loadPrefs().railOpen,
      terminalOpen: false,
      search: "",
      pluginPanel: null,
      historyJump: null,
      pendingRewind: null,
      pendingMessageSeq: null,
    },
    processes: { version: 0, streams: {} },
    composerSignal: null,
    nextToastId: 1,
    eventStreamOpened: 0,
  };
}

export function sortEvents(events: SessionEvent[]): SessionEvent[] {
  return [...events].sort((a, b) => a.seq - b.seq);
}

/**
 * Store retention cap for loaded transcript history. It is much larger than
 * the 2000-row baseline so repeated `loadOlder` pages (200 rows each) never
 * push an already-loaded middle range out of the array; trimming only ever
 * drops the oldest end, keeping the retained seq range contiguous.
 */
export const TRANSCRIPT_STORE_WINDOW = 20000;

export function windowEvents(
  events: SessionEvent[],
  limit = TRANSCRIPT_STORE_WINDOW,
): SessionEvent[] {
  if (events.length <= limit) return events;
  return events.slice(events.length - limit);
}

export function mergeEventsWindowed(
  existing: SessionEvent[],
  incoming: SessionEvent[],
  _preserveHead = 0,
): { events: SessionEvent[]; trimmed: boolean } {
  const merged = mergeEventsRaw(existing, incoming);
  if (merged.length <= TRANSCRIPT_STORE_WINDOW) {
    return { events: merged, trimmed: false };
  }
  // Overflow trims only the oldest rows: the retained range stays a
  // contiguous suffix, so no middle interval is ever skipped.
  return { events: merged.slice(merged.length - TRANSCRIPT_STORE_WINDOW), trimmed: true };
}

/** Merge persisted events by seq, dropping duplicates and keeping order. */
export function mergeEvents(existing: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  return mergeEventsWindowed(existing, incoming).events;
}

export interface TranscriptIndex {
  /** `tool_result` payloads keyed by the call they answer. */
  toolResults: Map<string, Record<string, any>>;
  /** First `tool_call` per call id, mirroring the previous `events.find(...)`. */
  toolCallsById: Map<string, SessionEvent>;
  /** Seqs of `tool_result`s whose call id has a `tool_call` (folded into the card). */
  matchedResultSeq: Set<number>;
  /** Every call row per call id in window order (usually one). */
  callsByCallId: Map<string, SessionEvent[]>;
  /** Result rows per call id in window order; the newest payload feeds `toolResults`. */
  resultsByCallId: Map<string, Array<{ seq: number; payload: Record<string, any> }>>;
}

/**
 * Incrementally derived lookups for one `events` array. The index keeps the
 * identity of the array it was built from plus the identity of its first and
 * last row: appends, prepends and store-window trims only touch the rows that
 * actually entered or left, so streaming a single event is O(1) per event
 * instead of an O(n) rebuild (n capped at TRANSCRIPT_STORE_WINDOW).
 */
export interface TranscriptIndexCache {
  events: SessionEvent[];
  head: SessionEvent | undefined;
  tail: SessionEvent | undefined;
  index: TranscriptIndex;
}

function emptyIndex(): TranscriptIndex {
  return {
    toolResults: new Map<string, Record<string, any>>(),
    toolCallsById: new Map<string, SessionEvent>(),
    matchedResultSeq: new Set<number>(),
    callsByCallId: new Map<string, SessionEvent[]>(),
    resultsByCallId: new Map<string, Array<{ seq: number; payload: Record<string, any> }>>(),
  };
}

function callIdOf(event: SessionEvent): string | null {
  if (event.kind !== "tool_call" && event.kind !== "tool_result") return null;
  const callId = (event.payload as Record<string, any>)?.call_id;
  return typeof callId === "string" ? callId : null;
}

/** Remove the lookup contributions of one event that left the window. */
function dropFromIndex(index: TranscriptIndex, event: SessionEvent): void {
  const callId = callIdOf(event);
  if (!callId) return;
  if (event.kind === "tool_result") {
    index.matchedResultSeq.delete(event.seq);
    const results = index.resultsByCallId.get(callId);
    if (results) {
      const position = results.findIndex((item) => item.seq === event.seq);
      if (position >= 0) results.splice(position, 1);
      const latest = results[results.length - 1];
      if (latest) index.toolResults.set(callId, latest.payload);
      else {
        index.resultsByCallId.delete(callId);
        index.toolResults.delete(callId);
      }
    }
  } else {
    const list = index.callsByCallId.get(callId);
    if (list) {
      const position = list.indexOf(event);
      if (position >= 0) list.splice(position, 1);
      if (list.length === 0) index.callsByCallId.delete(callId);
    }
    if (index.toolCallsById.get(callId) === event) {
      const next = index.callsByCallId.get(callId)?.[0];
      if (next) {
        index.toolCallsById.set(callId, next);
      } else {
        index.toolCallsById.delete(callId);
        // With no call row left in the window, its results must render
        // standalone again instead of staying folded into a card.
        const results = index.resultsByCallId.get(callId);
        if (results) {
          for (const item of results) index.matchedResultSeq.delete(item.seq);
          // `toolResults` exists only to hydrate a `tool_call` card; with no
          // call in the window it must not retain an orphaned payload.
          index.toolResults.delete(callId);
        }
      }
    }
  }
}

/**
 * Add the lookup contributions of one event that entered the window.
 * `prepend` means the event sits before every row already in the index.
 */
function addToIndex(index: TranscriptIndex, event: SessionEvent, prepend = false): void {
  const callId = callIdOf(event);
  if (!callId) return;
  if (event.kind === "tool_result") {
    let results = index.resultsByCallId.get(callId);
    if (!results) {
      results = [];
      index.resultsByCallId.set(callId, results);
    }
    const payload = event.payload as Record<string, any>;
    if (prepend) results.unshift({ seq: event.seq, payload });
    else results.push({ seq: event.seq, payload });
    if (index.toolCallsById.has(callId)) index.matchedResultSeq.add(event.seq);
    // The newest row in window order wins; an older prepended result only
    // supplies the payload when no later result is present.
    if (!prepend || results.length === 1) index.toolResults.set(callId, payload);
    else index.toolResults.set(callId, results[results.length - 1].payload);
  } else {
    let list = index.callsByCallId.get(callId);
    if (!list) {
      list = [];
      index.callsByCallId.set(callId, list);
    }
    if (prepend) list.unshift(event);
    else list.push(event);
    if (prepend || !index.toolCallsById.has(callId)) {
      index.toolCallsById.set(callId, event);
      // A tool_result may have arrived before its tool_call (out-of-order
      // stream); now that the call is in the window it folds the result.
      const results = index.resultsByCallId.get(callId);
      if (results) {
        for (const item of results) index.matchedResultSeq.add(item.seq);
        const latest = results[results.length - 1];
        if (latest) index.toolResults.set(callId, latest.payload);
      }
    }
  }
}

export function rebuildTranscriptIndex(events: SessionEvent[]): TranscriptIndexCache {
  const index = emptyIndex();
  for (const event of events) addToIndex(index, event);
  const cache: TranscriptIndexCache = {
    events,
    head: events[0],
    tail: events[events.length - 1],
    index,
  };
  return cache;
}

/**
 * Return the lookup index for `events`, reusing the previous cache when the
 * array only grew/shrunk at its ends (append, prepend, window trim).
 * O(1) for an append, O(|removed|) for a trim, O(n) only on a reset or when
 * an event in the middle was replaced.
 */
export function transcriptIndexFor(
  events: SessionEvent[],
  previous?: TranscriptIndexCache | null,
): TranscriptIndexCache {
  if (previous && previous.events === events) return previous;
  if (!events.length) return rebuildTranscriptIndex(events);
  if (!previous || previous.events.length === 0) return rebuildTranscriptIndex(events);
  const old = previous.events;
  const head = events[0];
  const tail = events[events.length - 1];
  const oldHead = old[0];
  // Append at the tail: the whole old array is a prefix of the new one.
  if (oldHead === head && events.length > old.length && events[old.length - 1] === previous.tail) {
    for (let i = old.length; i < events.length; i += 1) addToIndex(previous.index, events[i]);
    previous.events = events;
    previous.head = head;
    previous.tail = tail;
    return previous;
  }
  // Prepend at the head: the whole old array is a suffix of the new one.
  if (previous.tail === tail && events.length > old.length && events[events.length - old.length] === oldHead) {
    const offset = events.length - old.length;
    // Walk backwards so each unshift leaves the oldest row at the front.
    for (let i = offset - 1; i >= 0; i -= 1) addToIndex(previous.index, events[i], true);
    previous.events = events;
    previous.head = head;
    previous.tail = tail;
    return previous;
  }
  // Store-window trim (optionally combined with an append): the new array
  // starts at a row still present in the old one and shares a contiguous
  // overlap. Verify the overlap row-for-row; a middle replacement rebuilds.
  {
    const start = old.indexOf(head);
    if (start >= 0) {
      const shared = Math.min(old.length - start, events.length);
      let identical = old[start + shared - 1] === events[shared - 1];
      if (identical) {
        for (let i = 0; i < shared; i += 1) {
          if (old[start + i] !== events[i]) {
            identical = false;
            break;
          }
        }
      }
      if (!identical) {
        // fall through to a full rebuild
      } else {
        for (let i = 0; i < start; i += 1) dropFromIndex(previous.index, old[i]);
        for (let i = start + shared; i < old.length; i += 1) dropFromIndex(previous.index, old[i]);
        for (let i = shared; i < events.length; i += 1) addToIndex(previous.index, events[i]);
        previous.events = events;
        previous.head = head;
        previous.tail = tail;
        return previous;
      }
    }
  }
  return rebuildTranscriptIndex(events);
}

function mergeEventsRaw(existing: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return sortIncoming(incoming);
  // Fast path: both runs are already sorted and strictly after each other.
  const existingSorted = isSorted(existing);
  const incomingSorted = isSorted(incoming);
  if (existingSorted && incomingSorted) {
    const exLast = existing[existing.length - 1].seq;
    const inFirst = incoming[0].seq;
    if (inFirst > exLast) {
      return [...existing, ...incoming];
    }
    const exFirst = existing[0].seq;
    const inLast = incoming[incoming.length - 1].seq;
    if (inLast < exFirst) {
      return [...incoming, ...existing];
    }
    return mergeSorted(existing, incoming);
  }
  // Out-of-order batches fall back to the map + sort path, keeping existing rows.
  const bySeq = new Map<number, SessionEvent>();
  for (const event of existing) bySeq.set(event.seq, event);
  for (const event of incoming) {
    if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function sortIncoming(events: SessionEvent[]): SessionEvent[] {
  if (isSorted(events)) return events;
  return [...events].sort((a, b) => a.seq - b.seq);
}

function isSorted(events: SessionEvent[]): boolean {
  for (let i = 1; i < events.length; i += 1) {
    if (events[i].seq < events[i - 1].seq) return false;
  }
  return true;
}

/** O(n) merge of two seq-sorted runs; on duplicate seq the existing row wins. */
function mergeSorted(existing: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  const out: SessionEvent[] = [];
  let i = 0;
  let j = 0;
  while (i < existing.length && j < incoming.length) {
    const a = existing[i];
    const b = incoming[j];
    if (a.seq < b.seq) {
      out.push(a);
      i += 1;
    } else if (b.seq < a.seq) {
      out.push(b);
      j += 1;
    } else {
      out.push(a);
      i += 1;
      j += 1;
    }
  }
  while (i < existing.length) out.push(existing[i++]);
  while (j < incoming.length) out.push(incoming[j++]);
  return out;
}

export function pendingInputsFromEvents(events: SessionEvent[]): PendingInput[] {
  const answered = new Set<string>();
  const required = new Map<string, PendingInput>();
  for (const event of events) {
    const p = event.payload as Record<string, any>;
    if (event.kind === "input_answered" && typeof p.input_id === "string") {
      answered.add(p.input_id);
    } else if (event.kind === "input_required" && typeof p.input_id === "string") {
      required.set(p.input_id, {
        input_id: p.input_id,
        call_id: p.call_id,
        questions: Array.isArray(p.questions) ? p.questions : [],
      });
    }
  }
  for (const id of answered) required.delete(id);
  return [...required.values()];
}

export function pendingApprovalsFromEvents(
  events: SessionEvent[],
  sessionId: string,
): PendingApproval[] {
  const resolved = new Set<string>();
  const pending = new Map<string, PendingApproval>();
  for (const event of events) {
    const p = event.payload as Record<string, any>;
    if (event.kind === "approval_resolved" && typeof p.approval_id === "string") {
      resolved.add(p.approval_id);
    } else if (event.kind === "approval_required" && typeof p.approval_id === "string") {
      pending.set(p.approval_id, {
        ...p,
        approval_id: p.approval_id,
        tool: p.tool ?? "",
        summary: p.summary ?? "",
        session_id: sessionId,
      } as PendingApproval);
    }
  }
  for (const id of resolved) pending.delete(id);
  return [...pending.values()];
}

export interface ApprovalListRow {
  session_id: string;
  session_name?: string;
  approval_id: string;
  kind?: string;
  tool: string;
  summary: string;
  agent_name?: string;
  created_ms?: number;
}

/** Overlay listed approvals onto the event-derived cards, keeping richer details. */
export function mergeApprovalList(
  current: PendingApproval[],
  listed: ApprovalListRow[],
  sessionId: string,
): PendingApproval[] {
  const byId = new Map(current.map((item) => [item.approval_id, item]));
  for (const row of listed) {
    if (row.session_id !== sessionId) continue;
    const existing = byId.get(row.approval_id);
    byId.set(row.approval_id, {
      ...(existing ?? {}),
      approval_id: row.approval_id,
      tool: row.tool || existing?.tool || "",
      summary: row.summary || existing?.summary || "",
      kind: row.kind,
      session_id: row.session_id,
      session_name: row.session_name,
      created_ms: row.created_ms,
    } as PendingApproval);
  }
  return [...byId.values()].sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));
}

export type Action =
  | { type: "auth/set"; auth: AuthState; version?: string }
  | { type: "config/set"; config: WebConfig }
  | { type: "connection/set"; connection: ConnectionState }
  | { type: "eventStream/opened" }
  | { type: "sessions/set"; sessions: Session[]; projects: ProjectRow[]; counts?: ProjectCounts[] }
  | { type: "sessions/archived"; include: boolean }
  | { type: "session/upsert"; session: Session }
  | { type: "session/remove"; sessionId: string }
  | { type: "session/reset"; sessionId: string }
  | { type: "workspace/load"; cwd: string; workspace: SharedWorkspace }
  | { type: "workspace/update"; cwd: string; patch: Partial<WorkspaceState> }
  | { type: "workspace/markSaved"; cwd: string; workspace: SharedWorkspace }
  | { type: "cwd/set"; cwd: string }
  | {
      type: "transcript/attach";
      sessionId: string;
      session: Session | null;
      events: SessionEvent[];
      hasMore: boolean;
      queued: string[];
      goal: GoalState | null;
      since?: boolean;
      older?: boolean;
    }
  | { type: "transcript/loading"; sessionId: string; loading: boolean; error?: string }
  | { type: "transcript/event"; event: SessionEvent }
  | { type: "transcript/events"; sessionId: string; events: SessionEvent[]; hasMore?: boolean }
  | { type: "transcript/delta"; sessionId: string; turnId?: string; delta?: string; reasoning?: string }
  | { type: "transcript/messageReset"; sessionId: string }
  | { type: "transcript/turnStarted"; sessionId: string; turnId: string }
  | { type: "transcript/turnCompleted"; sessionId: string; turnId?: string; error?: { code?: string; message?: string } | null }
  | { type: "transcript/queued"; sessionId: string; text: string }
  | { type: "transcript/queuedCleared"; sessionId: string }
  | { type: "transcript/queuedSet"; sessionId: string; queued: string[] }
  | { type: "transcript/queuedRemoved"; sessionId: string; index: number }
  | { type: "transcript/release"; sessionId: string }
  | { type: "transcript/goal"; sessionId: string; goal: GoalState | null }
  | { type: "transcript/toolStarted"; sessionId: string; callId: string }
  | { type: "transcript/toolCompleted"; sessionId: string; callId: string; ok: boolean; denied?: boolean; durationMs?: number }
  | { type: "approvals/set"; sessionId: string; approvals: PendingApproval[] }
  | { type: "approvals/upsert"; sessionId: string; approval: PendingApproval }
  | { type: "approvals/remove"; sessionId: string; approvalId: string }
  | { type: "inputs/upsert"; sessionId: string; input: PendingInput }
  | { type: "inputs/remove"; sessionId: string; inputId: string }
  | { type: "transcript/btwStarted"; sessionId: string; btwId?: string; question: string }
  | { type: "transcript/btwDelta"; sessionId: string; btwId?: string; delta: string }
  | { type: "transcript/btwCompleted"; sessionId: string; btwId?: string; text?: string; error?: string }
  | { type: "transcript/btwDismiss"; sessionId: string }
  | { type: "memory/suggested"; sessionId: string; text: string; source: string }
  | { type: "memory/dismiss"; sessionId: string }
  | { type: "process/chunk"; processId: string; chunk: string }
  | { type: "process/sync" }
  | { type: "transcript/subagentStarted"; sessionId: string; agentId: string; name: string; callId?: string; parentTurnId?: string }
  | {
      type: "transcript/subagentCompleted";
      sessionId: string;
      agentId: string;
      name?: string;
      callId?: string;
      ok: boolean;
      result?: string;
      error?: string;
    }
  | {
      type: "composer/insert";
      sessionId: string;
      text?: string;
      images?: string[];
      replace?: boolean;
      clearImages?: boolean;
    }
  | { type: "draft/set"; sessionId: string; text: string }
  | { type: "toast/push"; kind: Toast["kind"]; message: string }
  | { type: "toast/dismiss"; id: number }
  | { type: "status/set"; status: string }
  | { type: "error/set"; error: string | null }
  | { type: "commands/set"; custom: CustomCommand[]; plugin: PluginCommandInfo[] }
  | { type: "plugin/contributions"; contributions: PluginUiContribution[] }
  | { type: "ui/patch"; patch: Partial<UiState> }
  | { type: "ui/panel"; panel: string | null; context?: Record<string, unknown>; pluginPanel?: PluginPanelState | null }
  | { type: "ui/historyJump"; sessionId: string; seq: number }
  | { type: "plugin/uiClose"; plugin: string; id: string };

function ensureTranscript(state: AppState, sessionId: string): TranscriptState {
  return state.transcripts[sessionId] ?? emptyTranscript(state.sessions.find((s) => s.id === sessionId) ?? null);
}

function updateTranscript(
  state: AppState,
  sessionId: string,
  update: (transcript: TranscriptState) => TranscriptState,
): AppState {
  const current = ensureTranscript(state, sessionId);
  const next = update(current);
  if (next === current) return state;
  return { ...state, transcripts: { ...state.transcripts, [sessionId]: next } };
}

function upsertSessionList(sessions: Session[], session: Session): Session[] {
  const index = sessions.findIndex((s) => s.id === session.id);
  if (index === -1) return [...sessions, session];
  const next = [...sessions];
  next[index] = session;
  return next;
}

function handleEventAdded(transcript: TranscriptState, event: SessionEvent): TranscriptState {
  // Fast path: a single event newer than the tail is append-only; skip the
  // O(n) map + sort that mergeEvents needs for out-of-order batches.
  const rawEvents =
    transcript.events.length === 0
      ? [event]
      : (() => {
          const lastSeq = transcript.events[transcript.events.length - 1].seq;
          if (event.seq > lastSeq) return [...transcript.events, event];
          const existingIndex = transcript.events.findIndex((item) => item.seq === event.seq);
          // mergeEvents keeps the existing event when a seq collides.
          if (existingIndex >= 0) return transcript.events;
          return mergeEvents(transcript.events, [event]);
        })();
  const trimmed = rawEvents.length > TRANSCRIPT_STORE_WINDOW;
  const events = trimmed ? rawEvents.slice(rawEvents.length - TRANSCRIPT_STORE_WINDOW) : rawEvents;
  const hasMore = transcript.hasMore || trimmed;
  const p = event.payload as Record<string, any>;
  let { pendingApprovals, pendingInputs, streaming, toolStatus } = transcript;
  if (event.kind === "approval_resolved" && typeof p.approval_id === "string") {
    pendingApprovals = pendingApprovals.filter((a) => a.approval_id !== p.approval_id);
  } else if (event.kind === "approval_required" && typeof p.approval_id === "string") {
    const existing = pendingApprovals.find((a) => a.approval_id === p.approval_id);
    const next = {
      ...(existing ?? {}),
      ...p,
      approval_id: p.approval_id,
      tool: p.tool ?? existing?.tool ?? "",
      summary: p.summary ?? existing?.summary ?? "",
      session_id: event.session_id,
      kind: "tool",
      created_ms: existing?.created_ms ?? event.ts,
    } as PendingApproval;
    pendingApprovals = [
      ...pendingApprovals.filter((a) => a.approval_id !== p.approval_id),
      next,
    ];
  } else if (
    (event.kind === "patch_applied" ||
      event.kind === "patch_rejected" ||
      event.kind === "patch_conflict") &&
    typeof p.patch_id === "string"
  ) {
    pendingApprovals = pendingApprovals.filter((a) => a.approval_id !== p.patch_id);
  } else if (event.kind === "input_answered" && typeof p.input_id === "string") {
    pendingInputs = pendingInputs.filter((i) => i.input_id !== p.input_id);
  } else if (event.kind === "input_required" && typeof p.input_id === "string") {
    pendingInputs = [
      ...pendingInputs.filter((i) => i.input_id !== p.input_id),
      {
        input_id: p.input_id,
        call_id: p.call_id,
        questions: Array.isArray(p.questions) ? p.questions : [],
        session_id: event.session_id,
      },
    ];
  } else if (event.kind === "assistant_message" && (streaming.text || streaming.reasoning)) {
    // The persisted assistant message supersedes the live delta for that round.
    streaming = { ...streaming, text: "", reasoning: "" };
  } else if (event.kind === "tool_result" && typeof p.call_id === "string") {
    toolStatus = {
      ...toolStatus,
      [p.call_id]: {
        ...toolStatus[p.call_id],
        running: false,
        ok: Boolean(p.ok),
        denied: Boolean(p.denied),
        durationMs:
          typeof p.duration_ms === "number" ? p.duration_ms : toolStatus[p.call_id]?.durationMs,
      },
    };
  } else if (event.kind === "context_cleared") {
    // Context clear wipes the stored history.
    return {
      ...transcript,
      events: [],
      hasMore: false,
      queued: [],
      goal: null,
      pendingApprovals: [],
      pendingInputs: [],
      btw: null,
      memorySuggestion: null,
      subagents: {},
      streaming: { turnId: null, text: "", reasoning: "" },
      toolStatus: {},
    };
  }
  return { ...transcript, events, hasMore, pendingApprovals, pendingInputs, streaming, toolStatus };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "auth/set":
      return {
        ...state,
        auth: action.auth,
        probeVersion: action.version ?? state.probeVersion,
        ...(action.auth !== "authenticated"
          ? {
              connection: "closed" as ConnectionState,
              sessions: [],
              projects: [],
              transcripts: {},
              workspaces: {},
              activeCwd: "",
              processes: { version: 0, streams: {} },
              composerSignal: null,
              status: "",
              error: null,
              customCommands: [],
              pluginCommands: [],
              pluginContributions: [],
              ui: {
                ...state.ui,
                panel: null,
                panelContext: {},
                paletteOpen: false,
                pluginPanel: null,
                historyJump: null,
              },
            }
          : {}),
      };
    case "config/set":
      return { ...state, config: action.config };
    case "connection/set":
      return state.connection === action.connection
        ? state
        : { ...state, connection: action.connection };
    case "eventStream/opened":
      return { ...state, eventStreamOpened: state.eventStreamOpened + 1 };
    case "sessions/set": {
      const sessions = [...action.sessions].sort((a, b) => b.updated_at - a.updated_at);
      const transcriptUpdates: Record<string, TranscriptState> = {};
      for (const session of sessions) {
        const existing = state.transcripts[session.id];
        if (existing) transcriptUpdates[session.id] = { ...existing, session };
      }
      return {
        ...state,
        sessions,
        projects: action.projects,
        projectCounts: action.counts ?? state.projectCounts,
        transcripts: { ...state.transcripts, ...transcriptUpdates },
      };
    }
    case "sessions/archived":
      return { ...state, includeArchived: action.include };
    case "session/upsert": {
      const sessions = upsertSessionList(state.sessions, action.session).sort(
        (a, b) => b.updated_at - a.updated_at,
      );
      const existing = state.transcripts[action.session.id];
      const transcripts = existing
        ? { ...state.transcripts, [action.session.id]: { ...existing, session: action.session } }
        : state.transcripts;
      return { ...state, sessions, transcripts };
    }
    case "session/remove": {
      const sessions = state.sessions.filter((s) => s.id !== action.sessionId);
      const { [action.sessionId]: _removed, ...transcripts } = state.transcripts;
      const workspaces: Record<string, WorkspaceState> = {};
      for (const [cwd, ws] of Object.entries(state.workspaces)) {
        const nextSessions = ws.sessions.filter((id) => id !== action.sessionId);
        if (nextSessions.length !== ws.sessions.length || ws.focused === action.sessionId) {
          workspaces[cwd] = {
            ...ws,
            sessions: nextSessions,
            focused: ws.focused === action.sessionId ? (nextSessions[0] ?? null) : ws.focused,
            dirty: true,
          };
        } else {
          workspaces[cwd] = ws;
        }
      }
      return { ...state, sessions, transcripts, workspaces };
    }
    case "session/reset":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        loaded: false,
        loading: false,
        events: [],
        hasMore: false,
        queued: [],
        goal: null,
        streaming: { turnId: null, text: "", reasoning: "" },
        toolStatus: {},
        pendingApprovals: [],
        pendingInputs: [],
        btw: null,
        memorySuggestion: null,
        subagents: {},
      }));
    case "workspace/load":
      return {
        ...state,
        workspaces: {
          ...state.workspaces,
          [action.cwd]: {
            sessions: action.workspace.sessions,
            focused: action.workspace.focused,
            layout: action.workspace.layout,
            loaded: true,
            dirty: false,
          },
        },
      };
    case "workspace/update": {
      const current = state.workspaces[action.cwd];
      if (!current) {
        // Update arriving before the load response still creates a usable slot.
        const next: WorkspaceState = {
          sessions: [],
          focused: null,
          layout: null,
          loaded: false,
          dirty: true,
          ...action.patch,
        };
        return { ...state, workspaces: { ...state.workspaces, [action.cwd]: next } };
      }
      return {
        ...state,
        workspaces: {
          ...state.workspaces,
          [action.cwd]: { ...current, ...action.patch, dirty: action.patch.dirty ?? true },
        },
      };
    }
    case "workspace/markSaved": {
      const current = state.workspaces[action.cwd];
      if (!current) return state;
      return {
        ...state,
        workspaces: {
          ...state.workspaces,
          [action.cwd]: {
            ...current,
            sessions: action.workspace.sessions,
            focused: action.workspace.focused,
            layout: action.workspace.layout,
            dirty: false,
          },
        },
      };
    }
    case "cwd/set":
      return { ...state, activeCwd: action.cwd };
    case "transcript/attach":
      return updateTranscript(state, action.sessionId, (t) => {
        if (action.since) {
          const { events, trimmed } = mergeEventsWindowed(t.events, action.events);
          const existingInputs = new Map(t.pendingInputs.map((item) => [item.input_id, item]));
          const derivedInputs = pendingInputsFromEvents(events);
          const pendingInputs = derivedInputs.map((item) => ({
            ...(existingInputs.get(item.input_id) ?? {}),
            ...item,
            created_ms: existingInputs.get(item.input_id)?.created_ms,
          }));
          const resolvedApprovals = new Set<string>();
          for (const event of action.events) {
            const p = event.payload as Record<string, any>;
            if (event.kind === "approval_resolved" && typeof p.approval_id === "string") {
              resolvedApprovals.add(p.approval_id);
            } else if (
              (event.kind === "patch_applied" ||
                event.kind === "patch_rejected" ||
                event.kind === "patch_conflict") &&
              typeof p.patch_id === "string"
            ) {
              resolvedApprovals.add(p.patch_id);
            }
          }
          const approvalsById = new Map(
            t.pendingApprovals
              .filter((item) => !resolvedApprovals.has(item.approval_id))
              .map((item) => [item.approval_id, item]),
          );
          for (const item of pendingApprovalsFromEvents(events, action.sessionId)) {
            const existing = approvalsById.get(item.approval_id);
            approvalsById.set(item.approval_id, {
              ...(existing ?? {}),
              ...item,
              created_ms: existing?.created_ms ?? item.created_ms,
            } as PendingApproval);
          }
          return {
            ...t,
            session: action.session ?? t.session,
            events,
            hasMore: action.hasMore || trimmed,
            queued: action.queued ?? t.queued,
            goal: action.goal ?? t.goal,
            pendingApprovals: [...approvalsById.values()],
            pendingInputs,
            loading: false,
            loaded: true,
            error: undefined,
          };
        }
        if (action.older) {
          const { events } = mergeEventsWindowed(t.events, action.events, action.events.length);
          return {
            ...t,
            events,
            hasMore: action.hasMore,
            loading: false,
          };
        }
        // Merge rather than replace: a live SSE event may have arrived while
        // the attach request was in flight.
        const { events, trimmed } = mergeEventsWindowed(t.events, action.events);
        const pendingApprovals = pendingApprovalsFromEvents(events, action.sessionId);
        const pendingInputs = pendingInputsFromEvents(events);
        return {
          ...t,
          session: action.session ?? t.session,
          events,
          hasMore: action.hasMore || trimmed,
          queued: action.queued ?? [],
          goal: action.goal ?? null,
          loaded: true,
          loading: false,
          error: undefined,
          pendingApprovals,
          pendingInputs,
        };
      });
    case "transcript/loading":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        loading: action.loading,
        error: action.error ?? t.error,
      }));
    case "transcript/event":
      return updateTranscript(state, action.event.session_id, (t) =>
        handleEventAdded(t, action.event),
      );
    case "transcript/events":
      return updateTranscript(state, action.sessionId, (t) => {
        const { events, trimmed } = mergeEventsWindowed(t.events, action.events);
        return {
          ...t,
          events,
          hasMore: action.hasMore ?? (t.hasMore || trimmed),
        };
      });
    case "transcript/delta":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        streaming: {
          turnId: action.turnId ?? t.streaming.turnId,
          text:
            action.delta !== undefined
              ? t.streaming.text + action.delta
              : t.streaming.text,
          reasoning:
            action.reasoning !== undefined
              ? t.streaming.reasoning + action.reasoning
              : t.streaming.reasoning,
        },
      }));
    case "transcript/messageReset":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        streaming: { ...t.streaming, text: "", reasoning: "" },
      }));
    case "transcript/turnStarted":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        streaming: { turnId: action.turnId, text: "", reasoning: "" },
        error: undefined,
      }));
    case "transcript/turnCompleted":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        streaming: { turnId: null, text: "", reasoning: "" },
        error: action.error?.message,
      }));
    case "transcript/queued":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        queued: [...t.queued, action.text],
      }));
    case "transcript/queuedCleared":
      return updateTranscript(state, action.sessionId, (t) => ({ ...t, queued: [] }));
    case "transcript/queuedSet":
      return updateTranscript(state, action.sessionId, (t) => ({ ...t, queued: action.queued }));
    case "transcript/queuedRemoved":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        queued: t.queued.filter((_, index) => index !== action.index),
      }));
    case "transcript/release": {
      if (!(action.sessionId in state.transcripts)) return state;
      const transcripts = { ...state.transcripts };
      delete transcripts[action.sessionId];
      return { ...state, transcripts };
    }
    case "transcript/goal":
      return updateTranscript(state, action.sessionId, (t) => ({ ...t, goal: action.goal }));
    case "transcript/toolStarted":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        toolStatus: {
          ...t.toolStatus,
          [action.callId]: { running: true, startedAt: Date.now() },
        },
      }));
    case "transcript/toolCompleted":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        toolStatus: {
          ...t.toolStatus,
          [action.callId]: {
            ...t.toolStatus[action.callId],
            running: false,
            ok: action.ok,
            denied: action.denied,
            durationMs: action.durationMs,
          },
        },
      }));
    case "approvals/set":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        pendingApprovals: action.approvals,
      }));
    case "approvals/upsert":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        pendingApprovals: [
          ...t.pendingApprovals.filter((a) => a.approval_id !== action.approval.approval_id),
          action.approval,
        ],
      }));
    case "approvals/remove":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        pendingApprovals: t.pendingApprovals.filter(
          (a) => a.approval_id !== action.approvalId,
        ),
      }));
    case "inputs/upsert":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        pendingInputs: [
          ...t.pendingInputs.filter((i) => i.input_id !== action.input.input_id),
          action.input,
        ],
      }));
    case "inputs/remove":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        pendingInputs: t.pendingInputs.filter((i) => i.input_id !== action.inputId),
      }));
    case "transcript/btwStarted":
      return updateTranscript(state, action.sessionId, (t) => {
        if (
          t.btw &&
          action.btwId &&
          t.btw.question === action.question &&
          !t.btw.done
        ) {
          return { ...t, btw: { ...t.btw, btwId: action.btwId } };
        }
        return {
          ...t,
          btw: {
            btwId: action.btwId,
            question: action.question,
            text: "",
            done: false,
          },
        };
      });
    case "transcript/btwDelta":
      return updateTranscript(state, action.sessionId, (t) => {
        if (!t.btw || (action.btwId && t.btw.btwId && t.btw.btwId !== action.btwId)) {
          return t;
        }
        return { ...t, btw: { ...t.btw, text: t.btw.text + action.delta } };
      });
    case "transcript/btwCompleted":
      return updateTranscript(state, action.sessionId, (t) => {
        if (!t.btw || (action.btwId && t.btw.btwId && t.btw.btwId !== action.btwId)) {
          return t;
        }
        return {
          ...t,
          btw: {
            ...t.btw,
            text: action.text ?? t.btw.text,
            error: action.error ?? undefined,
            done: true,
          },
        };
      });
    case "transcript/btwDismiss":
      return updateTranscript(state, action.sessionId, (t) => ({ ...t, btw: null }));
    case "memory/suggested":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        memorySuggestion: { text: action.text, source: action.source },
      }));
    case "memory/dismiss":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        memorySuggestion: null,
      }));
    case "process/chunk": {
      const previous = state.processes.streams[action.processId] ?? "";
      const next = `${previous}${action.chunk}`.slice(-64 * 1024);
      return {
        ...state,
        processes: {
          version: state.processes.version + 1,
          streams: { ...state.processes.streams, [action.processId]: next },
        },
      };
    }
    case "process/sync":
      return {
        ...state,
        processes: { ...state.processes, version: state.processes.version + 1 },
      };
    case "transcript/subagentStarted":
      return updateTranscript(state, action.sessionId, (t) => ({
        ...t,
        subagents: {
          ...t.subagents,
          [action.agentId]: {
            id: action.agentId,
            name: action.name || action.agentId,
            callId: action.callId,
            parentTurnId: action.parentTurnId,
            status: "running",
            startedAt: Date.now(),
          },
        },
      }));
    case "transcript/subagentCompleted":
      return updateTranscript(state, action.sessionId, (t) => {
        const existing = t.subagents[action.agentId];
        return {
          ...t,
          subagents: {
            ...t.subagents,
            [action.agentId]: {
              id: action.agentId,
              name: action.name || existing?.name || action.agentId,
              callId: action.callId ?? existing?.callId,
              parentTurnId: existing?.parentTurnId,
              status: action.ok ? "completed" : "failed",
              ok: action.ok,
              startedAt: existing?.startedAt ?? Date.now(),
              completedAt: Date.now(),
              result: action.result,
              error: action.error,
            },
          },
        };
      });
    case "composer/insert": {
      const previous = state.drafts[action.sessionId] ?? "";
      const inserted = action.text ?? "";
      let nextText = previous;
      if (inserted) {
        if (action.replace) nextText = inserted;
        else {
          const separator = previous && !/\s$/.test(previous) && !/^\s/.test(inserted) ? " " : "";
          nextText = previous + separator + inserted;
        }
      }
      const images = action.images ?? [];
      if (!inserted && images.length === 0 && !action.clearImages) return state;
      return {
        ...state,
        drafts: nextText !== previous
          ? { ...state.drafts, [action.sessionId]: nextText }
          : state.drafts,
        composerSignal: {
          nonce: (state.composerSignal?.nonce ?? 0) + 1,
          sessionId: action.sessionId,
          images: images.length > 0 ? images : undefined,
          clearImages: action.clearImages || undefined,
        },
      };
    }
    case "draft/set":
      return { ...state, drafts: { ...state.drafts, [action.sessionId]: action.text } };
    case "toast/push": {
      const id = state.nextToastId;
      return {
        ...state,
        nextToastId: id + 1,
        toasts: [...state.toasts.slice(-5), { id, kind: action.kind, message: action.message }],
      };
    }
    case "toast/dismiss":
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) };
    case "status/set":
      return state.status === action.status ? state : { ...state, status: action.status };
    case "error/set":
      return state.error === action.error ? state : { ...state, error: action.error };
    case "commands/set":
      return {
        ...state,
        customCommands: action.custom,
        pluginCommands: action.plugin,
      };
    case "plugin/contributions": {
      const same =
        state.pluginContributions === action.contributions ||
        (state.pluginContributions.length === action.contributions.length &&
          state.pluginContributions.every((item, index) => item === action.contributions[index]));
      return same ? state : { ...state, pluginContributions: action.contributions };
    }
    case "ui/patch":
      return { ...state, ui: { ...state.ui, ...action.patch } };
    case "ui/panel":
      return {
        ...state,
        ui: {
          ...state.ui,
          panel: action.panel,
          panelContext: action.context ?? {},
          pluginPanel:
            action.pluginPanel !== undefined
              ? action.pluginPanel
              : action.panel === "text" || action.panel === null
                ? null
                : state.ui.pluginPanel,
        },
      };
    case "plugin/uiClose": {
      const panel = state.ui.panel;
      const context = state.ui.panelContext;
      const title = typeof context.title === "string" ? context.title : "";
      const matchesPanel =
        state.ui.pluginPanel?.plugin === action.plugin && state.ui.pluginPanel?.id === action.id;
      const matchesText =
        panel === "text" && title.startsWith(`${action.plugin} · `);
      if (!matchesPanel && !matchesText) return state;
      const nextUi = {
        ...state.ui,
        panel: panel === "text" ? null : state.ui.panel,
        panelContext: panel === "text" ? {} : state.ui.panelContext,
        pluginPanel: matchesPanel ? null : state.ui.pluginPanel,
      };
      return {
        ...state,
        ui: nextUi,
        status: `${action.plugin} closed its panel`,
      };
    }
    case "ui/historyJump":
      return {
        ...state,
        ui: {
          ...state.ui,
          historyJump: {
            sessionId: action.sessionId,
            seq: action.seq,
            nonce: (state.ui.historyJump?.nonce ?? 0) + 1,
          },
        },
      };
    default:
      return state;
  }
}

/** Render a plugin UiNode tree to plain text, matching the TUI overlay. */
export function renderUiNodeText(
  node: Record<string, any>,
  plugin: string,
  id: string,
): string {
  const out: string[] = [];
  const append = (current: Record<string, any>, indent = 0) => {
    const pad = " ".repeat(indent);
    const kind = String(current?.kind ?? "");
    switch (kind) {
      case "text":
      case "markdown": {
        const text = String(current.text ?? "");
        for (const line of text.split("\n")) out.push(`${pad}${line}`);
        if (!text) out.push("");
        break;
      }
      case "heading":
        out.push(`${pad}${"#".repeat(Number(current.level ?? 1))} ${String(current.text ?? "")}`);
        break;
      case "divider":
        out.push(`${pad}${"─".repeat(40)}`);
        break;
      case "list":
        for (const item of current.items ?? []) out.push(`${pad}• ${String(item)}`);
        break;
      case "table": {
        const columns: string[] = (current.columns ?? []).map(String);
        const rows: string[][] = (current.rows ?? []).map((row: unknown[]) =>
          (row ?? []).map(String),
        );
        const widths = columns.map((column, index) => {
          let width = column.length;
          for (const row of rows) width = Math.max(width, (row[index] ?? "").length);
          return width;
        });
        const renderRow = (row: string[]) => {
          let line = pad;
          row.forEach((cell, index) => {
            const width = widths[index] ?? 0;
            line += `${cell}${" ".repeat(Math.max(0, width - cell.length) + 2)}`;
          });
          out.push(line);
        };
        renderRow(columns);
        out.push(`${pad}${"─".repeat(widths.reduce((sum, width) => sum + width, 0) + widths.length * 2)}`);
        for (const row of rows) renderRow(row);
        break;
      }
      case "form": {
        if (current.title) out.push(`${pad}${String(current.title)}`);
        for (const field of current.fields ?? []) {
          const label = field.label ? String(field.label) : String(field.key ?? "");
          const required = field.required ? " *" : "";
          const raw = field.value;
          let value =
            raw === null || raw === undefined
              ? ""
              : typeof raw === "string"
                ? raw
                : JSON.stringify(raw);
          if (field.kind === "select" && Array.isArray(field.options) && field.options.length > 0) {
            value = `${value}  [${field.options.map((option: any) => String(option.value)).join(" | ")}]`;
          } else if (!value) {
            value = field.placeholder ? String(field.placeholder) : "";
          }
          out.push(`${pad}${label}${required}: ${value}`);
          if (field.help) out.push(`${pad}    ${String(field.help)}`);
        }
        if (current.submit) {
          const action = current.submit;
          out.push(
            `${pad}[${String(action.label ?? action.id ?? "")}]` +
              (action.key ? ` (${String(action.key)})` : "") +
              `  /plugins act ${String(action.id ?? "")}`,
          );
        }
        break;
      }
      case "actions":
        for (const action of current.actions ?? []) {
          const danger = action.kind === "danger" ? "!" : "";
          out.push(
            `${pad}${danger}[${String(action.label ?? action.id ?? "")}]` +
              (action.key ? ` (${String(action.key)})` : "") +
              `  /plugins act ${String(action.id ?? "")}  (plugin ${plugin}, surface ${id})`,
          );
        }
        break;
      case "picker":
        if (current.title) out.push(`${pad}${String(current.title)}`);
        for (const item of current.items ?? []) {
          out.push(
            `${pad}- ${String(item.title ?? item.id ?? "")}` +
              (item.subtitle ? ` — ${String(item.subtitle)}` : ""),
          );
        }
        out.push(`${pad}open with /plugins pick ${plugin} ${String(current.id ?? id)}`);
        break;
      case "group":
        if (current.title) out.push(`${pad}${String(current.title)}`);
        for (const child of current.children ?? []) append(child, indent + 2);
        break;
      default:
        break;
    }
  };
  append(node, 0);
  return out.join("\n").trimEnd();
}

/** Convert a daemon SSE notification into the store actions that apply it. */
export function actionsForNotification(
  notification: Notification,
): Action[] {
  const p = notification.params as Record<string, any>;
  const sessionId: string | undefined =
    typeof p.session_id === "string" ? p.session_id : undefined;
  switch (notification.method) {
    case "session.event": {
      const event = notification.params as unknown as SessionEvent;
      if (!event || typeof event.session_id !== "string") return [];
      return [{ type: "transcript/event", event }];
    }
    case "session.updated": {
      const session = notification.params as unknown as Session;
      if (!session?.id) return [];
      return [{ type: "session/upsert", session }];
    }
    case "session.deleted":
      return sessionId ? [{ type: "session/remove", sessionId }] : [];
    case "session.reset":
      return sessionId ? [{ type: "session/reset", sessionId }] : [];
    case "message.delta":
      if (!sessionId) return [];
      return [{ type: "transcript/delta", sessionId, turnId: p.turn_id, delta: String(p.delta ?? "") }];
    case "reasoning.delta":
      if (!sessionId) return [];
      return [
        { type: "transcript/delta", sessionId, turnId: p.turn_id, reasoning: String(p.delta ?? p.reasoning ?? "") },
      ];
    case "message.reset":
      return sessionId ? [{ type: "transcript/messageReset", sessionId }] : [];
    case "turn.started":
      if (!sessionId) return [];
      return [{ type: "transcript/turnStarted", sessionId, turnId: String(p.turn_id ?? "") }];
    case "turn.completed":
      if (!sessionId) return [];
      return [{ type: "transcript/turnCompleted", sessionId, turnId: p.turn_id, error: p.error ?? null }];
    case "prompt.queued":
      if (!sessionId) return [];
      return typeof p.text === "string" && p.text
        ? [{ type: "transcript/queued", sessionId, text: p.text }]
        : [];
    case "prompt.recalled":
      if (!sessionId || !Array.isArray(p.queued)) return [];
      return [
        {
          type: "transcript/queuedSet",
          sessionId,
          queued: p.queued.filter((item: unknown): item is string => typeof item === "string"),
        },
      ];
    case "prompt.failed":
      return [
        { type: "toast/push", kind: "error", message: String(p.error ?? "prompt failed") },
      ];
    case "prompt.steered":
      return sessionId ? [{ type: "transcript/queuedCleared", sessionId }] : [];
    case "prompt.cancelled":
      if (!sessionId) return [];
      return [{ type: "transcript/queuedCleared", sessionId }];
    case "tool.started":
      if (!sessionId || typeof p.call_id !== "string") return [];
      return [{ type: "transcript/toolStarted", sessionId, callId: p.call_id }];
    case "tool.completed":
      if (!sessionId || typeof p.call_id !== "string") return [];
      return [
        {
          type: "transcript/toolCompleted",
          sessionId,
          callId: p.call_id,
          ok: Boolean(p.ok),
          denied: Boolean(p.denied),
          durationMs: typeof p.duration_ms === "number" ? p.duration_ms : undefined,
        },
      ];
    case "tool.approval_required": {
      if (!sessionId) return [];
      const approval = { ...p, session_id: sessionId } as PendingApproval;
      return [{ type: "approvals/upsert", sessionId, approval }];
    }
    case "input.required": {
      if (!sessionId) return [];
      const input: PendingInput = {
        input_id: String(p.input_id ?? ""),
        call_id: p.call_id,
        questions: Array.isArray(p.questions)
          ? p.questions
          : p.question
            ? [
                {
                  id: String(p.question_id ?? "answer"),
                  question: String(p.question),
                  options: Array.isArray(p.options) ? p.options : [],
                },
              ]
            : [],
        session_id: sessionId,
      };
      return [{ type: "inputs/upsert", sessionId, input }];
    }
    case "goal.updated": {
      if (!sessionId) return [];
      const goal = p.goal ?? (p.text ? p : null);
      return [{ type: "transcript/goal", sessionId, goal }];
    }
    case "session.attention": {
      if (!sessionId) return [];
      // The accompanying session.updated is authoritative for the full row;
      // status-only updates are applied through mergeSessionStatus in runtime.
      return [];
    }
    case "btw.delta":
      if (!sessionId) return [];
      return [
        {
          type: "transcript/btwDelta",
          sessionId,
          btwId: typeof p.btw_id === "string" ? p.btw_id : undefined,
          delta: String(p.delta ?? ""),
        },
      ];
    case "btw.completed": {
      if (!sessionId) return [];
      const actions: Action[] = [
        {
          type: "transcript/btwCompleted",
          sessionId,
          btwId: typeof p.btw_id === "string" ? p.btw_id : undefined,
          text: typeof p.text === "string" && p.text ? p.text : undefined,
          error: typeof p.error === "string" && p.error ? p.error : undefined,
        },
      ];
      if (p.error) actions.push({ type: "toast/push", kind: "error", message: String(p.error) });
      return actions;
    }
    case "memory.suggested": {
      if (!sessionId || typeof p.text !== "string" || !p.text.trim()) return [];
      return [
        {
          type: "memory/suggested",
          sessionId,
          text: p.text,
          source: String(p.source ?? "sub-agent"),
        },
      ];
    }
    case "agent.spawned": {
      if (!sessionId || typeof p.agent_id !== "string") return [];
      return [
        {
          type: "transcript/subagentStarted",
          sessionId,
          agentId: p.agent_id,
          name: typeof p.name === "string" ? p.name : p.agent_id,
          callId: typeof p.call_id === "string" ? p.call_id : undefined,
          parentTurnId: typeof p.parent_turn_id === "string" ? p.parent_turn_id : undefined,
        },
      ];
    }
    case "agent.completed": {
      if (!sessionId || typeof p.agent_id !== "string") return [];
      return [
        {
          type: "transcript/subagentCompleted",
          sessionId,
          agentId: p.agent_id,
          name: typeof p.name === "string" ? p.name : undefined,
          callId: typeof p.call_id === "string" ? p.call_id : undefined,
          ok: Boolean(p.ok),
          result: typeof p.result === "string" ? p.result : undefined,
          error: typeof p.error === "string" ? p.error : undefined,
        },
      ];
    }
    case "plugin.ui.open":
    case "plugin.ui.update": {
      const plugin = typeof p.plugin === "string" && p.plugin ? p.plugin : "plugin";
      const id = typeof p.id === "string" && p.id ? p.id : "panel";
      const surface = typeof p.surface === "string" && p.surface ? p.surface : "panel";
      const rawTitle = typeof p.title === "string" ? p.title : "";
      const title = rawTitle.trim() ? rawTitle : id;
      const body = p.node
        ? renderUiNodeText(p.node as Record<string, any>, plugin, id)
        : typeof p.body === "string" && p.body.trim()
          ? p.body
          : "plugin returned an empty panel";
      return [
        {
          type: "ui/panel",
          panel: "text",
          context: {
            title: `${plugin} · ${title}`,
            plugin,
            id,
            surface,
            panelTitle: title,
            body,
          },
          pluginPanel: { plugin, id, surface, title },
        },
        { type: "status/set", status: `${plugin} · ${title} · Esc closes` },
      ];
    }
    case "plugin.ui.close": {
      const plugin = typeof p.plugin === "string" && p.plugin ? p.plugin : "plugin";
      const id = typeof p.id === "string" ? p.id : "";
      return [{ type: "plugin/uiClose", plugin, id }];
    }
    case "plugin.notify": {
      const plugin = typeof p.plugin === "string" && p.plugin ? p.plugin : "plugin";
      const level = typeof p.level === "string" ? p.level : "info";
      const message = typeof p.message === "string" ? p.message : "";
      const kind = ["error", "warn", "warning"].includes(level) ? "warning" : "success";
      const text = `${plugin}: ${message}`;
      return [
        { type: "status/set", status: text },
        { type: "toast/push", kind, message: text },
      ];
    }
    case "process.started":
    case "process.exited":
      return [{ type: "process/sync" }];
    case "process.output": {
      if (typeof p.process_id !== "string") return [];
      return [{ type: "process/chunk", processId: p.process_id, chunk: String(p.chunk ?? "") }];
    }
    case "config.warning":
      return [{ type: "toast/push", kind: "warning", message: String(p.message ?? "config warning") }];
    case "config.error":
      return [{ type: "toast/push", kind: "error", message: String(p.message ?? "config error") }];
    default:
      return [];
  }
}
