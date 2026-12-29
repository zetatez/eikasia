import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { SearchPanel } from "../features/SearchPanel";
import { initialAppState, emptyTranscript } from "../state/store";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id = "s1"): Session {
  return {
    id,
    name: "Search thread",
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

function stateWithEvents(search = "") {
  const base = initialAppState();
  const row = session();
  return {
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
          { session_id: "s1", seq: 1, ts: 1, kind: "user_message", payload: { text: "find the needle" } },
          { session_id: "s1", seq: 2, ts: 1, kind: "tool_call", payload: { call_id: "c1", tool: "exec_command", arguments: { command: "grep needle" } } },
          { session_id: "s1", seq: 3, ts: 1, kind: "tool_result", payload: { call_id: "c1", tool: "exec_command", ok: true, output: "needle output" } },
          { session_id: "s1", seq: 4, ts: 1, kind: "assistant_message", payload: { text: "unrelated reply" } },
        ],
      },
    },
    ui: { ...base.ui, search },
  } as never;
}

describe("transcript and panel search", () => {
  it("filters a tool_result through its tool_call card without dropping matches", () => {
    const runtime = makeRuntime({ state: stateWithEvents("needle") });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelector(".filter-note")?.textContent).toContain("Showing 3 of 4 events");
    expect(screen.getByText(/find the needle/)).toBeInTheDocument();
  });

  it("SearchPanel matches fields via eventSearchText", () => {
    const runtime = makeRuntime({ state: stateWithEvents() });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SearchPanel context={{ sessionId: "s1" }} />
      </RuntimeTestProvider>,
    );
    fireEvent.change(screen.getByPlaceholderText(/Search messages/), { target: { value: "needle" } });
    expect(screen.getByText(/matching events/).textContent).toContain("3 matching events");
    expect(screen.getByText(/grep needle/)).toBeInTheDocument();
    expect(screen.getByText(/needle output/)).toBeInTheDocument();
  });
});
