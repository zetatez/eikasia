import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { DetailsPanel } from "../features/DetailsPanel";
import {
  RuntimeActionsContext,
  RuntimeStoreContext,
  createRuntimeStore,
} from "../state/runtime";
import { emptyTranscript, initialAppState, reducer } from "../state/store";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id: string): Session {
  return {
    id,
    name: `Thread ${id}`,
    cwd: "/repo",
    status: "idle",
    model: "test-model",
    plan_model: null,
    parent_id: null,
    forked_from_seq: null,
    worktree: null,
    origin: "user",
    mode: "build",
    interrupt: "always",
    agent: null,
    archived: false,
    project_id: "p1",
    role: "worker",
    name_source: "manual",
    auto_name_turns: 0,
    created_at: 1,
    updated_at: 1,
  } as Session;
}

describe("multi-pane history jump", () => {
  it("scrolls only the transcript belonging to the jump session when seq collides", () => {
    const base = initialAppState();
    const events = [
      { session_id: "s1", seq: 5, ts: 1, kind: "user_message", payload: { text: "in s1" } },
      { session_id: "s2", seq: 5, ts: 1, kind: "user_message", payload: { text: "in s2" } },
    ];
    const state = {
      ...base,
      activeCwd: "/repo",
      sessions: [session("s1"), session("s2")],
      workspaces: {
        "/repo": { sessions: ["s1", "s2"], focused: "s1", layout: "grid", loaded: true, dirty: false },
      },
      transcripts: {
        s1: { ...emptyTranscript(session("s1")), loaded: true, events: [events[0]] },
        s2: { ...emptyTranscript(session("s2")), loaded: true, events: [events[1]] },
      },
      ui: { ...base.ui, search: "", historyJump: { sessionId: "s2", seq: 5, nonce: 1 } },
    } as never;
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(
      <RuntimeTestProvider runtime={makeRuntime({ state })}>
        <Transcript sessionId="s1" />
        <Transcript sessionId="s2" />
      </RuntimeTestProvider>,
    );
    const ids = [...container.querySelectorAll(".event-row")].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    const contexts = scrollIntoView.mock.contexts as HTMLElement[];
    expect(contexts.length).toBeGreaterThan(0);
    for (const node of contexts) {
      expect(node.getAttribute("data-session-id")).toBe("s2");
    }
  });
});

describe("DetailsPanel history jump", () => {
  it("dispatches the details session/seq and scrolls only that pane when seqs collide", async () => {
    const base = initialAppState();
    const initial = {
      ...base,
      activeCwd: "/repo",
      sessions: [session("s1"), session("s2")],
      workspaces: {
        "/repo": { sessions: ["s1", "s2"], focused: "s1", layout: "grid", loaded: true, dirty: false },
      },
      transcripts: {
        s1: {
          ...emptyTranscript(session("s1")),
          loaded: true,
          events: [{ session_id: "s1", seq: 5, ts: 1, kind: "user_message", payload: { text: "in s1" } }],
        },
        s2: {
          ...emptyTranscript(session("s2")),
          loaded: true,
          events: [{ session_id: "s2", seq: 5, ts: 1, kind: "user_message", payload: { text: "in s2" } }],
        },
      },
      ui: { ...base.ui, search: "" },
    } as any;
    const store = createRuntimeStore(initial);
    const closePanel = vi.fn();
    const dispatch = vi.fn((action) => {
      store.setState(reducer(store.getState(), action));
      store.notify();
    });
    const rpc = vi.fn(async (method: string) => {
      if (method === "session.timeline") {
        return { items: [{ seq: 5, ts: 1, kind: "user_message", preview: "jump into s2" }] };
      }
      if (method === "session.todos") return { items: [] };
      if (method === "session.goal") return { goal: null };
      return {};
    });
    const runtime = makeRuntime({ state: initial, dispatch, closePanel, rpc: rpc as never });
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(
      <RuntimeStoreContext.Provider value={store}>
        <RuntimeActionsContext.Provider value={runtime as never}>
          <Transcript sessionId="s1" />
          <Transcript sessionId="s2" />
          <DetailsPanel context={{ sessionId: "s2" }} />
        </RuntimeActionsContext.Provider>
      </RuntimeStoreContext.Provider>,
    );
    const jump = await screen.findByRole("button", { name: "Jump" });
    fireEvent.click(jump);
    expect(closePanel).toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui/historyJump",
      sessionId: "s2",
      seq: 5,
    });
    await waitFor(() => expect(scrollIntoView.mock.contexts.length).toBeGreaterThan(0));
    const ids = [...container.querySelectorAll(".event-row")].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const node of scrollIntoView.mock.contexts as HTMLElement[]) {
      expect(node.getAttribute("data-session-id")).toBe("s2");
    }
  });
});
