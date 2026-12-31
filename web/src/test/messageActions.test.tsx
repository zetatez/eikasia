import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { emptyTranscript, initialAppState } from "../state/store";
import { Transcript } from "../transcript/Transcript";
import { PickerPanel } from "../features/PickerPanel";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id = "s1"): Session {
  return {
    id,
    name: "Thread",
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

function stateWith(events: unknown[], panel?: { panel: string; panelContext: Record<string, unknown> }) {
  const row = session();
  const base = initialAppState();
  return {
    ...base,
    sessions: [row],
    workspaces: {
      "/repo": { sessions: ["s1"], focused: "s1", layout: "single", loaded: true, dirty: false },
    },
    activeCwd: "/repo",
    ui: { ...base.ui, panel: panel?.panel ?? null, panelContext: panel?.panelContext ?? {} },
    transcripts: {
      s1: { ...emptyTranscript(row), loaded: true, events },
    },
  } as never;
}

function renderTranscript(events: unknown[], openPanel = vi.fn(), panel?: { panel: string; panelContext: Record<string, unknown> }) {
  const runtime = makeRuntime({ state: stateWith(events, panel), openPanel });
  return {
    openPanel,
    ...render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Clickable user message bubble", () => {
  it("has no bottom-left ellipsis button and exposes dialog semantics on the bubble", () => {
    const { openPanel } = renderTranscript([
      { session_id: "s1", seq: 7, ts: 1, kind: "user_message", payload: { text: "please fix it" } },
    ]);
    expect(document.querySelector(".message-actions")).toBeNull();
    expect(screen.queryByText("⋯")).toBeNull();
    const bubble = screen.getByRole("button", { name: "You" });
    expect(bubble).toHaveAttribute("aria-haspopup", "dialog");
    expect(bubble).toHaveAttribute("aria-expanded", "false");
    expect(bubble).toHaveAttribute("tabindex", "0");
    expect(bubble).toHaveAttribute("title", "Message actions: revert, rewind, fork or copy here");
    fireEvent.click(bubble);
    expect(openPanel).toHaveBeenCalledWith("picker", {
      mode: "message-actions",
      sessionId: "s1",
      seq: 7,
    });
  });

  it("opens with Enter and Space, and tracks aria-expanded when the picker is open", () => {
    const first = renderTranscript([
      { session_id: "s1", seq: 7, ts: 1, kind: "user_message", payload: { text: "please fix it" } },
    ]);
    const bubble = screen.getByRole("button", { name: "You" });
    fireEvent.keyDown(bubble, { key: "Enter" });
    expect(first.openPanel).toHaveBeenCalledWith("picker", { mode: "message-actions", sessionId: "s1", seq: 7 });
    fireEvent.keyDown(bubble, { key: " " });
    expect(first.openPanel).toHaveBeenCalledTimes(2);
    first.unmount();

    renderTranscript(
      [{ session_id: "s1", seq: 7, ts: 1, kind: "user_message", payload: { text: "please fix it" } }],
      vi.fn(),
      { panel: "picker", panelContext: { mode: "message-actions", sessionId: "s1", seq: 7 } },
    );
    expect(screen.getByRole("button", { name: "You" })).toHaveAttribute("aria-expanded", "true");
  });

  it("does not open when clicking an inner link or while text is selected", () => {
    const { openPanel } = renderTranscript([
      {
        session_id: "s1",
        seq: 7,
        ts: 1,
        kind: "user_message",
        payload: { text: "see attachment", images: [{ data: "aGVsbG8=", mime: "image/png" }] },
      },
    ]);
    const link = document.querySelector(".msg-user .image-link") as HTMLElement;
    expect(link).not.toBeNull();
    fireEvent.click(link);
    expect(openPanel).not.toHaveBeenCalled();

    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "see attachment",
    } as unknown as Selection);
    fireEvent.mouseDown(screen.getByRole("button", { name: "You" }));
    fireEvent.click(screen.getByRole("button", { name: "You" }));
    expect(openPanel).not.toHaveBeenCalled();
  });

  it("leaves assistant messages and relay user reports non-clickable", () => {
    const { openPanel } = renderTranscript([
      { session_id: "s1", seq: 1, ts: 1, kind: "user_message", payload: { origin: "relay", text: "worker report" } },
      { session_id: "s1", seq: 2, ts: 1, kind: "assistant_message", payload: { text: "done" } },
    ]);
    expect(screen.queryByRole("button", { name: "You" })).toBeNull();
    fireEvent.click(document.querySelector(".msg-relay") as HTMLElement);
    fireEvent.click(document.querySelector(".msg-assistant:not(.msg-relay)") as HTMLElement);
    expect(openPanel).not.toHaveBeenCalled();
  });
});

describe("Message actions picker", () => {
  it("keeps revert, rewind, fork and copy available and closes on Escape", () => {
    const closePanel = vi.fn();
    const runtime = makeRuntime({ closePanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <PickerPanel context={{ mode: "message-actions", sessionId: "s1", seq: 7 }} />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    for (const action of ["revert", "rewind", "fork", "copy"]) {
      const rows = screen.getAllByRole("option").filter((row) =>
        (row.textContent ?? "").trim().startsWith(action),
      );
      expect(rows.length, action).toBeGreaterThan(0);
    }
    fireEvent.keyDown(screen.getByLabelText("Filter picker"), { key: "Escape" });
    expect(closePanel).toHaveBeenCalled();
  });
});
