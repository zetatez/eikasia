import { describe, expect, it } from "vitest";
import type { Event as SessionEvent, Session } from "../../../clients/ts/src/index.ts";
import {
  actionsForNotification,
  initialAppState,
  mergeEvents,
  reducer,
  type AppState,
  type Action,
} from "../state/store";

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    name: `Thread ${id}`,
    cwd: "/tmp/project",
    status: "idle",
    model: "test-model",
    plan_model: null,
    parent_id: null,
    forked_from_seq: null,
    worktree: null,
    origin: "local",
    mode: "build",
    interrupt: "always",
    agent: null,
    archived: false,
    project_id: null,
    role: "standalone",
    name_source: "user",
    auto_name_turns: 0,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  } as Session;
}

function event(
  kind: SessionEvent["kind"],
  seq: number,
  payload: Record<string, unknown>,
  sessionId = "s1",
): SessionEvent {
  return { session_id: sessionId, seq, ts: seq * 1000, kind, payload };
}

function run(state: AppState, ...actions: Action[]): AppState {
  return actions.reduce((current, action) => reducer(current, action), state);
}

describe("store transcript reduction", () => {
  it("derives pending approvals and inputs when attaching a transcript", () => {
    const state = run(
      initialAppState(),
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: [
          event("approval_required", 1, { approval_id: "a1", tool: "exec_command", summary: "run tests" }),
          event("approval_resolved", 2, { approval_id: "a0" }),
          event("input_required", 3, { input_id: "i1", call_id: "c1", questions: [{ id: "q1", question: "Continue?" }] }),
          event("input_required", 4, { input_id: "i2", call_id: "c2", questions: [] }),
          event("input_answered", 5, { input_id: "i2", answers: { q: ["yes"] } }),
        ],
        hasMore: true,
        queued: ["queued prompt"],
        goal: { text: "finish the feature", status: "active" },
      },
    );
    const transcript = state.transcripts.s1;
    expect(transcript.loaded).toBe(true);
    expect(transcript.events.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(transcript.pendingApprovals.map((item) => item.approval_id)).toEqual(["a1"]);
    expect(transcript.pendingApprovals[0].session_id).toBe("s1");
    expect(transcript.pendingInputs.map((item) => item.input_id)).toEqual(["i1"]);
    expect(transcript.queued).toEqual(["queued prompt"]);
    expect(transcript.goal?.text).toBe("finish the feature");
    expect(transcript.hasMore).toBe(true);
  });

  it("fills a reconnect gap without resurrecting resolved approvals or inputs", () => {
    const base = run(
      initialAppState(),
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: [
          event("approval_required", 1, { approval_id: "a1", tool: "bash", summary: "pending" }),
          event("input_required", 2, { input_id: "i1", questions: [] }),
        ],
        hasMore: false,
        queued: [],
        goal: null,
      },
      {
        type: "approvals/upsert",
        sessionId: "s1",
        approval: {
          approval_id: "a-rich",
          tool: "bash",
          summary: "rich details from live notification",
          session_id: "s1",
          created_ms: 4242,
        },
      },
    );
    const next = reducer(base, {
      type: "transcript/attach",
      sessionId: "s1",
      session: session("s1", { status: "idle" }),
      events: [
        event("approval_required", 3, { approval_id: "a2", tool: "write", summary: "new" }),
        event("approval_resolved", 4, { approval_id: "a1" }),
        event("input_answered", 5, { input_id: "i1", answers: { q: ["done"] } }),
      ],
      hasMore: false,
      queued: [],
      goal: { text: "gap goal" },
      since: true,
    });
    const transcript = next.transcripts.s1;
    expect(transcript.events.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(transcript.pendingApprovals.map((item) => item.approval_id)).toEqual(["a-rich", "a2"]);
    expect(transcript.pendingApprovals[0].created_ms).toBe(4242);
    expect(transcript.pendingInputs).toEqual([]);
    expect(transcript.goal?.text).toBe("gap goal");
    expect(transcript.loaded).toBe(true);
  });

  it("keeps live SSE events arriving before the attach resolves", () => {
    const base = run(
      initialAppState(),
      { type: "transcript/event", event: event("user_message", 2, { text: "second" }) },
    );
    const next = reducer(base, {
      type: "transcript/attach",
      sessionId: "s1",
      session: session("s1"),
      events: [
        event("user_message", 1, { text: "first" }),
        event("user_message", 2, { text: "second" }),
      ],
      hasMore: false,
      queued: [],
      goal: null,
    });
    expect(next.transcripts.s1.events.map((item) => item.seq)).toEqual([1, 2]);
    expect(next.transcripts.s1.loaded).toBe(true);
  });

  it("streams deltas and lets the persisted assistant message clear them", () => {
    let state = run(
      initialAppState(),
      { type: "transcript/turnStarted", sessionId: "s1", turnId: "t1" },
      { type: "transcript/delta", sessionId: "s1", delta: "Hel" },
      { type: "transcript/delta", sessionId: "s1", delta: "lo" },
      { type: "transcript/delta", sessionId: "s1", reasoning: "thinking" },
      { type: "transcript/toolStarted", sessionId: "s1", callId: "c1" },
    );
    expect(state.transcripts.s1.streaming).toEqual({ turnId: "t1", text: "Hello", reasoning: "thinking" });
    expect(state.transcripts.s1.toolStatus.c1.running).toBe(true);

    state = reducer(state, {
      type: "transcript/event",
      event: event("assistant_message", 10, { text: "Hello" }),
    });
    expect(state.transcripts.s1.streaming.text).toBe("");
    expect(state.transcripts.s1.streaming.reasoning).toBe("");

    state = reducer(state, {
      type: "transcript/event",
      event: event("tool_result", 11, { call_id: "c1", ok: false, denied: true, duration_ms: 321 }),
    });
    expect(state.transcripts.s1.toolStatus.c1).toMatchObject({
      running: false,
      ok: false,
      denied: true,
      durationMs: 321,
    });

    state = reducer(state, {
      type: "transcript/turnCompleted",
      sessionId: "s1",
      error: { message: "provider failed" },
    });
    expect(state.transcripts.s1.streaming.turnId).toBeNull();
    expect(state.transcripts.s1.error).toBe("provider failed");
  });

  it("handles live approval, patch and input lifecycle events", () => {
    let state = initialAppState();
    state = reducer(state, {
      type: "transcript/event",
      event: event("approval_required", 1, { approval_id: "a1", tool: "bash", summary: "run" }),
    });
    expect(state.transcripts.s1.pendingApprovals).toHaveLength(1);

    state = reducer(state, {
      type: "transcript/event",
      event: event("approval_required", 2, { approval_id: "p1", tool: "write", summary: "patch" }),
    });
    state = reducer(state, {
      type: "transcript/event",
      event: event("patch_applied", 3, { patch_id: "p1" }),
    });
    expect(state.transcripts.s1.pendingApprovals.map((item) => item.approval_id)).toEqual(["a1"]);

    state = reducer(state, {
      type: "transcript/event",
      event: event("input_required", 4, { input_id: "i1", questions: [{ id: "q", question: "?" }] }),
    });
    expect(state.transcripts.s1.pendingInputs.map((item) => item.input_id)).toEqual(["i1"]);
    state = reducer(state, {
      type: "transcript/event",
      event: event("input_answered", 5, { input_id: "i1", answers: { q: ["ok"] } }),
    });
    expect(state.transcripts.s1.pendingInputs).toEqual([]);

    state = reducer(state, {
      type: "transcript/event",
      event: event("approval_resolved", 6, { approval_id: "a1", decision: "approve" }),
    });
    expect(state.transcripts.s1.pendingApprovals).toEqual([]);
  });

  it("clears the transcript view on context_cleared while keeping sequencing intact", () => {
    const state = run(
      initialAppState(),
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: [event("user_message", 1, { text: "old" }), event("user_message", 2, { text: "older" })],
        hasMore: true,
        queued: ["q"],
        goal: { text: "g" },
      },
      {
        type: "transcript/event",
        event: event("context_cleared", 3, {}),
      },
    );
    expect(state.transcripts.s1.events).toEqual([]);
    expect(state.transcripts.s1.hasMore).toBe(false);
    expect(state.transcripts.s1.queued).toEqual([]);
    expect(state.transcripts.s1.goal).toBeNull();
  });

  it("applies queued prompt notifications, recall lists and partial removals", () => {
    let state = run(
      initialAppState(),
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: [],
        hasMore: false,
        queued: ["first", "second"],
        goal: null,
      },
    );
    // Another client (or this one) queued a prompt: the notification carries its
    // text so the list grows without waiting for a full attach.
    state = run(
      state,
      ...actionsForNotification({
        method: "prompt.queued",
        params: { session_id: "s1", position: 3, text: "third", steering: true },
      }),
    );
    expect(state.transcripts.s1.queued).toEqual(["first", "second", "third"]);

    // A recall from any client replaces the list with the daemon's remainder
    // instead of clearing the whole queue.
    state = run(
      state,
      ...actionsForNotification({
        method: "prompt.recalled",
        params: { session_id: "s1", queued: ["first", "third"] },
      }),
    );
    expect(state.transcripts.s1.queued).toEqual(["first", "third"]);

    state = run(state, { type: "transcript/queuedRemoved", sessionId: "s1", index: 1 });
    expect(state.transcripts.s1.queued).toEqual(["first"]);

    // A queued notification without text (older daemons) is ignored.
    state = run(
      state,
      ...actionsForNotification({
        method: "prompt.queued",
        params: { session_id: "s1", position: 4 },
      }),
    );
    expect(state.transcripts.s1.queued).toEqual(["first"]);
  });
});

