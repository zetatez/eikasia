import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { EikasiaError } from "../../../clients/ts/src/index.ts";
import type {
  ApprovalListResult,
  AttachResult,
  CreateSessionParams,
  CustomCommandList,
  Notification,
  PluginCommandList,
  PluginListResult,
  Session,
  SessionResult,
  SubmitResult,
} from "../../../clients/ts/src/index.ts";
import { api } from "../api/client";
import {
  fetchWebConfig,
  login as webLogin,
  logout as webLogout,
  probeSession,
  uploadImage as uploadImageRequest,
  type PendingApproval,
  type SharedWorkspace,
  type UploadedImage,
  type WebConfig,
} from "../api/web";
import { useMediaQuery } from "../layout/hooks";
import { DEFAULT_LAYOUTS, resolveLayout } from "../layout/layoutNames";
import { usePrefs } from "./prefs";
import { applyColorscheme } from "../theme";
import {
  actionsForNotification,
  initialAppState,
  reducer,
  renderUiNodeText,
  type Action,
  type AppState,
  type ProjectCounts,
  type ProjectRow,
  type Toast,
  type WorkspaceState,
} from "./store";
import { WorkspaceSaver } from "./workspace";
import { appendStreaming, resetStreaming } from "./streaming";
import {
  normalizePluginContributions,
  samePluginContributions,
} from "../plugins/contributions";

export interface SessionListPayload {
  sessions: Session[];
  projects: ProjectRow[];
  counts?: ProjectCounts[];
}

export interface PluginUiActionResult {
  ok?: boolean;
  node?: Record<string, any> | null;
  body?: string | null;
  prompt?: string | null;
  close?: boolean;
  error?: string | null;
}

export interface PluginUiRenderResult {
  title?: string;
  node?: Record<string, any> | null;
  body?: string;
}

export interface PluginCommandResult {
  ok?: boolean;
  prompt?: string | null;
  output?: string | null;
}

export interface RecallQueuedResult {
  session_id: string;
  text: string;
  images?: string[];
  queued: string[];
}

export interface RuntimeValue {
  state: AppState;
  dispatch: (action: Action) => void;
  prefs: ReturnType<typeof usePrefs>["prefs"];
  setTheme: ReturnType<typeof usePrefs>["setTheme"];
  setColorscheme: ReturnType<typeof usePrefs>["setColorscheme"];
  setFontSize: ReturnType<typeof usePrefs>["setFontSize"];
  setDefaultLayout: ReturnType<typeof usePrefs>["setDefaultLayout"];
  setMath: ReturnType<typeof usePrefs>["setMath"];
  setEditor: ReturnType<typeof usePrefs>["setEditor"];
  setRailOpen: ReturnType<typeof usePrefs>["setRailOpen"];
  setRailWidth: ReturnType<typeof usePrefs>["setRailWidth"];
  rpc: <T>(method: string, params?: unknown) => Promise<T>;
  call: <T>(method: string, params?: unknown, prefix?: string) => Promise<T | null>;
  notifyError: (error: unknown, prefix?: string) => void;
  toast: (kind: Toast["kind"], message: string) => void;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSessions: () => Promise<SessionListPayload | null>;
  refreshApprovals: (sessionId: string) => Promise<void>;
  ensureTranscript: (sessionId: string) => Promise<void>;
  reloadTranscript: (sessionId: string) => Promise<void>;
  loadOlder: (sessionId: string) => Promise<void>;
  openSession: (sessionId: string, options?: { focus?: boolean }) => Promise<void>;
  createSession: (params: CreateSessionParams) => Promise<Session | null>;
  addPane: (sessionId: string) => Promise<void>;
  removePane: (sessionId: string) => void;
  focusPane: (sessionId: string) => void;
  rotatePane: (direction: 1 | -1) => void;
  setLayout: (layout: string) => void;
  cycleLayout: () => void;
  sendPrompt: (sessionId: string, text: string, images?: string[]) => Promise<SubmitResult>;
  cancelTurn: (sessionId: string) => Promise<void>;
  recallQueued: (sessionId: string, index?: number) => Promise<RecallQueuedResult | null>;
  uploadImage: (file: File | Blob, name?: string) => Promise<UploadedImage>;
  openPanel: (panel: string, context?: Record<string, unknown>) => void;
  closePanel: () => void;
  setStatus: (status: string) => void;
  setError: (error: string | null) => void;
  refreshCommands: (sessionId?: string | null) => Promise<void>;
  refreshPluginHealth: () => Promise<{ total: number; failed: number; degraded: number }>;
  openText: (context: Record<string, unknown>) => void;
  openPluginSurface: (
    plugin: string,
    id: string,
    surface: string,
    title: string,
    context?: Record<string, unknown>,
  ) => void;
  showPluginPanel: (
    plugin: string,
    id: string,
    surface: string,
    title: string,
    result: PluginUiRenderResult,
  ) => void;
  applyPluginUiActionResult: (
    plugin: string,
    id: string,
    action: string,
    result: PluginUiActionResult,
  ) => Promise<void>;
  applyPluginCommandResult: (
    sessionId: string,
    result: PluginCommandResult,
  ) => Promise<void>;
}

export const RuntimeContext = createContext<RuntimeValue | null>(null);

/** Stable action refs (rpc/dispatch/etc.). Never changes identity on state
 * updates, so components subscribing only here never re-render on SSE deltas. */
export type RuntimeActions = Omit<RuntimeValue, "state">;
export const RuntimeActionsContext = createContext<RuntimeActions | null>(null);

/** External store used by `useRuntimeSelector` so subscribers re-render only
 * when their selected slice changes instead of on every dispatched action. */
export interface RuntimeStore {
  getState: () => AppState;
  subscribe: (listener: () => void) => () => void;
}
export const RuntimeStoreContext = createContext<RuntimeStore | null>(null);

/** Mutable external store bridge fed from the reducer; subscribers are notified
 * only when a state transition lands, and selectors decide re-renders. */
export function createRuntimeStore(initial: AppState): RuntimeStore & {
  setState: (state: AppState) => void;
  notify: () => void;
} {
  let current = initial;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    getState: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setState: (next) => {
      if (next === current) return;
      current = next;
    },
    notify,
  };
}

function useRuntimeStoreValue(): RuntimeValue {
  const value = useContext(RuntimeContext);
  if (!value) throw new Error("useRuntime must be used inside RuntimeProvider");
  return value;
}

/**
 * Subscribe to one derived slice of `state`. `selector` must return a stable
 * value (primitive, memoised object, or the same sub-object) for a slice to
 * stay quiet; `isEqual` lets callers compare freshly-built tuples/objects.
 */
