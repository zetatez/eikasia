import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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

describe("Transcript history jump", () => {
  it("expands the window to an old event and scrolls to it inside this transcript", () => {
    const base = stateWith(events(350)) as any;
    base.ui = { ...base.ui, historyJump: { sessionId: "s1", seq: 1, nonce: 1 } };
    const runtime = makeRuntime({ state: base });
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelectorAll(".event-row")).toHaveLength(350);
    expect(container.querySelector('[data-event-seq="1"]')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("resolves a folded tool_result jump to its tool_call and expands it", () => {
    const row = session();
    const base = initialAppState();
    const state = {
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
            { session_id: "s1", seq: 2, ts: 2, kind: "tool_call", payload: { call_id: "c1", tool: "exec_command", arguments: { command: "echo hi" } } },
            { session_id: "s1", seq: 3, ts: 3, kind: "tool_result", payload: { call_id: "c1", tool: "exec_command", ok: true, output: "hi output" } },
          ],
        },
      },
      ui: { ...base.ui, search: "", historyJump: { sessionId: "s1", seq: 3, nonce: 2 } },
    } as never;
    const runtime = makeRuntime({ state });
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(screen.getByText(/hi output/)).toBeInTheDocument();
    const target = container.querySelector('[data-event-seq="2"]');
    expect(target).not.toBeNull();
    expect(scrollIntoView.mock.contexts).toContain(target);
  });

  it("clears a filter when the jump target is hidden and ignores a missing event", () => {
    const base = stateWith(events(10, 2), "needle") as any;
    base.ui = { ...base.ui, historyJump: { sessionId: "s1", seq: 1, nonce: 3 } };
    const dispatch = vi.fn();
    const runtime = makeRuntime({ state: base, dispatch });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(dispatch).toHaveBeenCalledWith({ type: "ui/patch", patch: { search: "" } });

    const missing = stateWith(events(3)) as any;
    missing.ui = { ...missing.ui, historyJump: { sessionId: "s1", seq: 999, nonce: 4 } };
    const { container } = render(
      <RuntimeTestProvider runtime={makeRuntime({ state: missing })}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelectorAll(".event-row")).toHaveLength(3);
  });
});

describe("Message role labels", () => {
  it("hides the visible 'you' label on user bubbles while keeping role semantics", () => {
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
            queued: ["next prompt"],
            events: [
              { session_id: "s1", seq: 1, ts: 1, kind: "user_message", payload: { text: "hello there" } },
              { session_id: "s1", seq: 2, ts: 1, kind: "user_message", payload: { origin: "relay", text: "worker report" } },
              { session_id: "s1", seq: 3, ts: 1, kind: "assistant_message", payload: { text: "assistant reply" } },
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
    const userBubble = container.querySelector(".msg-user:not(.msg-queued)") as HTMLElement;
    expect(userBubble).not.toBeNull();
    expect(userBubble).toHaveAttribute("aria-label", "You");
    expect(userBubble).toHaveAttribute("data-role", "user");
    // The author header is gone entirely so no empty spacing or visible "you" remains.
    expect(userBubble.querySelector(".msg-head")).toBeNull();
    expect(userBubble.querySelector(".msg-author")).toBeNull();
    expect(userBubble.textContent).not.toMatch(/\byou\b/i);
    expect(screen.queryByText(/^you$/i)).toBeNull();

    // Queued user prompts keep their badge but also drop the redundant author text.
    const queued = container.querySelector(".msg-queued") as HTMLElement;
    expect(queued).not.toBeNull();
    expect(queued.querySelector(".msg-author")).toBeNull();
    expect(queued.textContent).toContain("queued");
    expect(queued.textContent).not.toMatch(/\byou\b/i);

    // Non-user roles keep their existing visible labels.
    expect(screen.getByText("relay")).toBeInTheDocument();
    expect(screen.getByText("eikasia")).toBeInTheDocument();
    expect(container.querySelectorAll(".msg-author")).toHaveLength(2);
  });
});