describe("store notifications and workspace actions", () => {
  it("deduplicates merged events by sequence number", () => {
    const merged = mergeEvents(
      [event("user_message", 2, { text: "two" }), event("user_message", 1, { text: "one" })],
      [event("user_message", 2, { text: "duplicate" }), event("user_message", 3, { text: "three" })],
    );
    expect(merged.map((item) => [item.seq, item.payload.text])).toEqual([
      [1, "one"],
      [2, "two"],
      [3, "three"],
    ]);
  });

  it("maps daemon notifications to store actions", () => {
    expect(actionsForNotification({ method: "message.delta", params: { session_id: "s1", turn_id: "t1", delta: "abc" } }))
      .toEqual([{ type: "transcript/delta", sessionId: "s1", turnId: "t1", delta: "abc" }]);
    expect(actionsForNotification({ method: "reasoning.delta", params: { session_id: "s1", reasoning: "hm" } }))
      .toEqual([{ type: "transcript/delta", sessionId: "s1", turnId: undefined, reasoning: "hm" }]);
    expect(actionsForNotification({
      method: "tool.approval_required",
      params: { session_id: "s1", approval_id: "a1", tool: "bash", summary: "run" },
    })).toEqual([
      {
        type: "approvals/upsert",
        sessionId: "s1",
        approval: { session_id: "s1", approval_id: "a1", tool: "bash", summary: "run" },
      },
    ]);
    expect(actionsForNotification({
      method: "input.required",
      params: { session_id: "s1", input_id: "i1", question: "Pick one", options: [{ label: "A", description: "" }] },
    })).toEqual([
      {
        type: "inputs/upsert",
        sessionId: "s1",
        input: {
          input_id: "i1",
          call_id: undefined,
          questions: [{ id: "answer", question: "Pick one", options: [{ label: "A", description: "" }] }],
          session_id: "s1",
        },
      },
    ]);
    expect(actionsForNotification({ method: "goal.updated", params: { session_id: "s1", goal: { text: "target" } } }))
      .toEqual([{ type: "transcript/goal", sessionId: "s1", goal: { text: "target" } }]);
    expect(actionsForNotification({ method: "prompt.failed", params: { session_id: "s1", error: "boom" } }))
      .toEqual([{ type: "toast/push", kind: "error", message: "boom" }]);
    const liveEvent = event("user_message", 7, { text: "hi" });
    expect(actionsForNotification({
      method: "session.event",
      params: liveEvent as unknown as Record<string, unknown>,
    })).toEqual([{ type: "transcript/event", event: liveEvent }]);
  });

  it("updates workspace focus/list and cleans up panes when a session is removed", () => {
    let state = initialAppState();
    state = reducer(state, {
      type: "workspace/load",
      cwd: "/repo",
      workspace: { sessions: ["s1", "s2"], focused: "s2", layout: "grid" },
    });
    state = reducer(state, {
      type: "session/upsert",
      session: session("s1", { updated_at: 10 }),
    });
    state = reducer(state, {
      type: "session/upsert",
      session: session("s2", { updated_at: 20 }),
    });

    state = reducer(state, {
      type: "workspace/update",
      cwd: "/repo",
      patch: { focused: "s1" },
    });
    expect(state.workspaces["/repo"].focused).toBe("s1");
    expect(state.workspaces["/repo"].dirty).toBe(true);

    state = reducer(state, {
      type: "session/remove",
      sessionId: "s1",
    });
    expect(state.sessions.map((item) => item.id)).toEqual(["s2"]);
    expect(state.workspaces["/repo"].sessions).toEqual(["s2"]);
    expect(state.workspaces["/repo"].focused).toBe("s2");
    expect(state.workspaces["/repo"].dirty).toBe(true);

    state = reducer(state, {
      type: "workspace/markSaved",
      cwd: "/repo",
      workspace: { sessions: ["s2"], focused: "s2", layout: "grid" },
    });
    expect(state.workspaces["/repo"].dirty).toBe(false);
  });
});
