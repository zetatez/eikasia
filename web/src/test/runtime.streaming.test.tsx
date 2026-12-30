import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { RuntimeProvider, useRuntime } from "../state/runtime";
import { getStreaming, resetAllStreaming } from "../state/streaming";

function session(id: string, name = id): Session {
  return {
    id,
    name,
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

const s1 = session("s1", "First thread");

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let frames: FrameRequestCallback[] = [];

function runFrames() {
  const pending = frames;
  frames = [];
  act(() => {
    for (const callback of pending) callback(0);
  });
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  resetAllStreaming();
  runFrames();
});

async function boot(deferAttach = false) {
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  const encoder = new TextEncoder();
  const sse = (notification: unknown) =>
    encoder.encode(`data: ${JSON.stringify(notification)}\n\n`);
  const calls: { method: string; params: Record<string, any> }[] = [];
  let release: () => void = () => {};
  const gate = deferAttach
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : Promise.resolve();
  let seenAttach = false;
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
      return jsonResponse({
        version: "test",
        layouts: { enabled: ["grid", "fibonacci", "tabby"], default: "grid" },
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
      calls.push({ method: body.method, params: body.params ?? {} });
      let result: unknown = {};
      if (body.method === "session.list") {
        result = { sessions: [{ ...s1, updated_at: 2 }], projects: [], counts: [] };
      } else if (body.method === "workspace.get") {
        result = { sessions: ["s1"], focused: "s1", layout: "grid" };
      } else if (body.method === "session.attach") {
        if (!seenAttach) {
          seenAttach = true;
          await gate;
        }
        result = {
          session: s1,
          events: [
            {
              session_id: "s1",
              seq: 1,
              ts: 1,
              kind: "user_message",
              payload: { text: "opening s1" },
            },
          ],
          has_more: false,
          queued: [],
        };
      } else if (body.method === "approval.list") {
        result = { approvals: [] };
      } else if (body.method === "plugin.list") {
        result = { plugins: [] };
      } else if (body.method === "plugin.commands" || body.method === "commands.list") {
        result = { commands: [] };
      }
      return jsonResponse({ id: body.id, result });
    }
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);

  function Harness() {
    const { state } = useRuntime();
    const loaded = state.transcripts.s1?.loaded ? "loaded" : "pending";
    return <div data-testid="status">{loaded}</div>;
  }

  render(
    <RuntimeProvider>
      <Harness />
    </RuntimeProvider>,
  );
  await waitFor(() => expect(controllers.length).toBeGreaterThan(0));
  return { controllers, sse, calls, release };
}

describe("RuntimeProvider streaming", () => {
  it("coalesces message and reasoning deltas into one animation frame", async () => {
    const runtime = await boot();
    act(() => {
      runtime.controllers[0].enqueue(runtime.sse({ method: "session.updated", params: s1 }));
    });
    await waitFor(() =>
      expect(
        runtime.calls.filter((call) => call.method === "session.attach").length,
      ).toBeGreaterThan(0),
    );
    const before = frames.length;
    act(() => {
      runtime.controllers[0].enqueue(
        runtime.sse({
          method: "message.delta",
          params: { session_id: "s1", turn_id: "t1", delta: "Hel" },
        }),
      );
      runtime.controllers[0].enqueue(
        runtime.sse({
          method: "reasoning.delta",
          params: { session_id: "s1", turn_id: "t1", delta: "think " },
        }),
      );
      runtime.controllers[0].enqueue(
        runtime.sse({
          method: "message.delta",
          params: { session_id: "s1", turn_id: "t1", delta: "lo" },
        }),
      );
    });
    await waitFor(() => expect(frames.length).toBe(before + 1));
    expect(getStreaming("s1")).toEqual({ text: "", reasoning: "" });
    runFrames();
    await waitFor(() =>
      expect(getStreaming("s1")).toEqual({ text: "Hello", reasoning: "think " }),
    );
  });

  it("flushes buffered deltas before a non-delta notification lands", async () => {
    const runtime = await boot();
    act(() => {
      runtime.controllers[0].enqueue(runtime.sse({ method: "session.updated", params: s1 }));
    });
    await waitFor(() =>
      expect(
        runtime.calls.filter((call) => call.method === "session.attach").length,
      ).toBeGreaterThan(0),
    );
    act(() => {
      runtime.controllers[0].enqueue(
        runtime.sse({
          method: "message.delta",
          params: { session_id: "s1", turn_id: "t1", delta: "buffered" },
        }),
      );
    });
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    expect(getStreaming("s1").text).toBe("");
    act(() => {
      runtime.controllers[0].enqueue(
        runtime.sse({ method: "session.updated", params: { ...s1, name: "Renamed" } }),
      );
    });
    await waitFor(() => expect(getStreaming("s1").text).toBe("buffered"));
  });

  it("dedupes concurrent ensureTranscript calls for one session", async () => {
    const runtime = await boot(true);
    await waitFor(() =>
      expect(
        runtime.calls.filter((call) => call.method === "session.attach").length,
      ).toBe(1),
    );
    // Several triggers (bootstrap, open-pane effect, SSE) race the same attach.
    act(() => {
      runtime.controllers[0].enqueue(runtime.sse({ method: "session.updated", params: s1 }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      runtime.calls.filter((call) => call.method === "session.attach").length,
    ).toBe(1);
    await act(async () => {
      runtime.release();
    });
    await waitFor(() => expect(document.querySelector('[data-testid="status"]')?.textContent).toBe("loaded"));
  });
});
