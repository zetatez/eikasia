import { describe, expect, it } from "vitest";
import type { Event as SessionEvent, Session } from "../../../clients/ts/src/index.ts";
import {
  actionsForNotification,
  initialAppState,
  mergeEvents,
  mergeEventsWindowed,
  reducer,
  TRANSCRIPT_STORE_WINDOW,
  transcriptIndexFor,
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

describe("store event windowing and release", () => {
  function rangeEvents(start: number, count: number, sessionId = "s1"): SessionEvent[] {
    return Array.from({ length: count }, (_, index) =>
      event("assistant_message", start + index, { text: `m${start + index}` }, sessionId),
    );
  }

  it("merges sorted incoming runs in order and keeps the existing duplicate row", () => {
    const existing = rangeEvents(1, 3);
    const merged = mergeEvents(existing, rangeEvents(4, 2));
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5]);
    const withDupe = mergeEvents(existing, [
      event("assistant_message", 2, { text: "dup" }),
      event("assistant_message", 4, { text: "new" }),
    ]);
    expect(withDupe.map((item) => [item.seq, item.payload.text])).toEqual([
      [1, "m1"],
      [2, "m2"],
      [3, "m3"],
      [4, "new"],
    ]);
    const prepended = mergeEvents(rangeEvents(4, 2), rangeEvents(1, 3));
    expect(prepended.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("caps transcript/event growth at TRANSCRIPT_STORE_WINDOW and flips hasMore", () => {
    let state = run(initialAppState(), {
      type: "transcript/attach",
      sessionId: "s1",
      session: session("s1"),
      events: rangeEvents(1, TRANSCRIPT_STORE_WINDOW),
      hasMore: false,
      queued: [],
      goal: null,
    });
    expect(state.transcripts.s1.events).toHaveLength(TRANSCRIPT_STORE_WINDOW);
    expect(state.transcripts.s1.hasMore).toBe(false);

    state = run(state, {
      type: "transcript/event",
      event: event("assistant_message", TRANSCRIPT_STORE_WINDOW + 1, { text: "tail" }),
    });
    expect(state.transcripts.s1.events).toHaveLength(TRANSCRIPT_STORE_WINDOW);
    expect(state.transcripts.s1.events[0].seq).toBe(2);
    expect(state.transcripts.s1.events[state.transcripts.s1.events.length - 1].seq).toBe(
      TRANSCRIPT_STORE_WINDOW + 1,
    );
    expect(state.transcripts.s1.hasMore).toBe(true);
  });

  it("counts events trimmed by transcript/events merges as hasMore", () => {
    const result = mergeEventsWindowed(rangeEvents(1, 10), rangeEvents(11, 5), 0);
    expect(result.trimmed).toBe(false);
    const capped = reducer(
      run(initialAppState(), {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: rangeEvents(1, TRANSCRIPT_STORE_WINDOW),
        hasMore: false,
        queued: [],
        goal: null,
      }),
      {
        type: "transcript/events",
        sessionId: "s1",
        events: rangeEvents(TRANSCRIPT_STORE_WINDOW + 1, 5),
      },
    );
    expect(capped.transcripts.s1.events).toHaveLength(TRANSCRIPT_STORE_WINDOW);
    expect(capped.transcripts.s1.events[0].seq).toBe(6);
    expect(capped.transcripts.s1.hasMore).toBe(true);
  });

  it("keeps the head and tail contiguous when loadOlder pages past 2000 rows", () => {
    const attached = run(
      initialAppState(),
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: rangeEvents(2001, 2000),
        hasMore: false,
        queued: [],
        goal: null,
      },
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: rangeEvents(1801, 200),
        hasMore: false,
        queued: [],
        goal: null,
        older: true,
      },
      {
        type: "transcript/attach",
        sessionId: "s1",
        session: session("s1"),
        events: rangeEvents(1601, 200),
        hasMore: false,
        queued: [],
        goal: null,
        older: true,
      },
    );
    const events = attached.transcripts.s1.events;
    expect(events).toHaveLength(2400);
    expect(events[0].seq).toBe(1601);
    expect(events[events.length - 1].seq).toBe(4000);
    // No hole anywhere in the retained range: every seq is consecutive.
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i].seq).toBe(events[i - 1].seq + 1);
    }
    expect(events.find((item) => item.seq === 1601)?.payload.text).toBe("m1601");
    expect(events.find((item) => item.seq === 4000)?.payload.text).toBe("m4000");
    // The incremental index still sees the prepended rows.
    const cache = transcriptIndexFor(events);
    expect(cache.index.toolCallsById.size).toBe(0);
  });

  it("releases a closed session transcript and returns the same state when absent", () => {
    let state = run(initialAppState(), {
      type: "transcript/attach",
      sessionId: "s1",
      session: session("s1"),
      events: rangeEvents(1, 3),
      hasMore: false,
      queued: [],
      goal: null,
    });
    expect(state.transcripts.s1).toBeDefined();
    state = run(state, { type: "transcript/release", sessionId: "s1" });
    expect(state.transcripts.s1).toBeUndefined();
    expect(reducer(state, { type: "transcript/release", sessionId: "missing" })).toBe(state);
  });
});

