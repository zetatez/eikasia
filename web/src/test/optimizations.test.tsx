import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Composer } from "../composer/Composer";
import { ConfirmHost, confirmAction, dismissConfirm, hasPendingConfirm } from "../components/confirm";
import { Panel } from "../components/Panel";
import { PanelHost } from "../components/PanelHost";
import { initialAppState } from "../state/store";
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
    project_id: null,
    role: "worker",
    name_source: "manual",
    auto_name_turns: 0,
    created_at: 1,
    updated_at: 1,
  } as Session;
}

describe("Panel focus management", () => {
  it("focuses the first body control, traps Tab, and restores focus on close", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open</button>
          {open ? (
            <Panel title="Test panel" onClose={() => setOpen(false)}>
              <button type="button">First</button>
              <button type="button">Last</button>
            </Panel>
          ) : null}
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    fireEvent.click(trigger);
    const first = screen.getByRole("button", { name: "First" });
    const last = screen.getByRole("button", { name: "Last" });
    expect(document.activeElement).toBe(first);

    const close = screen.getByRole("button", { name: "Close panel" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.click(close);
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on Escape without leaking the key to global shortcuts and inerts background siblings", () => {
    const onClose = vi.fn();
    const globalKeydown = vi.fn();
    window.addEventListener("keydown", globalKeydown);
    const { container } = render(
      <div>
        <button type="button">Background action</button>
        <Panel title="Escapable" onClose={onClose}>
          <button type="button">Inside</button>
        </Panel>
      </div>,
    );
    const background = screen.getByRole("button", { name: "Background action" });
    expect(background).toHaveAttribute("inert");
    const inside = screen.getByRole("button", { name: "Inside" });
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(globalKeydown).not.toHaveBeenCalled();
    window.removeEventListener("keydown", globalKeydown);
    expect(container).toBeInTheDocument();
  });

  it("restores background inert state after close", () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <button type="button">Background</button>
          {open ? (
            <Panel title="Closing" onClose={() => setOpen(false)}>
              <button type="button">Body</button>
            </Panel>
          ) : null}
        </div>
      );
    }
    render(<Harness />);
    const background = screen.getByRole("button", { name: "Background" });
    expect(background).toHaveAttribute("inert");
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(background).not.toHaveAttribute("inert");
  });
});

describe("Lazy feature panels", () => {
  it("loads a requested modal panel through Suspense", async () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: { ...base, ui: { ...base.ui, panel: "settings" } },
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <PanelHost />
      </RuntimeTestProvider>,
    );
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
  });
});

describe("ConfirmHost", () => {
  it("resolves confirmAction from the in-app dialog", async () => {
    render(<ConfirmHost />);
    let result: Promise<boolean>;
    act(() => {
      result = confirmAction({ title: "Delete", message: "Delete this?", danger: true });
    });
    expect(screen.getByRole("dialog", { name: "Delete" })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await expect(result!).resolves.toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancels on Escape and exposes pending state for the global key guard", async () => {
    render(<ConfirmHost />);
    let result: Promise<boolean>;
    act(() => {
      result = confirmAction({ message: "Discard changes?" });
    });
    expect(hasPendingConfirm()).toBe(true);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: "Escape" });
    await expect(result!).resolves.toBe(false);
    expect(hasPendingConfirm()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dismissConfirm()).toBe(false);
  });
});

describe("Composer session caches and draft flush", () => {
  it("flushes a debounced draft on unmount and caches per-session fetches", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const rpc = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params: params ?? {} });
      if (method === "draft.get" || method === "draft.set") return { text: params?.text ?? "" };
      if (method === "session.input_history") return { events: [] };
      return {};
    });
    const runtime = makeRuntime({ state: initialAppState(), rpc: rpc as never });
    const s1 = session("s1");
    const s2 = session("s2");
    const { rerender, unmount } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={s1} />
      </RuntimeTestProvider>,
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "draft.get")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "session.input_history")).toHaveLength(1),
    );

    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={s2} />
      </RuntimeTestProvider>,
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "draft.get")).toHaveLength(2),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "session.input_history")).toHaveLength(2),
    );

    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={s1} />
      </RuntimeTestProvider>,
    );
    // Cached draft and history avoid repeat RPCs when switching back.
    expect(calls.filter((call) => call.method === "draft.get")).toHaveLength(2);
    expect(calls.filter((call) => call.method === "session.input_history")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("Message input"), { target: { value: "unsaved" } });
    unmount();
    const draftSets = calls.filter((call) => call.method === "draft.set");
    expect(draftSets.some((call) => call.params.session_id === "s1" && call.params.text === "unsaved")).toBe(true);
  });

  it("flushes local text typed before draft.get resolves, on unmount and pagehide", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const rpc = vi.fn((method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params: params ?? {} });
      if (method === "draft.get") return new Promise(() => undefined);
      if (method === "draft.set") return Promise.resolve({ text: params?.text ?? "" });
      if (method === "session.input_history") return Promise.resolve({ events: [] });
      return Promise.resolve({});
    });
    const runtime = makeRuntime({ state: initialAppState(), rpc: rpc as never });
    const { unmount } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session("s1")} />
      </RuntimeTestProvider>,
    );
    fireEvent.change(screen.getByLabelText("Message input"), {
      target: { value: "typed before load" },
    });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    window.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toMatch(/\/rpc$/);
    expect(init.keepalive).toBe(true);
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as {
      method: string;
      params: { session_id: string; text: string };
    };
    expect(body.method).toBe("draft.set");
    expect(body.params).toEqual({ session_id: "s1", text: "typed before load" });

    unmount();
    expect(
      calls.some(
        (call) =>
          call.method === "draft.set" &&
          call.params.session_id === "s1" &&
          call.params.text === "typed before load",
      ),
    ).toBe(true);
  });
});
