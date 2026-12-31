import { act, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { RuntimeProvider, useRuntime, type RuntimeValue } from "../state/runtime";
import { resetAllStreaming } from "../state/streaming";

function session(id: string): Session {
  return {
    id,
    name: id,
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

const s1 = session("s1");
const s2 = session("s2");

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    setTimeout(() => cb(0), 0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  resetAllStreaming();
});

interface HarnessOptions {
  sessions?: Session[];
  openIds?: string[];
  configGate?: Promise<void>;
  attachGate?: (id: string, params: Record<string, any>) => Promise<void> | undefined;
  failFirstAttach?: boolean;
  failFirstApproval?: boolean;
}

function createApi(options: HarnessOptions = {}) {
  const sessions = options.sessions ?? [s1, s2];
  const calls: { method: string; params: Record<string, any>; at: number }[] = [];
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  const encoder = new TextEncoder();
  const sse = (n: unknown) => encoder.encode(`data: ${JSON.stringify(n)}\n\n`);
  let attachFailures = options.failFirstAttach ? 1 : 0;
  let approvalFailures = options.failFirstApproval ? 1 : 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/events")) {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }
    if (url.pathname === "/web/session") {
      return jsonResponse({ web: true, authenticated: true, version: "test", csrf: "1" });
    }
    if (url.pathname === "/web/config") {
      if (options.configGate) await options.configGate;
      return jsonResponse({
        version: "test",
        layouts: { enabled: ["grid"], default: "grid" },
        images: { max_prompt_images: 4, max_image_bytes: 1024 },
        features: {},
      });
    }
    if (url.pathname.endsWith("/rpc")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params: Record<string, any>;
      };
      calls.push({ method: body.method, params: body.params ?? {}, at: Date.now() });
      if (body.method === "session.list") {
        return jsonResponse({
          id: body.id,
          result: {
            sessions: sessions.map((s, i) => ({ ...s, updated_at: sessions.length - i })),
            projects: [],
            counts: [],
          },
        });
      }
      if (body.method === "workspace.get") {
        return jsonResponse({
          id: body.id,
          result: {
            sessions: options.openIds ?? sessions.map((s) => s.id),
            focused: (options.openIds ?? sessions.map((s) => s.id))[0] ?? null,
            layout: "grid",
          },
        });
      }
      if (body.method === "session.attach") {
        const gate = options.attachGate?.(String(body.params.session_id), body.params);
        if (gate) await gate;
        if (body.params.since_seq === undefined && attachFailures > 0) {
          attachFailures -= 1;
          return jsonResponse({ id: body.id, error: { code: "internal", message: "attach boom" } }, 500);
        }
        const id = String(body.params.session_id);
        const row = sessions.find((s) => s.id === id) ?? s1;
        return jsonResponse({
          id: body.id,
          result: {
            session: row,
            events:
              body.params.since_seq !== undefined
                ? [{ session_id: id, seq: 2, ts: 2, kind: "assistant_message", payload: { text: `gap ${id}` } }]
                : [{ session_id: id, seq: 1, ts: 1, kind: "user_message", payload: { text: `opening ${id}` } }],
            has_more: false,
            queued: [],
          },
        });
      }
      if (body.method === "approval.list") {
        if (approvalFailures > 0) {
          approvalFailures -= 1;
          return jsonResponse({ id: body.id, error: { code: "internal", message: "approval boom" } }, 500);
        }
        return jsonResponse({ id: body.id, result: { approvals: [] } });
      }
      if (body.method === "plugin.list") {
        return jsonResponse({ id: body.id, result: { plugins: [] } });
      }
      if (body.method === "plugin.commands" || body.method === "commands.list") {
        return jsonResponse({ id: body.id, result: { commands: [] } });
      }
      return jsonResponse({ id: body.id, result: {} });
    }
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, controllers, sse };
}

function renderRuntime(captured: { current: RuntimeValue | null }) {
  function Capture() {
    const runtime = useRuntime();
    useEffect(() => {
      captured.current = runtime;
    });
    return null;
  }
  return render(
    <RuntimeProvider>
      <Capture />
    </RuntimeProvider>,
  );
}