describe("incremental transcript index", () => {
  const tc = (seq: number, callId: string) => event("tool_call", seq, { call_id: callId, tool: "bash", arguments: { command: "ls" } });
  const tr = (seq: number, callId: string, output = "out") => event("tool_result", seq, { call_id: callId, output });

  it("reuses the same index on append and matches results arriving before their call", () => {
    const base = [event("user_message", 1, { text: "hi" }), tc(2, "c1")];
    const first = transcriptIndexFor(base);
    expect(first.index.matchedResultSeq.size).toBe(0);
    const appended = [...base, tr(3, "c1", "first")];
    const second = transcriptIndexFor(appended, first);
    expect(second).toBe(first);
    expect(second.index.toolResults.get("c1")?.output).toBe("first");
    expect([...second.index.matchedResultSeq]).toEqual([3]);

    // Out-of-order: a tool_result whose tool_call has not arrived yet.
    const outOfOrder = [...appended, tr(5, "c2", "early"), tc(4, "c2")];
    const third = transcriptIndexFor(outOfOrder, second);
    expect(third.index.matchedResultSeq.has(5)).toBe(true);
    expect(third.index.toolCallsById.get("c2")?.seq).toBe(4);
  });

  it("keeps trims exact, including when the only tool_call leaves the window", () => {
    const events = [tc(1, "c1"), tr(2, "c1"), tc(3, "c2"), tr(4, "c2")];
    const first = transcriptIndexFor(events);
    const trimmed = events.slice(2);
    const second = transcriptIndexFor(trimmed, first);
    expect(second.index.toolResults.has("c1")).toBe(false);
    expect(second.index.toolCallsById.has("c1")).toBe(false);
    expect(second.index.matchedResultSeq.has(2)).toBe(false);
    expect(second.index.toolCallsById.get("c2")?.seq).toBe(3);

    // Trimming the call but keeping its result makes the result standalone.
    const orphaned = trimmed.slice(1);
    const third = transcriptIndexFor(orphaned, second);
    expect(third.index.matchedResultSeq.has(4)).toBe(false);
    expect(third.index.toolResults.has("c2")).toBe(false);
  });

  it("rebuilds after a reset or a replaced middle row", () => {
    const first = transcriptIndexFor([event("user_message", 1, { text: "a" }), tc(2, "c1")]);
    const replaced = [event("user_message", 1, { text: "a" }), event("user_message", 2, { text: "b" })];
    const second = transcriptIndexFor(replaced, first);
    expect(second).not.toBe(first);
    expect(second.index.toolCallsById.size).toBe(0);
    const reset = transcriptIndexFor([], second);
    expect(reset.index.toolResults.size).toBe(0);
    expect(transcriptIndexFor([event("user_message", 9, { text: "z" })], reset).index.toolCallsById.size).toBe(0);
  });

  it("trims oldest rows on append past the store window and the index follows", () => {
    let events: SessionEvent[] = [];
    for (let i = 1; i <= 3; i += 1) events.push(tc(i, `c${i}`));
    const first = transcriptIndexFor(events);
    const next = [...events, tr(4, "c1", "late result")].slice(-3);
    const second = transcriptIndexFor(next, first);
    expect(second.index.toolCallsById.has("c0")).toBe(false);
    expect(second.index.toolCallsById.get("c1")).toBeUndefined();
    expect(second.index.matchedResultSeq.size).toBe(0);
  });
});
