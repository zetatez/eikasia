import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { emptyTranscript, initialAppState } from "../state/store";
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