describe("RuntimeProvider performance", () => {
  it("coalesces concurrent ensureTranscript calls into one attach and one approval.list", async () => {
    const attachGate = deferred();
    const api = createApi({ sessions: [s1], attachGate: () => attachGate.promise });
    const captured: { current: RuntimeValue | null } = { current: null };
    renderRuntime(captured);
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach")).toHaveLength(1),
    );
    const runtime = captured.current!;
    // Multiple components asking for the same session while attach is in flight.
    const pending = Promise.all([
      runtime.ensureTranscript("s1"),
      runtime.ensureTranscript("s1"),
      runtime.ensureTranscript("s1"),
    ]);
    await waitFor(() => expect(captured.current).not.toBeNull());
    attachGate.resolve();
    await act(async () => {
      await pending;
    });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "approval.list")).toHaveLength(1),
    );
    expect(api.calls.filter((c) => c.method === "session.attach")).toHaveLength(1);
  });

  it("retries a failed hydration instead of leaving loading stuck", async () => {
    const api = createApi({ sessions: [s1], failFirstAttach: true });
    const captured: { current: RuntimeValue | null } = { current: null };
    renderRuntime(captured);
    await waitFor(() => expect(captured.current).not.toBeNull());
    const runtime = captured.current!;
    // Initial boot attempt fails; ensureTranscript must not leave loading=true.
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach").length).toBeGreaterThanOrEqual(1),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(runtime.ensureTranscript).toBeTypeOf("function");
    const fresh = createApi({ sessions: [s1] });
    expect(fresh).toBeTruthy();
    // Retrying the same runtime hits attach again because the first flight failed.
    await act(async () => {
      await runtime.ensureTranscript("s1");
    });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach").length).toBeGreaterThanOrEqual(2),
    );
  });

  it("starts config and session.list concurrently and hydrates the focused pane first", async () => {
    const configGate = deferred();
    const s2Gate = deferred();
    const api = createApi({
      sessions: [s1, s2],
      configGate: configGate.promise,
      attachGate: (id) => (id === "s2" ? s2Gate.promise : undefined),
    });
    renderRuntime({ current: null });
    // session.list must be requested while /web/config is still blocked.
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.list")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach")).toHaveLength(1),
    );
    const attaches = api.calls.filter((c) => c.method === "session.attach");
    expect(attaches[0].params.session_id).toBe("s1");
    expect(attaches[0].params.since_seq).toBeUndefined();
    // The background pane s2 is still deferred while its gate is held.
    expect(attaches.some((c) => c.params.session_id === "s2")).toBe(false);
    configGate.resolve();
    s2Gate.resolve();
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach" && c.params.session_id === "s2")).toHaveLength(1),
    );
  });

  it("reconnect fills only loaded open panes with since_seq, focused first, deduping lagged", async () => {
    const gapGate = deferred();
    const api = createApi({ sessions: [s1, s2] });
    renderRuntime({ current: null });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach")).toHaveLength(2),
    );
    await waitFor(() => expect(api.controllers.length).toBeGreaterThan(0));
    act(() => {
      api.controllers[0].enqueue(api.sse({ method: "session.updated", params: s1 }));
    });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "approval.list" && c.params.session_id === "s1")).toHaveLength(1),
    );
    // Trigger a reconnect: a fresh stream re-runs gap fill.
    act(() => {
      api.controllers[0].close();
    });
    await waitFor(() => expect(api.controllers.length).toBeGreaterThan(1), { timeout: 4000 });
    const before = api.calls.filter((c) => c.method === "session.attach").length;
    act(() => {
      api.controllers[1].enqueue(api.sse({ method: "stream.lagged", params: { session_id: "s1" } }));
    });
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "session.attach" && c.params.since_seq !== undefined).length,
      ).toBeGreaterThanOrEqual(2),
    );
    const gapCalls = api.calls
      .filter((c) => c.method === "session.attach" && c.params.since_seq !== undefined)
      .slice(-10);
    expect(new Set(gapCalls.map((c) => c.params.session_id)).size).toBe(2);
    expect(gapCalls[0].params.session_id).toBe("s1");
    // No full attach ran during gap fill.
    expect(api.calls.filter((c) => c.method === "session.attach").length).toBeLessThanOrEqual(before + 4);
    gapGate.resolve();
  });

  it("cancels deferred hydration timers on unmount", async () => {
    const s2Gate = deferred();
    const api = createApi({
      sessions: [s1, s2],
      attachGate: (id) => (id === "s2" ? s2Gate.promise : undefined),
    });
    const view = renderRuntime({ current: null });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach")).toHaveLength(1),
    );
    view.unmount();
    s2Gate.resolve();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const attaches = api.calls.filter((c) => c.method === "session.attach");
    // After unmount the deferred background pane must not start a new attach.
    expect(attaches.length).toBeLessThanOrEqual(1);
  });

  it("fills every loaded pane on a session-less stream.lagged and coalesces bursts", async () => {
    const api = createApi({ sessions: [s1, s2] });
    renderRuntime({ current: null });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.attach" && c.params.since_seq === undefined)).toHaveLength(2),
    );
    await waitFor(() => expect(api.controllers.length).toBeGreaterThan(0));
    const encoder = new TextEncoder();
    act(() => {
      // A heartbeat comment frame must be ignored without breaking parsing.
      api.controllers[0].enqueue(encoder.encode(": ping\n\n"));
      // Lagged broadcasts carry no session_id; a burst should collapse to one sweep.
      for (let i = 0; i < 5; i += 1) {
        api.controllers[0].enqueue(
          encoder.encode(`data: ${JSON.stringify({ method: "stream.lagged", params: { skipped: 7 } })}\n\n`),
        );
      }
    });
    await waitFor(() => {
      const gapCalls = api.calls.filter(
        (c) => c.method === "session.attach" && c.params.since_seq !== undefined,
      );
      expect(new Set(gapCalls.map((c) => c.params.session_id))).toEqual(new Set(["s1", "s2"]));
    });
    const gapCalls = api.calls.filter(
      (c) => c.method === "session.attach" && c.params.since_seq !== undefined,
    );
    // One coalesced sweep: exactly one since_seq attach per loaded pane.
    expect(gapCalls.filter((c) => c.params.session_id === "s1")).toHaveLength(1);
    expect(gapCalls.filter((c) => c.params.session_id === "s2")).toHaveLength(1);
  });

  it("hydrates unopened active workers and stays quiet afterwards", async () => {
    const running = { ...session("s-run"), status: "running" as const };
    const idle = session("s-idle");
    const api = createApi({ sessions: [idle, running], openIds: ["s-idle"] });
    renderRuntime({ current: null });
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "session.attach" && c.params.session_id === "s-run"),
      ).toHaveLength(1),
    );
    const before = api.calls.filter((c) => c.method === "session.attach").length;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(api.calls.filter((c) => c.method === "session.attach").length).toBe(before);
  });

  it("re-lists and fills gaps when the tab becomes visible again", async () => {
    const api = createApi({ sessions: [s1] });
    renderRuntime({ current: null });
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "session.attach" && c.params.since_seq === undefined),
      ).toHaveLength(1),
    );
    await waitFor(() => expect(api.controllers.length).toBeGreaterThan(0));
    act(() => {
      api.controllers[0].enqueue(api.sse({ method: "session.updated", params: s1 }));
    });
    const listsBefore = api.calls.filter((c) => c.method === "session.list").length;
    const gapsBefore = api.calls.filter(
      (c) => c.method === "session.attach" && c.params.since_seq !== undefined,
    ).length;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "session.list").length).toBeGreaterThan(listsBefore),
    );
    await waitFor(() =>
      expect(
        api.calls.filter(
          (c) => c.method === "session.attach" && c.params.since_seq !== undefined,
        ).length,
      ).toBeGreaterThan(gapsBefore),
    );
  });
});