export function useRuntimeSelector<T>(
  selector: (state: AppState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useContext(RuntimeStoreContext);
  if (!store) throw new Error("useRuntimeSelector must be used inside RuntimeProvider");
  const state = store.getState();
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;
  const cacheRef = useRef<{ state: AppState; value: T } | null>(null);
  // Compute during render so a selector that closes over new props (e.g. a
  // different sessionId) cannot return the previous slice.
  const next = selector(state);
  const cached = cacheRef.current;
  if (!cached || cached.state !== state || !isEqual(cached.value, next)) {
    cacheRef.current = { state, value: next };
  } else {
    cacheRef.current = { state, value: cached.value };
  }
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(listener),
    [store],
  );
  const getSnapshot = useCallback((): T => {
    const current = store.getState();
    const cached = cacheRef.current;
    if (cached && cached.state === current) return cached.value;
    const next = selectorRef.current(current);
    if (cached && isEqualRef.current(cached.value, next)) {
      cacheRef.current = { state: current, value: cached.value };
      return cached.value;
    }
    cacheRef.current = { state: current, value: next };
    return next;
  }, [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Stable action-bag subscription: never triggers a re-render on state change. */
export function useRuntimeActions(): RuntimeActions {
  const actions = useContext(RuntimeActionsContext);
  if (!actions) throw new Error("useRuntimeActions must be used inside RuntimeProvider");
  return actions;
}

/** Non-subscribing state getter for event handlers and async callbacks. */
export function useRuntimeStateGetter(): () => AppState {
  const store = useContext(RuntimeStoreContext);
  return useCallback(() => {
    if (!store) throw new Error("useRuntimeStateGetter must be used inside RuntimeProvider");
    return store.getState();
  }, [store]);
}

export function useRuntime(): RuntimeValue {
  const value = useRuntimeStoreValue();
  return value;
}

/** Shallow equality for selector results that build small tuples/objects. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  for (const key of ka) {
    if (!Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Narrow subscription for transcript renderers: they only care whether math
 * rendering is on. Subscribing to the whole runtime context would re-render
 * every mounted Markdown body on each SSE state change.
 */
export const MathPrefsContext = createContext<boolean>(true);

export function useMathPrefs(): boolean {
  return useContext(MathPrefsContext);
}

export function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof EikasiaError &&
    (error.status === 401 || error.code === "unauthorized")
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof EikasiaError) return error.message || error.code;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function workspaceKeyForSession(
  session: Pick<Session, "cwd" | "project_id">,
  projects: ProjectRow[],
): string {
  if (session.project_id) {
    const project = projects.find((item) => item.id === session.project_id);
    if (project?.root) return project.root;
  }
  return session.cwd;
}

function transcriptScoped(method: string): boolean {
  return (
    method === "session.event" ||
    method === "message.delta" ||
    method === "reasoning.delta" ||
    method === "message.reset" ||
    method === "turn.started" ||
    method === "turn.completed" ||
    method === "prompt.queued" ||
    method === "prompt.recalled" ||
    method === "prompt.steered" ||
    method === "prompt.cancelled" ||
    method === "tool.started" ||
    method === "tool.completed" ||
    method === "tool.approval_required" ||
    method === "input.required" ||
    method === "goal.updated" ||
    method === "btw.delta" ||
    method === "btw.completed" ||
    method === "memory.suggested" ||
    method === "agent.spawned" ||
    method === "agent.completed"
  );
}

function notificationSessionId(notification: Notification): string | undefined {
  const p = notification.params as Record<string, any>;
  if (typeof p?.session_id === "string") return p.session_id;
  if (notification.method === "session.updated" && typeof p?.id === "string") return p.id;
  return undefined;
}

function isActiveSession(session: Session | undefined): boolean {
  if (!session || session.archived) return false;
  return (
    session.status === "running" ||
    session.status === "awaiting_approval" ||
    session.status === "awaiting_input"
  );
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function RuntimeProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, initialAppState);
  const storeRef = useRef<ReturnType<typeof createRuntimeStore> | null>(null);
  if (!storeRef.current) storeRef.current = createRuntimeStore(state);
  storeRef.current.setState(state);
  useEffect(() => {
    storeRef.current?.notify();
  }, [state]);
  const narrow = useMediaQuery("(max-width: 959px)");
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const stateRef = useRef(state);
  stateRef.current = state;
  // Per-session approval refresh coalescing: one in-flight call plus a single queued rerun.
  const approvalsFlightRef = useRef(
    new Map<string, { again: boolean; promise: Promise<void> }>(),
  );
  const gapFlightRef = useRef(new Map<string, Promise<void>>());
  // Unified per-session hydration flight: attach + approval list are one
  // single-flight promise shared by panes, bootstrap, reconnect and SSE.
  const hydrationRef = useRef(new Map<string, Promise<void>>());
  // Short-lived caches for low-frequency RPC reads, invalidated on auth
  // changes, SSE mutations and config reloads.
  const sessionListCacheRef = useRef<{ at: number; payload: SessionListPayload } | null>(null);
  const sessionListFlightRef = useRef<Promise<SessionListPayload | null> | null>(null);
  const hydrationQueueRef = useRef(new Set<string>());
  const backgroundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bootTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped whenever auth leaves the authenticated state so in-flight startup
  // work from a previous login cannot dispatch into the new session.
  const authEpochRef = useRef(0);
  // Off-screen panes hydrate after first paint instead of racing the focused
  // pane for the same startup budget.
  const BACKGROUND_HYDRATION_DELAY_MS = 200;

  const prefsApi = usePrefs();
  const prefRef = useRef(prefsApi.prefs);
  prefRef.current = prefsApi.prefs;

  useEffect(() => {
    applyColorscheme(state.config, prefsApi.prefs.colorscheme);
  }, [state.config, prefsApi.prefs.colorscheme]);

  const notifyError = useCallback((error: unknown, prefix?: string) => {
    if (isUnauthorized(error)) return;
    const message = prefix ? `${prefix}: ${errorMessage(error)}` : errorMessage(error);
    dispatch({ type: "toast/push", kind: "error", message });
  }, []);

  const toast = useCallback((kind: Toast["kind"], message: string) => {
    dispatch({ type: "toast/push", kind, message });
  }, []);

  const rpc = useCallback(async <T,>(method: string, params: unknown = {}): Promise<T> => {
    try {
      return await api().rpc<T>(method, params);
    } catch (error) {
      if (isUnauthorized(error)) {
        dispatch({
          type: "auth/set",
          auth: "unauthenticated",
          version: stateRef.current.probeVersion,
        });
        dispatch({
          type: "toast/push",
          kind: "warning",
          message: "Session expired. Sign in again.",
        });
      }
      throw error;
    }
  }, []) as <T>(method: string, params?: unknown) => Promise<T>;

  const call = useCallback(
    async <T,>(method: string, params: unknown = {}, prefix?: string): Promise<T | null> => {
      try {
        return await rpc<T>(method, params);
      } catch (error) {
        notifyError(error, prefix ?? method);
        return null;
      }
    },
    [notifyError, rpc],
  ) as <T>(method: string, params?: unknown, prefix?: string) => Promise<T | null>;

  const refreshSessionsInternal = useCallback(async (): Promise<SessionListPayload | null> => {
    if (sessionListFlightRef.current) return sessionListFlightRef.current;
    const epoch = authEpochRef.current;
    const flight = (async () => {
      const result = await call<SessionListPayload>(
        "session.list",
        { include_archived: true },
        "sessions",
      );
      if (!result || epoch !== authEpochRef.current) return null;
      const sessions = result.sessions ?? [];
      const projects = result.projects ?? [];
      const counts = result.counts ?? [];
      dispatch({ type: "sessions/set", sessions, projects, counts });
      const payload = { sessions, projects, counts };
      sessionListCacheRef.current = { at: Date.now(), payload };
      return payload;
    })().finally(() => {
      sessionListFlightRef.current = null;
    });
    sessionListFlightRef.current = flight;
    return flight;
  }, [call]);

  const cachedSessionList = useCallback(async (): Promise<SessionListPayload | null> => {
    const cached = sessionListCacheRef.current;
    if (cached && Date.now() - cached.at <= 15_000) return cached.payload;
    return refreshSessionsInternal();
  }, [refreshSessionsInternal]);

  const refreshSessions = useCallback(async () => refreshSessionsInternal(), [refreshSessionsInternal]);

  const loadWorkspaceInternal = useCallback(
    async (
      key: string,
      options: { preferredSession?: string; sessionsList?: Session[]; refreshApprovals?: boolean } = {},
    ): Promise<SharedWorkspace & { dirty?: boolean }> => {
      let raw: SharedWorkspace;
      try {
        raw = await rpc<SharedWorkspace>("workspace.get", { cwd: key });
      } catch (error) {
        notifyError(error, "workspace");
        raw = { sessions: [], focused: null, layout: null };
      }
      const sessions = options.sessionsList ?? stateRef.current.sessions;
      const validIds = new Set(sessions.map((session) => session.id));
      const valid = (raw.sessions ?? []).filter((id) => validIds.has(id));
      let focused = raw.focused && valid.includes(raw.focused) ? raw.focused : null;
      if (!focused && options.preferredSession && valid.includes(options.preferredSession)) {
        focused = options.preferredSession;
      }
      if (!focused && valid.length > 0) focused = valid[0];
      const loaded = { sessions: valid, focused, layout: raw.layout ?? null };
      dispatch({ type: "workspace/load", cwd: key, workspace: loaded });
      dispatch({ type: "cwd/set", cwd: key });
      const changed =
        valid.length !== (raw.sessions ?? []).length || focused !== (raw.focused ?? null);
      if (changed) {
        dispatch({
          type: "workspace/update",
          cwd: key,
          patch: { sessions: valid, focused, layout: loaded.layout, dirty: true },
        });
      }
      return loaded;
    },
    [notifyError, rpc],
  );

  const refreshApprovalsOnce = useCallback(
    async (sessionId: string): Promise<void> => {
      if (!stateRef.current.transcripts[sessionId]) return;
      const startedAt = Date.now() - 2000;
      let result: ApprovalListResult;
      try {
        result = await rpc<ApprovalListResult>("approval.list", { session_id: sessionId });
      } catch (error) {
        if (!isUnauthorized(error)) console.warn("approval.list failed", error);
        return;
      }
      const transcript = stateRef.current.transcripts[sessionId];
      const events = transcript?.events ?? [];
      const existing = transcript?.pendingApprovals ?? [];
      const out: PendingApproval[] = [];
      for (const row of result.approvals ?? []) {
        if (row.session_id && row.session_id !== sessionId) continue;
        const base = existing.find((item) => item.approval_id === row.approval_id);
        if (row.kind === "patch") {
          let proposed: Record<string, any> | undefined;
          for (let index = events.length - 1; index >= 0; index--) {
            const event = events[index];
            const payload = event.payload as Record<string, any>;
            if (
              event.kind === "patch_proposed" &&
              payload.patch_id === row.approval_id
            ) {
              proposed = payload;
              break;
            }
          }
          out.push({
            ...(base ?? {}),
            approval_id: row.approval_id,
            kind: "patch",
            patch_id: row.approval_id,
            tool: row.tool || proposed?.tool || base?.tool || "",
            summary: proposed?.summary ?? row.summary ?? base?.summary ?? "",
            path: proposed?.path ?? base?.path,
            diff: proposed?.diff ?? base?.diff,
            hunks: proposed?.hunks ?? base?.hunks,
            session_id: sessionId,
            session_name: row.session_name,
            created_ms: row.created_ms ?? base?.created_ms,
          });
        } else {
          const reqEvent = events.find(
            (event) =>
              event.kind === "approval_required" &&
              (event.payload as Record<string, any>).approval_id === row.approval_id,
          )?.payload as Record<string, any> | undefined;
          out.push({
            ...(reqEvent ?? {}),
            ...(base ?? {}),
            approval_id: row.approval_id,
            kind: "tool",
            tool: row.tool || base?.tool || reqEvent?.tool || "",
            summary: row.summary || base?.summary || reqEvent?.summary || "",
            session_id: sessionId,
            session_name: row.session_name,
            agent_name: base?.agent_name ?? reqEvent?.agent_name ?? row.agent_name,
            created_ms: row.created_ms ?? base?.created_ms ?? reqEvent?.created_ms,
          } as PendingApproval);
        }
      }
      const ids = new Set(out.map((item) => item.approval_id));
      for (const recent of existing) {
        if (!ids.has(recent.approval_id) && (recent.created_ms ?? 0) >= startedAt) {
          out.push(recent);
        }
      }
      out.sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));
      dispatch({ type: "approvals/set", sessionId, approvals: out });
    },
    [rpc],
  );

  const refreshApprovals = useCallback(
    async (sessionId: string): Promise<void> => {
      if (!stateRef.current.transcripts[sessionId]) return;
      // SSE bursts (turn.completed, session.updated idle, several patch events)
      // can request the same session's approvals several times in one frame.
      // Coalesce them: share the in-flight call and run at most one follow-up.
      const existing = approvalsFlightRef.current.get(sessionId);
      if (existing) {
        existing.again = true;
        return existing.promise;
      }
      const flight = { again: false, promise: Promise.resolve() };
      flight.promise = (async () => {
        try {
          do {
            flight.again = false;
            await refreshApprovalsOnce(sessionId);
          } while (flight.again && stateRef.current.transcripts[sessionId]);
        } finally {
          approvalsFlightRef.current.delete(sessionId);
        }
      })();
      approvalsFlightRef.current.set(sessionId, flight);
      return flight.promise;
    },
    [refreshApprovalsOnce],
  );

  const ensureTranscript = useCallback(
    async (sessionId: string): Promise<void> => {
      const inFlight = hydrationRef.current.get(sessionId);
      if (inFlight) return inFlight;
      const current = stateRef.current.transcripts[sessionId];
      if (current?.loaded) return;
      const epoch = authEpochRef.current;
      dispatch({ type: "transcript/loading", sessionId, loading: true });
      const flight = (async () => {
        try {
          const attach = await rpc<AttachResult>("session.attach", {
            session_id: sessionId,
            tail: 400,
          });
          if (epoch !== authEpochRef.current) return;
          dispatch({ type: "session/upsert", session: attach.session });
          dispatch({
            type: "transcript/attach",
            sessionId,
            session: attach.session,
            events: attach.events ?? [],
            hasMore: Boolean(attach.has_more),
            queued: attach.queued ?? [],
            goal: attach.goal ?? null,
          });
          await refreshApprovals(sessionId);
        } catch (error) {
          if (epoch === authEpochRef.current && !isUnauthorized(error)) {
            dispatch({
              type: "transcript/loading",
              sessionId,
              loading: false,
              error: errorMessage(error),
            });
            notifyError(error, "load transcript");
          }
        }
      })();
      hydrationRef.current.set(sessionId, flight);
      void flight.finally(() => {
        if (hydrationRef.current.get(sessionId) === flight) {
          hydrationRef.current.delete(sessionId);
        }
      });
      return flight;
    },
    [notifyError, refreshApprovals, rpc],
  );

  const scheduleBackgroundHydration = useCallback(
    (ids: string[]): void => {
      for (const id of ids) hydrationQueueRef.current.add(id);
      if (backgroundTimerRef.current !== null) return;
      backgroundTimerRef.current = setTimeout(() => {
        backgroundTimerRef.current = null;
        const queued = [...hydrationQueueRef.current];
        hydrationQueueRef.current.clear();
        if (stateRef.current.auth !== "authenticated") return;
        for (const id of queued) {
          void ensureTranscript(id).catch((error) => {
            if (!isUnauthorized(error)) notifyError(error, "load transcript");
          });
        }
      }, BACKGROUND_HYDRATION_DELAY_MS);
    },
    [ensureTranscript, notifyError],
  );

  const reloadTranscript = useCallback(
    (sessionId: string): Promise<void> => {
      dispatch({ type: "session/reset", sessionId });
      resetStreaming(sessionId);
      dispatch({ type: "transcript/loading", sessionId, loading: true });
      const reloadFlight = (async () => {
        // Let the reset land before the fresh attach merges into an empty set.
        await Promise.resolve();
        try {
          const attach = await rpc<AttachResult>("session.attach", {
            session_id: sessionId,
            tail: 400,
          });
          dispatch({ type: "session/upsert", session: attach.session });
          dispatch({
            type: "transcript/attach",
            sessionId,
            session: attach.session,
            events: attach.events ?? [],
            hasMore: Boolean(attach.has_more),
            queued: attach.queued ?? [],
            goal: attach.goal ?? null,
          });
          await refreshApprovals(sessionId);
        } catch (error) {
          if (!isUnauthorized(error)) {
            dispatch({
              type: "transcript/loading",
              sessionId,
              loading: false,
              error: errorMessage(error),
            });
            notifyError(error, "reload transcript");
          }
        }
      })();
      hydrationRef.current.set(sessionId, reloadFlight);
      void reloadFlight.finally(() => {
        if (hydrationRef.current.get(sessionId) === reloadFlight) {
          hydrationRef.current.delete(sessionId);
        }
      });
      return reloadFlight;
    },
    [notifyError, refreshApprovals, rpc],
  );

  const loadOlder = useCallback(
    async (sessionId: string): Promise<void> => {
      const transcript = stateRef.current.transcripts[sessionId];
      if (!transcript || transcript.loading || transcript.events.length === 0) return;
      const oldest = transcript.events[0].seq;
      dispatch({ type: "transcript/loading", sessionId, loading: true });
      try {
        const page = await rpc<{
          events: typeof transcript.events;
          has_more?: boolean;
        }>("session.events", {
          session_id: sessionId,
          before_seq: oldest,
          limit: 200,
        });
        dispatch({
          type: "transcript/attach",
          sessionId,
          session: transcript.session,
          events: page.events ?? [],
          hasMore: Boolean(page.has_more),
          queued: transcript.queued,
          goal: transcript.goal,
          older: true,
        });
      } catch (error) {
        dispatch({ type: "transcript/loading", sessionId, loading: false });
        notifyError(error, "load older events");
      }
    },
    [notifyError, rpc],
  );

  const openSession = useCallback(
    async (sessionId: string, options: { focus?: boolean } = {}): Promise<void> => {
      const session = stateRef.current.sessions.find((item) => item.id === sessionId);
      if (!session) return;
      const key = workspaceKeyForSession(session, stateRef.current.projects);
      const existing = stateRef.current.workspaces[key];
      let base: WorkspaceState | SharedWorkspace | null = null;
      if (!existing?.loaded) {
        base = await loadWorkspaceInternal(key, {
          preferredSession: sessionId,
          sessionsList: stateRef.current.sessions,
        });
      } else if (!existing.dirty) {
        // Refresh from disk so changes made by the TUI are picked up when the
        // workspace is focused again.
        try {
          const raw = await rpc<SharedWorkspace>("workspace.get", { cwd: key });
          const validIds = new Set(stateRef.current.sessions.map((item) => item.id));
          const valid = (raw.sessions ?? []).filter((id) => validIds.has(id));
          let focused = raw.focused && valid.includes(raw.focused) ? raw.focused : null;
          if (!focused && valid.length > 0) focused = valid[0];
          const loaded = { sessions: valid, focused, layout: raw.layout ?? null };
          dispatch({ type: "workspace/load", cwd: key, workspace: loaded });
          base = loaded;
          if (
            valid.length !== (raw.sessions ?? []).length ||
            focused !== (raw.focused ?? null)
          ) {
            dispatch({
              type: "workspace/update",
              cwd: key,
              patch: { sessions: valid, focused, layout: loaded.layout, dirty: true },
            });
          }
        } catch {
          base = existing;
        }
      } else {
        base = existing;
      }
      const sessions = base?.sessions ?? [];
      const patch = sessions.includes(sessionId)
        ? { focused: sessionId }
        : { sessions: [...sessions, sessionId], focused: sessionId };
      dispatch({ type: "workspace/update", cwd: key, patch });
      dispatch({ type: "cwd/set", cwd: key });
      if (narrowRef.current) {
        dispatch({ type: "ui/patch", patch: { railOpen: false } });
      }
      void ensureTranscript(sessionId);
    },
    [ensureTranscript, loadWorkspaceInternal, rpc],
  );

  const createSession = useCallback(
    async (params: CreateSessionParams): Promise<Session | null> => {
      let result: SessionResult;
      try {
        result = await rpc<SessionResult>("session.create", params);
      } catch (error) {
        notifyError(error, "create session");
        return null;
      }
      const session = result.session;
      dispatch({ type: "session/upsert", session });
      const listed = await refreshSessionsInternal();
      const projects = listed?.projects ?? stateRef.current.projects;
      const key = workspaceKeyForSession(session, projects);
      let base: WorkspaceState | SharedWorkspace | null = stateRef.current.workspaces[key] ?? null;
      if (!base || !("loaded" in base) || !base.loaded) {
        base = await loadWorkspaceInternal(key, {
          preferredSession: session.id,
          sessionsList: listed?.sessions ?? [...stateRef.current.sessions, session],
        });
      }
      const sessions = base.sessions ?? [];
      const patch = sessions.includes(session.id)
        ? { focused: session.id }
        : { sessions: [...sessions, session.id], focused: session.id };
      dispatch({ type: "workspace/update", cwd: key, patch });
      dispatch({ type: "cwd/set", cwd: key });
      if (narrowRef.current) {
        dispatch({ type: "ui/patch", patch: { railOpen: false } });
      }
      void ensureTranscript(session.id);
      return session;
    },
    [ensureTranscript, loadWorkspaceInternal, notifyError, refreshSessionsInternal, rpc],
  );

  const addPane = useCallback(
    async (sessionId: string): Promise<void> => {
      await openSession(sessionId, { focus: true });
    },
    [openSession],
  );

  const removePane = useCallback((sessionId: string): void => {
    const current = stateRef.current;
    const key = current.activeCwd;
    const workspace = current.workspaces[key];
    if (!workspace) return;
    const sessions = workspace.sessions.filter((id) => id !== sessionId);
    const focused =
      workspace.focused === sessionId ? sessions[0] ?? null : workspace.focused;
    dispatch({
      type: "workspace/update",
      cwd: key,
      patch: { sessions, focused, dirty: true },
    });
    // The session is no longer visible in any workspace: drop its transcript
    // cache (drafts/images stay untouched in the composer store).
    const stillOpen = Object.entries(current.workspaces).some(
      ([cwd, ws]) => cwd !== key && ws.sessions.includes(sessionId),
    );
    if (!stillOpen) dispatch({ type: "transcript/release", sessionId });
    // Closing an untouched pane mirrors the TUI: discard the empty session so
    // opening and closing a thread does not leave a row in the picker forever.
    const transcript = current.transcripts[sessionId];
    const untouched = !transcript || !transcript.events.some((event) => event.kind === "user_message");
    if (untouched) {
      void rpc<{ deleted: boolean }>("session.delete_if_empty", { session_id: sessionId })
        .then((result) => {
          if (result.deleted) {
            dispatch({ type: "session/remove", sessionId });
            void refreshSessionsInternal();
          }
        })
        .catch(() => undefined);
    }
  }, [refreshSessionsInternal, rpc]);

  const focusPane = useCallback((sessionId: string): void => {
    const key = stateRef.current.activeCwd;
    if (!key) return;
    const workspace = stateRef.current.workspaces[key];
    if (!workspace?.sessions.includes(sessionId)) return;
    if (workspace.focused === sessionId) return;
    dispatch({ type: "workspace/update", cwd: key, patch: { focused: sessionId } });
    void ensureTranscript(sessionId);
  }, [ensureTranscript]);

  const rotatePane = useCallback((direction: 1 | -1): void => {
    const current = stateRef.current;
    const key = current.activeCwd;
    const workspace = current.workspaces[key];
    if (!workspace || workspace.sessions.length < 2 || !workspace.focused) return;
    const index = workspace.sessions.indexOf(workspace.focused);
    if (index < 0) return;
    const target = (index + direction + workspace.sessions.length) % workspace.sessions.length;
    const sessions = [...workspace.sessions];
    [sessions[index], sessions[target]] = [sessions[target], sessions[index]];
    dispatch({
      type: "workspace/update",
      cwd: key,
      patch: { sessions, focused: workspace.focused, dirty: true },
    });
  }, []);

  const setLayout = useCallback((layout: string): void => {
    const key = stateRef.current.activeCwd;
    if (!key) {
      prefsApi.setDefaultLayout(layout);
      return;
    }
    dispatch({
      type: "workspace/update",
      cwd: key,
      patch: { layout, dirty: true },
    });
  }, [prefsApi]);

  const cycleLayout = useCallback((): void => {
    const current = stateRef.current;
    const key = current.activeCwd;
    const workspace = current.workspaces[key];
    const config = current.config;
    const enabled =
      config?.layouts.enabled && config.layouts.enabled.length > 0
        ? config.layouts.enabled
        : [...DEFAULT_LAYOUTS];
    const resolved = resolveLayout(
      workspace?.layout ?? prefRef.current.defaultLayout,
      enabled,
      config?.layouts.default ?? enabled[0],
    );
    const index = enabled.indexOf(resolved);
    const next = enabled[(index + 1 + enabled.length) % enabled.length];
    if (key) {
      dispatch({ type: "workspace/update", cwd: key, patch: { layout: next, dirty: true } });
    } else {
      prefsApi.setDefaultLayout(next);
    }
  }, [prefsApi]);

  const sendPrompt = useCallback(
    async (sessionId: string, text: string, images: string[] = []): Promise<SubmitResult> => {
      const result = await rpc<SubmitResult>("prompt.submit", {
        session_id: sessionId,
        text,
        images,
      });
      if (result.session) dispatch({ type: "session/upsert", session: result.session });
      // The daemon emits `prompt.queued` over SSE (with the text) for every
      // client including this one, so the reducer appends it exactly once.
      return result;
    },
    [rpc],
  );

  const cancelTurn = useCallback(
    async (sessionId: string): Promise<void> => {
      try {
        const result = await rpc<{ cancelled: boolean }>("prompt.cancel", {
          session_id: sessionId,
        });
        if (!result.cancelled) toast("info", "Nothing is running");
      } catch (error) {
        notifyError(error, "cancel turn");
      }
    },
    [notifyError, rpc, toast],
  );

  const recallQueued = useCallback(
    async (sessionId: string, index?: number): Promise<RecallQueuedResult | null> => {
      try {
        const result = await rpc<RecallQueuedResult>(
          "prompt.recall",
          index === undefined ? { session_id: sessionId } : { session_id: sessionId, index },
        );
        dispatch({
          type: "transcript/queuedSet",
          sessionId,
          queued: Array.isArray(result.queued) ? result.queued : [],
        });
        const previous = stateRef.current.drafts[sessionId] ?? "";
        const merged =
          previous.trim().length === 0 ? result.text : `${previous}\n${result.text}`;
        dispatch({
          type: "composer/insert",
          sessionId,
          text: merged,
          replace: true,
          images: result.images ?? [],
        });
        // Bring the shared composer to this session so the recalled text is
        // the one the user is looking at.
        focusPane(sessionId);
        return result;
      } catch (error) {
        notifyError(error, "recall queued prompt");
        try {
          const attach = await rpc<AttachResult>("session.attach", {
            session_id: sessionId,
          });
          if (Array.isArray(attach.queued)) {
            dispatch({ type: "transcript/queuedSet", sessionId, queued: attach.queued });
          }
        } catch {
          // Keep the queue view when the resync also fails.
        }
        return null;
      }
    },
    [focusPane, notifyError, rpc],
  );

  const login = useCallback(async (password: string): Promise<void> => {
    await webLogin(password);
    dispatch({ type: "auth/set", auth: "authenticated" });
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await webLogout();
    } catch {
      // A dead session still logs the UI out.
    }
    dispatch({ type: "auth/set", auth: "unauthenticated", version: stateRef.current.probeVersion });
  }, []);

  const openPanel = useCallback((panel: string, context: Record<string, unknown> = {}): void => {
    dispatch({ type: "ui/panel", panel, context });
  }, []);

  const closePanel = useCallback((): void => {
    dispatch({ type: "ui/panel", panel: null });
  }, []);

  const setStatus = useCallback((status: string): void => {
    dispatch({ type: "status/set", status });
  }, []);

  const setError = useCallback((error: string | null): void => {
    dispatch({ type: "error/set", error });
  }, []);

  const refreshCommands = useCallback(
    async (sessionId?: string | null): Promise<void> => {
      let custom = sessionId ? stateRef.current.customCommands : [];
      let plugin = stateRef.current.pluginCommands;
      try {
        const listed = await rpc<PluginCommandList>("plugin.commands", {});
        plugin = listed.commands ?? [];
      } catch (error) {
        if (isUnauthorized(error)) return;
      }
      if (sessionId) {
        try {
          const listed = await rpc<CustomCommandList>("commands.list", { session_id: sessionId });
          custom = listed.commands ?? [];
        } catch (error) {
          if (isUnauthorized(error)) return;
        }
      }
      dispatch({ type: "commands/set", custom, plugin });
    },
    [rpc],
  );

  const refreshPluginHealth = useCallback(async (): Promise<{
    total: number;
    failed: number;
    degraded: number;
  }> => {
    let result: PluginListResult;
    try {
      result = await rpc<PluginListResult>("plugin.list", {});
    } catch (error) {
      if (!isUnauthorized(error)) console.warn("plugin.list failed", error);
      return { total: 0, failed: 0, degraded: 0 };
    }
    const plugins = result.plugins ?? [];
    try {
      const { items: contributions } = normalizePluginContributions(plugins);
      if (!samePluginContributions(stateRef.current.pluginContributions, contributions)) {
        dispatch({ type: "plugin/contributions", contributions });
      }
    } catch {
      // Malformed contribution payloads never take down the host UI.
    }
    const failed = plugins.filter((plugin) => plugin.state === "failed").length;
    const degraded = plugins.filter((plugin) => plugin.state === "degraded").length;
    if (failed + degraded > 0) {
      dispatch({
        type: "status/set",
        status: `plugin health: ${failed + degraded}/${plugins.length} need attention (/plugins doctor)`,
      });
    }
    return { total: plugins.length, failed, degraded };
  }, [rpc]);

  const openText = useCallback((context: Record<string, unknown>): void => {
    dispatch({ type: "ui/panel", panel: "text", context, pluginPanel: null });
  }, []);

  const openPluginSurface = useCallback(
    (
      plugin: string,
      id: string,
      surface: string,
      title: string,
      context: Record<string, unknown> = {},
    ): void => {
      dispatch({
        type: "ui/panel",
        panel: "plugins",
        context: { tab: "ui", plugin, id, surface, title, ...context },
        pluginPanel: { plugin, id, surface, title },
      });
    },
    [],
  );

  const showPluginPanel = useCallback(
    (
      plugin: string,
      id: string,
      surface: string,
      title: string,
      result: PluginUiRenderResult,
    ): void => {
      const body = result.node
        ? renderUiNodeText(result.node, plugin, id)
        : result.body && result.body.trim()
          ? result.body
          : "plugin returned an empty panel";
      const finalTitle = title.trim() ? title : id;
      dispatch({
        type: "ui/panel",
        panel: "text",
        context: {
          title: `${plugin} · ${finalTitle}`,
          plugin,
          id,
          surface,
          panelTitle: finalTitle,
          body,
        },
        pluginPanel: { plugin, id, surface, title: finalTitle },
      });
      dispatch({ type: "status/set", status: `${plugin} · ${finalTitle} · Esc closes` });
    },
    [],
  );

  const applyPluginUiActionResult = useCallback(
    async (
      plugin: string,
      id: string,
      action: string,
      result: PluginUiActionResult,
    ): Promise<void> => {
      if (!result.ok) {
        const message = result.error || "plugin rejected the action";
        dispatch({ type: "status/set", status: `plugin ${plugin}: ${action} failed` });
        dispatch({ type: "error/set", error: message });
      }
      if (result.prompt && result.prompt.trim()) {
        const focused =
          stateRef.current.workspaces[stateRef.current.activeCwd]?.focused ?? null;
        if (focused) {
          try {
            await sendPrompt(focused, result.prompt);
          } catch (error) {
            notifyError(error, "plugin prompt");
          }
        } else {
          dispatch({
            type: "error/set",
            error: "attach a session to run a plugin prompt",
          });
        }
      }
      if (result.close) {
        dispatch({ type: "plugin/uiClose", plugin, id });
        dispatch({
          type: "status/set",
          status: `plugin ${plugin}: ${action} closed the panel`,
        });
      } else if (result.ok && (result.node || result.body !== undefined)) {
        const panel = stateRef.current.ui.pluginPanel;
        const current =
          panel && panel.plugin === plugin && panel.id === id
            ? panel
            : { surface: "panel", title: id };
        showPluginPanel(plugin, id, current.surface, current.title, {
          title: current.title,
          node: result.node,
          body: result.body ?? undefined,
        });
      } else if (result.ok) {
        dispatch({ type: "status/set", status: `plugin ${plugin}: ${action} ok` });
      }
      await refreshPluginHealth();
    },
    [notifyError, refreshPluginHealth, sendPrompt, showPluginPanel],
  );

  const applyPluginCommandResult = useCallback(
    async (sessionId: string, result: PluginCommandResult): Promise<void> => {
      if (!result.ok) {
        dispatch({ type: "error/set", error: "plugin command failed" });
        dispatch({ type: "status/set", status: "plugin command failed" });
      }
      if (result.prompt && result.prompt.trim()) {
        try {
          await sendPrompt(sessionId, result.prompt);
        } catch (error) {
          notifyError(error, "plugin command");
        }
      } else if (result.output && result.output.trim()) {
        const status = result.output.replace(/\n/g, " ").slice(0, 100);
        dispatch({ type: "status/set", status });
        dispatch({
          type: "ui/panel",
          panel: "text",
          context: { title: "plugin command", body: result.output },
          pluginPanel: null,
        });
      }
    },
    [notifyError, sendPrompt],
  );

  const uploadImage = useCallback(
    async (file: File | Blob, name?: string): Promise<UploadedImage> => {
      try {
        return await uploadImageRequest(file, name);
      } catch (error) {
        if (isUnauthorized(error)) {
          dispatch({ type: "auth/set", auth: "unauthenticated" });
        }
        throw error;
      }
    },
    [],
  );

  // Probe the login state once on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const probe = await probeSession();
        if (cancelled) return;
        dispatch({
          type: "auth/set",
          auth: probe.authenticated ? "authenticated" : "unauthenticated",
          version: probe.version,
        });
      } catch (error) {
        if (cancelled) return;
        dispatch({ type: "auth/set", auth: "unauthenticated" });
        dispatch({
          type: "toast/push",
          kind: "error",
          message: `Cannot reach eikasiad: ${errorMessage(error)}`,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Auth changes invalidate every memoised low-frequency read so a new login
  // cannot observe another user's cached session list.
  useEffect(() => {
    if (state.auth === "authenticated") return;
    authEpochRef.current += 1;
    sessionListCacheRef.current = null;
    hydrationQueueRef.current.clear();
    if (backgroundTimerRef.current !== null) {
      clearTimeout(backgroundTimerRef.current);
      backgroundTimerRef.current = null;
    }
    if (bootTimerRef.current !== null) {
      clearTimeout(bootTimerRef.current);
      bootTimerRef.current = null;
    }
  }, [state.auth]);

  useEffect(
    () => () => {
      if (backgroundTimerRef.current !== null) clearTimeout(backgroundTimerRef.current);
      if (bootTimerRef.current !== null) clearTimeout(bootTimerRef.current);
      backgroundTimerRef.current = null;
      bootTimerRef.current = null;
      hydrationQueueRef.current.clear();
      hydrationRef.current.clear();
      gapFlightRef.current.clear();
    },
    [],
  );

  // Boot config and initial workspace after login. Config, sessions and the
  // non-critical plugin/command data run concurrently; only workspace.get
  // waits on the session list because the recent session selects its key.
  const bootstrapping = useRef(false);
  useEffect(() => {
    if (state.auth !== "authenticated") {
      bootstrapping.current = false;
      return;
    }
    if (bootstrapping.current) return;
    bootstrapping.current = true;
    let cancelled = false;
    const loadConfig = async () => {
      try {
        const config = await fetchWebConfig();
        if (cancelled) return;
        dispatch({ type: "config/set", config });
      } catch (error) {
        if (isUnauthorized(error)) {
          dispatch({ type: "auth/set", auth: "unauthenticated" });
          return;
        }
        notifyError(error, "web config");
      }
    };
    (async () => {
      const configTask = loadConfig();
      const listed = await cachedSessionList();
      if (cancelled) return;
      if (listed) {
        const recent = [...listed.sessions]
          .filter((session) => !session.archived)
          .sort((a, b) => b.updated_at - a.updated_at)[0];
        if (recent) {
          const key = workspaceKeyForSession(recent, listed.projects);
          const loaded = await loadWorkspaceInternal(key, {
            preferredSession: recent.id,
            sessionsList: listed.sessions,
          });
          if (cancelled) return;
          const sessions = loaded.sessions;
          let focused = loaded.focused;
          if (sessions.length === 0) {
            // First visit: show the most recent session and let the debounced
            // saver record the workspace for the TUI to share.
            focused = recent.id;
            dispatch({
              type: "workspace/update",
              cwd: key,
              patch: { sessions: [recent.id], focused: recent.id, dirty: true },
            });
          } else if (!loaded.focused) {
            focused = sessions[0];
            dispatch({
              type: "workspace/update",
              cwd: key,
              patch: { focused: sessions[0], dirty: true },
            });
          }
          const openIds = sessions.length === 0 ? [recent.id] : sessions;
          if (focused) void ensureTranscript(focused);
          const background = openIds.filter((id) => id !== focused);
          if (background.length > 0) scheduleBackgroundHydration(background);
        }
      }
      // Plugin health and commands are not needed for first paint.
      bootTimerRef.current = setTimeout(() => {
        bootTimerRef.current = null;
        if (cancelled || stateRef.current.auth !== "authenticated") return;
        void refreshPluginHealth();
      }, 0);
      await configTask;
    })().finally(() => {
      bootstrapping.current = false;
    });
    return () => {
      cancelled = true;
    };
  }, [
    state.auth,
    ensureTranscript,
    loadWorkspaceInternal,
    notifyError,
    refreshPluginHealth,
    cachedSessionList,
    scheduleBackgroundHydration,
  ]);

  // Keep custom and plugin commands in sync with the focused session.
  const focusedSessionId = state.workspaces[state.activeCwd]?.focused ?? null;
  useEffect(() => {
    if (state.auth !== "authenticated") return;
    void refreshCommands(focusedSessionId);
  }, [state.auth, state.activeCwd, focusedSessionId, refreshCommands]);

  // Every session opened in any workspace pane gets a transcript, focused or
  // not. The SSE handler drops scoped notifications for sessions without a
  // transcript entry, so an unfocused pane would otherwise never receive
  // events until it was clicked.
  const openSessionKey = useMemo(() => {
    if (state.auth !== "authenticated") return "";
    const ids = new Set<string>();
    for (const workspace of Object.values(state.workspaces)) {
      for (const id of workspace.sessions ?? []) ids.add(id);
    }
    return [...ids].sort().join("\n");
  }, [state.auth, state.workspaces]);
  useEffect(() => {
    if (!openSessionKey) return;
    const ids = openSessionKey.split("\n").filter(Boolean);
    const focused = focusedSessionId && ids.includes(focusedSessionId) ? focusedSessionId : null;
    if (focused) void ensureTranscript(focused);
    const background = ids.filter((id) => id !== focused);
    if (background.length > 0) scheduleBackgroundHydration(background);
  }, [openSessionKey, focusedSessionId, ensureTranscript, scheduleBackgroundHydration]);

  // Active workers must also have a transcript so the coordinator strip and
  // background panes show live tool/detail updates, even before they are
  // opened in a pane. Finished sessions are never hydrated here.
  const activeSessionKey = useMemo(() => {
    if (state.auth !== "authenticated") return "";
    return state.sessions
      .filter((session) => isActiveSession(session))
      .map((session) => session.id)
      .sort()
      .join("\n");
  }, [state.auth, state.sessions]);
  useEffect(() => {
    if (!activeSessionKey) return;
    const ids = activeSessionKey.split("\n").filter(Boolean);
    const focused = focusedSessionId && ids.includes(focusedSessionId) ? focusedSessionId : null;
    if (focused) void ensureTranscript(focused);
    const background = ids.filter((id) => id !== focused);
    if (background.length > 0) scheduleBackgroundHydration(background);
  }, [activeSessionKey, focusedSessionId, ensureTranscript, scheduleBackgroundHydration]);

  // Persist workspace changes with a debounce whenever anything is dirty.
  const saverRef = useRef<WorkspaceSaver | null>(null);
  if (!saverRef.current) {
    saverRef.current = new WorkspaceSaver({
      save: (cwd, workspace) => api().rpc<SharedWorkspace>("workspace.set", { cwd, ...workspace }),
      getState: () => stateRef.current,
      dispatch,
      delayMs: 450,
      shouldRetry: (error) => !isUnauthorized(error),
      onError: (error) => {
        if (isUnauthorized(error)) {
          dispatch({ type: "auth/set", auth: "unauthenticated" });
          return;
        }
        notifyError(error, "save workspace");
      },
    });
  }
  useEffect(() => {
    if (state.auth !== "authenticated") {
      saverRef.current?.cancelAll();
      return;
    }
    for (const [key, workspace] of Object.entries(state.workspaces)) {
      if (workspace.loaded && workspace.dirty) saverRef.current?.schedule(key);
    }
  }, [state.workspaces, state.auth]);
  useEffect(() => () => saverRef.current?.dispose(), []);

  // Single SSE stream, always subscribed to all notifications so background
  // sessions and approvals keep the rail live; gap fill on every open handles
  // frames missed while reconnecting.
  useEffect(() => {
    if (state.auth !== "authenticated") return;
    let stopped = false;
    const abort = new AbortController();
    let attempt = 0;
    let openedBefore = false;

    let syncing = false;
    let syncQueued = false;
    let syncQueuedRefresh = false;
    const fillSession = (sessionId: string): Promise<void> => {
      const existing = gapFlightRef.current.get(sessionId);
      if (existing) return existing;
      const flight = (async () => {
        const latest = stateRef.current.transcripts[sessionId];
        if (!latest?.loaded) return;
        const lastSeq = latest.events.length
          ? latest.events[latest.events.length - 1].seq
          : 0;
        try {
          const result = await rpc<AttachResult>("session.attach", {
            session_id: sessionId,
            since_seq: lastSeq,
          });
          const current = stateRef.current.transcripts[sessionId];
          if (!current) return;
          dispatch({
            type: "transcript/attach",
            sessionId,
            session: result.session ?? current.session,
            events: result.events ?? [],
            hasMore: result.has_more ?? current.hasMore,
            queued: result.queued ?? current.queued,
            goal: result.goal ?? current.goal,
            since: true,
          });
          const attached = result.events ?? [];
          if (
            attached.some(
              (event) =>
                event.kind === "assistant_message" || event.kind === "context_cleared",
            )
          ) {
            resetStreaming(sessionId);
          }
          // Approvals coalesce separately; no full attach runs after since_seq.
          void refreshApprovals(sessionId);
        } catch (error) {
          if (isUnauthorized(error)) throw error;
        } finally {
          gapFlightRef.current.delete(sessionId);
        }
      })();
      gapFlightRef.current.set(sessionId, flight);
      return flight;
    };
    const syncGaps = async (refreshList: boolean) => {
      if (syncing) {
        syncQueued = true;
        syncQueuedRefresh = syncQueuedRefresh || refreshList;
        return;
      }
      syncing = true;
      try {
        if (refreshList) await refreshSessionsInternal();
        const openIds = new Set<string>();
        for (const workspace of Object.values(stateRef.current.workspaces)) {
          for (const id of workspace.sessions ?? []) openIds.add(id);
        }
        // Background active workers (e.g. coordinator sub-sessions) also need
        // gap fills even when they are not mounted as a pane.
        for (const session of stateRef.current.sessions) {
          if (isActiveSession(session)) openIds.add(session.id);
        }
        const focused = stateRef.current.workspaces[stateRef.current.activeCwd]?.focused ?? null;
        const orderedLoaded = [...openIds]
          .filter((id) => stateRef.current.transcripts[id]?.loaded)
          .sort((a, b) => {
            if (a === focused) return -1;
            if (b === focused) return 1;
            return 0;
          });
        // Unloaded open panes hydrate in the background; gap fill only runs on
        // loaded panes so reconnect stays cheap.
        const pendingHydration = [...openIds].filter(
          (id) => !stateRef.current.transcripts[id]?.loaded,
        );
        if (pendingHydration.length > 0) scheduleBackgroundHydration(pendingHydration);
        // Fill gaps in parallel batches so a reconnect with many open panes
        // finishes quickly without flooding the daemon with hundreds of calls.
        for (let index = 0; index < orderedLoaded.length; index += 4) {
          const batch = orderedLoaded.slice(index, index + 4);
          await Promise.allSettled(batch.map((sessionId) => fillSession(sessionId)));
        }
      } finally {
        syncing = false;
        if (syncQueued) {
          const refresh = syncQueuedRefresh;
          syncQueued = false;
          syncQueuedRefresh = false;
          void syncGaps(refresh);
        }
      }
    };

    // `stream.lagged` is broadcast globally (no session_id) when the daemon's
    // SSE broadcast channel drops frames. Coalesce bursts into one gap sweep
    // across every loaded pane; fillSession dedupes per session and syncGaps
    // already serialises overlapping sweeps.
    let laggedTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLaggedSync = () => {
      if (laggedTimer !== null) return;
      laggedTimer = setTimeout(() => {
        laggedTimer = null;
        if (stopped) return;
        void syncGaps(false);
      }, 100);
    };

    // A tab restored from the background may have missed live updates even if
    // the SSE socket survived. Re-list sessions and fill every loaded pane.
    const onVisibility = () => {
      if (stopped || document.visibilityState === "hidden") return;
      void syncGaps(true);
    };
    document.addEventListener("visibilitychange", onVisibility);

    // Safety net for long-running sessions when no SSE event arrives for a
    // while: catch up only when a loaded open session is actually active.
    // Idle/finished sessions cause no RPC. The single-flight map and syncGaps
    // serialisation coalesce with reconnect/lagged fills.
    const activeCatchupTimer = setInterval(() => {
      if (stopped || document.visibilityState === "hidden") return;
      const current = stateRef.current;
      if (current.auth !== "authenticated") return;
      const hasActive = current.sessions.some(
        (session) =>
          Boolean(current.transcripts[session.id]?.loaded) &&
          (isActiveSession(session) || Boolean(current.transcripts[session.id]?.streaming.turnId)),
      );
      if (hasActive) void syncGaps(false);
    }, 15_000);

    // Streaming deltas can arrive dozens of times a second. Coalesce text and
    // reasoning per session and dispatch once per animation frame so React
    // renders at display rate instead of per token.
    const pendingDeltas = new Map<
      string,
      { turnId?: string; delta: string; reasoning: string }
    >();
    let deltaScheduled = false;
    let deltaFrame: number | ReturnType<typeof setTimeout> | null = null;
    const flushDeltas = () => {
      deltaFrame = null;
      deltaScheduled = false;
      if (pendingDeltas.size === 0) return;
      const batches = [...pendingDeltas.entries()];
      pendingDeltas.clear();
      for (const [id, pending] of batches) {
        const openInPane = Object.values(stateRef.current.workspaces).some(
          (workspace) => (workspace.sessions ?? []).includes(id),
        );
        if (!stateRef.current.transcripts[id] && !openInPane) continue;
        // The token text lives in the small streaming store (subscribed only by
        // the live region), so a frame does not replace the app state and
        // re-render the whole tree. Only a turn id change touches the reducer.
        if (
          pending.turnId &&
          stateRef.current.transcripts[id]?.streaming.turnId !== pending.turnId
        ) {
          dispatch({ type: "transcript/delta", sessionId: id, turnId: pending.turnId });
        }
        appendStreaming(id, pending.delta || undefined, pending.reasoning || undefined);
      }
    };
    const queueDelta = (
      sessionId: string,
      p: Record<string, any>,
      reasoning: boolean,
    ) => {
      const entry = pendingDeltas.get(sessionId) ?? {
        turnId: undefined,
        delta: "",
        reasoning: "",
      };
      if (typeof p.turn_id === "string") entry.turnId = p.turn_id;
      if (reasoning) entry.reasoning += String(p.delta ?? p.reasoning ?? "");
      else entry.delta += String(p.delta ?? "");
      pendingDeltas.set(sessionId, entry);
      if (deltaScheduled) return;
      deltaScheduled = true;
      if (typeof requestAnimationFrame === "function") {
        deltaFrame = requestAnimationFrame(flushDeltas);
      } else {
        deltaFrame = setTimeout(flushDeltas, 16);
      }
    };

    const handleNotification = (notification: Notification) => {
      const sessionId = notificationSessionId(notification);
      if (notification.method === "stream.lagged") {
        scheduleLaggedSync();
      }
      const activeSession = sessionId
        ? stateRef.current.sessions.find((item) => item.id === sessionId)
        : undefined;
      const active = isActiveSession(activeSession);
      const openInPane =
        sessionId !== undefined &&
        Object.values(stateRef.current.workspaces).some((workspace) =>
          (workspace.sessions ?? []).includes(sessionId),
        );
      if (
        sessionId &&
        transcriptScoped(notification.method) &&
        !stateRef.current.transcripts[sessionId] &&
        !openInPane &&
        !active
      ) {
        return;
      }
      if (
        sessionId &&
        transcriptScoped(notification.method) &&
        !stateRef.current.transcripts[sessionId] &&
        (openInPane || active)
      ) {
        void ensureTranscript(sessionId);
      }
      if (
        sessionId &&
        (notification.method === "message.delta" ||
          notification.method === "reasoning.delta")
      ) {
        queueDelta(sessionId, notification.params as Record<string, any>, notification.method === "reasoning.delta");
        return;
      }
      // Apply any buffered tokens before ordering-sensitive events land so a
      // turn.completed or assistant_message never arrives ahead of its deltas.
      flushDeltas();
      if (
        sessionId &&
        (notification.method === "turn.started" ||
          notification.method === "turn.completed" ||
          notification.method === "message.reset" ||
          notification.method === "session.reset" ||
          notification.method === "session.deleted")
      ) {
        resetStreaming(sessionId);
      }
      if (notification.method === "session.event" && sessionId) {
        const event = notification.params as Record<string, any>;
        if (event?.kind === "assistant_message" || event?.kind === "context_cleared") {
          resetStreaming(sessionId);
        }
      }
      for (const action of actionsForNotification(notification)) {
        dispatch(action);
      }
      if (
        notification.method === "session.updated" ||
        notification.method === "session.deleted" ||
        notification.method === "session.reset" ||
        notification.method === "config.reloaded"
      ) {
        // Session membership or config changed: drop the short-lived list cache.
        sessionListCacheRef.current = null;
      }
      if (sessionId) {
        const p = notification.params as Record<string, any>;
        if (
          notification.method === "turn.completed" ||
          notification.method === "tool.approval_required" ||
          notification.method === "input.required" ||
          notification.method === "patch.proposed" ||
          notification.method === "patch.applied" ||
          notification.method === "patch.rejected" ||
          notification.method === "patch.conflict" ||
          notification.method === "session.attention" ||
          (notification.method === "session.updated" &&
            (p.status === "awaiting_approval" ||
              p.status === "awaiting_input" ||
              p.status === "idle"))
        ) {
          void refreshApprovals(sessionId);
        }
        if (notification.method === "turn.completed" && p.error?.message) {
          dispatch({
            type: "toast/push",
            kind: "error",
            message: String(p.error.message),
          });
        }
        if (notification.method === "session.deleted" || notification.method === "session.reset") {
          // Nothing else to do; the reducer handles workspace cleanup.
        }
      }
      if (notification.method === "config.reloaded") {
        const params = notification.params as Record<string, any>;
        const layers = Array.isArray(params.paths) ? params.paths.length : 0;
        void (async () => {
          try {
            const config = await fetchWebConfig();
            dispatch({ type: "config/set", config });
          } catch (error) {
            if (isUnauthorized(error)) return;
          }
          await refreshSessionsInternal();
          const focused = stateRef.current.workspaces[stateRef.current.activeCwd]?.focused ?? null;
          await refreshCommands(focused);
          const status = `config reloaded (${layers} layer(s))`;
          dispatch({ type: "status/set", status });
          dispatch({ type: "toast/push", kind: "success", message: status });
          await refreshPluginHealth();
        })().catch(() => undefined);
      }
    };

    const run = async () => {
      while (!stopped) {
        dispatch({
          type: "connection/set",
          connection: openedBefore ? "reconnecting" : "connecting",
        });
        let sawOpen = false;
        try {
          for await (const notification of api().events({ all: true, signal: abort.signal })) {
            if (stopped) break;
            if (!sawOpen) {
              sawOpen = true;
              attempt = 0;
              dispatch({ type: "connection/set", connection: "open" });
              dispatch({ type: "eventStream/opened" });
              const wasReconnect = openedBefore;
              openedBefore = true;
              // The initial connection has no missed events: bootstrap and
              // pane hydration already load the current transcript. Only a
              // reconnect needs to fill the gap since the last seen seq.
              if (wasReconnect) void syncGaps(true);
            }
            handleNotification(notification);
          }
        } catch (error) {
          if (stopped || abort.signal.aborted) break;
          if (isUnauthorized(error)) {
            dispatch({ type: "auth/set", auth: "unauthenticated" });
            break;
          }
        }
        if (stopped) break;
        dispatch({ type: "connection/set", connection: "reconnecting" });
        attempt += 1;
        const delay = Math.min(10000, 500 * 2 ** Math.min(attempt, 5));
        await sleep(delay, abort.signal);
      }
    };
    void run();
    return () => {
      stopped = true;
      abort.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(activeCatchupTimer);
      if (deltaFrame !== null) {
        if (typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(deltaFrame as number);
        } else {
          clearTimeout(deltaFrame as ReturnType<typeof setTimeout>);
        }
        deltaFrame = null;
      }
      if (laggedTimer !== null) {
        clearTimeout(laggedTimer);
        laggedTimer = null;
      }
      // Tokens received before the stream closed still belong to the turn.
      flushDeltas();
      dispatch({ type: "connection/set", connection: "closed" });
    };
  }, [
    state.auth,
    notifyError,
    refreshApprovals,
    refreshCommands,
    refreshPluginHealth,
    refreshSessionsInternal,
    rpc,
  ]);

  const actions = useMemo<RuntimeActions>(
    () => ({
      dispatch,
      prefs: prefsApi.prefs,
      setTheme: prefsApi.setTheme,
      setColorscheme: prefsApi.setColorscheme,
      setFontSize: prefsApi.setFontSize,
      setDefaultLayout: prefsApi.setDefaultLayout,
      setMath: prefsApi.setMath,
      setEditor: prefsApi.setEditor,
      setRailOpen: prefsApi.setRailOpen,
      setRailWidth: prefsApi.setRailWidth,
      rpc,
      call,
      notifyError,
      toast,
      login,
      logout,
      refreshSessions,
      refreshApprovals,
      ensureTranscript,
      reloadTranscript,
      loadOlder,
      openSession,
      createSession,
      addPane,
      removePane,
      focusPane,
      rotatePane,
      setLayout,
      cycleLayout,
      sendPrompt,
      cancelTurn,
      recallQueued,
      uploadImage,
      openPanel,
      closePanel,
      setStatus,
      setError,
      refreshCommands,
      refreshPluginHealth,
      openText,
      openPluginSurface,
      showPluginPanel,
      applyPluginUiActionResult,
      applyPluginCommandResult,
    }),
    [
      prefsApi.prefs,
      prefsApi.setTheme,
      prefsApi.setColorscheme,
      prefsApi.setFontSize,
      prefsApi.setDefaultLayout,
      prefsApi.setMath,
      prefsApi.setEditor,
      prefsApi.setRailOpen,
      prefsApi.setRailWidth,
      rpc,
      call,
      notifyError,
      toast,
      login,
      logout,
      refreshSessions,
      refreshApprovals,
      ensureTranscript,
      reloadTranscript,
      loadOlder,
      openSession,
      createSession,
      addPane,
      removePane,
      focusPane,
      rotatePane,
      setLayout,
      cycleLayout,
      sendPrompt,
      cancelTurn,
      recallQueued,
      uploadImage,
      openPanel,
      closePanel,
      setStatus,
      setError,
      refreshCommands,
      refreshPluginHealth,
      openText,
      openPluginSurface,
      showPluginPanel,
      applyPluginUiActionResult,
      applyPluginCommandResult,
    ],
  );
  const value = useMemo<RuntimeValue>(() => ({ state, ...actions }), [state, actions]);
  const store = storeRef.current;

  return (
    <RuntimeContext.Provider value={value}>
      <RuntimeStoreContext.Provider value={store}>
        <RuntimeActionsContext.Provider value={actions}>
          <MathPrefsContext.Provider value={prefsApi.prefs.math}>
            {children}
          </MathPrefsContext.Provider>
        </RuntimeActionsContext.Provider>
      </RuntimeStoreContext.Provider>
    </RuntimeContext.Provider>
  );
}
