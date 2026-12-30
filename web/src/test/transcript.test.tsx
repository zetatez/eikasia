import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { emptyTranscript, initialAppState } from "../state/store";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id = "s1"): Session {
  return {
    id,
    name: "Windowed thread",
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

function events(count: number, matchEvery = 0) {
  return Array.from({ length: count }, (_, index) => {
    const seq = index + 1;
    const text = matchEvery && seq % matchEvery === 0 ? `needle ${seq}` : `message ${seq}`;
    return { session_id: "s1", seq, ts: seq, kind: "user_message", payload: { text } };
  });
}

function stateWith(evts: ReturnType<typeof events>, search = "") {
  const base = initialAppState();
  const row = session();
  return {
    ...base,
    activeCwd: "/repo",
    sessions: [row],
    workspaces: {
      "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
    },
    transcripts: { s1: { ...emptyTranscript(row), loaded: true, events: evts } },
    ui: { ...base.ui, search },
  } as never;
}

describe("Transcript windowing", () => {
  it("renders only the newest 320 events and reveals older pages on demand", () => {
    const runtime = makeRuntime({ state: stateWith(events(350)) });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelectorAll(".event-row")).toHaveLength(320);
    expect(screen.getByRole("button", { name: /Show 30 earlier events \(30 hidden\)/ })).toBeInTheDocument();
    expect(screen.queryByText(/message 1\b/)).toBeNull();
    expect(screen.getByText(/message 350/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Show 30 earlier events/ }));
    expect(container.querySelectorAll(".event-row")).toHaveLength(350);
    expect(screen.getByText(/message 1\b/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /earlier events/ })).toBeNull();
  });

  it("shows every matching event when a search filter is active, bypassing the window", () => {
    const runtime = makeRuntime({ state: stateWith(events(350, 10), "needle") });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelectorAll(".event-row")).toHaveLength(35);
    expect(screen.getByText(/Showing 35 of 350 events matching/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /earlier events/ })).toBeNull();
  });

  it("pairs tool_result with tool_call so the result renders inside the card once", () => {
    const row = session();
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        activeCwd: "/repo",
        sessions: [row],
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        transcripts: {
          s1: {
            ...emptyTranscript(row),
            loaded: true,
            events: [
              { session_id: "s1", seq: 1, ts: 1, kind: "user_message", payload: { text: "run it" } },
              {
                session_id: "s1",
                seq: 2,
                ts: 2,
                kind: "tool_call",
                payload: { call_id: "c1", tool: "exec_command", arguments: { command: "echo hi" } },
              },
              {
                session_id: "s1",
                seq: 3,
                ts: 3,
                kind: "tool_result",
                payload: { call_id: "c1", tool: "exec_command", ok: true, output: "hi output" },
              },
            ],
          },
        },
        ui: { ...base.ui, search: "" },
      } as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    // Three stored events: the paired tool_result is folded into the tool_call
    // card, so only two event rows render.
    expect(container.querySelectorAll(".event-row")).toHaveLength(2);
    // A successful tool starts collapsed; expanding the card reveals the paired
    // result's output exactly once.
    expect(screen.queryByText(/hi output/)).toBeNull();
    fireEvent.click(container.querySelector(".tool-head")!);
    expect(screen.getByText(/hi output/)).toBeInTheDocument();
    expect(screen.getAllByText(/hi output/)).toHaveLength(1);
  });
});
