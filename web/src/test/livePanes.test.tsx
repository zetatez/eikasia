import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { RuntimeProvider, useRuntime } from "../state/runtime";
import { emptyTranscript, initialAppState } from "../state/store";
import { appendStreaming, resetAllStreaming } from "../state/streaming";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id: string, name: string): Session {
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
const s2 = session("s2", "Second thread");

let viewportHeight = 300;
let scrollHeightValue = 1200;
const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");

function installGeometry() {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("transcript") ? viewportHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("transcript") ? scrollHeightValue : 0;
    },
  });
}

function restoreGeometry() {
  if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
  if (scrollHeightDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDescriptor);
}

beforeEach(() => {
  viewportHeight = 300;
  scrollHeightValue = 1200;
  installGeometry();
});

afterEach(() => {
  restoreGeometry();
  resetAllStreaming();
});

function paneTranscript(id: string, message: string) {
  const row = id === "s1" ? s1 : s2;
  return {
    ...emptyTranscript(row),
    loaded: true,
    events: [
      { seq: 1, ts: 1, kind: "user_message", payload: { text: message } },
    ],
  };
}

describe("every pane follows its own transcript", () => {
  it("pins a focused and an unfocused pane to the tail independently", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s1, s2],
        transcripts: {
          s1: paneTranscript("s1", "first message"),
          s2: paneTranscript("s2", "second message"),
        },
        workspaces: {
          "/repo": { sessions: ["s1", "s2"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <div data-testid="focused"><Transcript sessionId="s1" focused /></div>
        <div data-testid="unfocused"><Transcript sessionId="s2" /></div>
      </RuntimeTestProvider>,
    );
    const focusedEl = container.querySelector('[data-testid="focused"] .transcript') as HTMLElement;
    const unfocusedEl = container.querySelector('[data-testid="unfocused"] .transcript') as HTMLElement;
    expect(focusedEl.scrollTop).toBe(1200);
    expect(unfocusedEl.scrollTop).toBe(1200);
    expect(container.querySelectorAll(".jump-latest")).toHaveLength(0);

    // Streaming growth in the unfocused session re-pins only that pane.
    scrollHeightValue = 1500;
    act(() => {
      appendStreaming("s2", "streamed token", undefined);
    });
    expect(unfocusedEl.scrollTop).toBe(1500);
    expect(screen.getByText("streamed token")).toBeInTheDocument();
    expect(container.querySelectorAll(".jump-latest")).toHaveLength(0);
  });

  it("shows ↓ Latest only after the user scrolls up, and clicking it re-pins", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s1],
        transcripts: { s1: paneTranscript("s1", "first message") },
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" focused />
      </RuntimeTestProvider>,
    );
    const el = container.querySelector(".transcript") as HTMLElement;
    expect(el.scrollTop).toBe(1200);
    expect(container.querySelector(".jump-latest")).toBeNull();

    // A user scroll away from the tail raises the button.
    el.scrollTop = 200;
    fireEvent.scroll(el);
    expect(container.querySelector(".jump-latest")).not.toBeNull();

    // New content arriving while the user reads does not yank them back.
    scrollHeightValue = 1600;
    act(() => {
      appendStreaming("s1", "more", undefined);
    });
    expect(el.scrollTop).toBe(200);
    expect(container.querySelector(".jump-latest")).not.toBeNull();

    fireEvent.click(container.querySelector(".jump-latest")!);
    expect(el.scrollTop).toBe(1600);
    expect(container.querySelector(".jump-latest")).toBeNull();
  });

  it("does not raise ↓ Latest when the rendered list shrinks and clamps scrollTop", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s1],
        transcripts: { s1: paneTranscript("s1", "first message") },
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" focused />
      </RuntimeTestProvider>,
    );
    const el = container.querySelector(".transcript") as HTMLElement;
    expect(el.scrollTop).toBe(1200);

    // Windowed slice / compacted card shrinks the content; the browser clamps
    // scrollTop to the new maximum without any user scroll.
    scrollHeightValue = 400;
    el.scrollTop = 100;
    fireEvent.scroll(el);
    expect(container.querySelector(".jump-latest")).toBeNull();
  });

  it("re-pins when focus returns to a pane the user scrolled away from", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s1, s2],
        transcripts: {
          s1: paneTranscript("s1", "first message"),
          s2: paneTranscript("s2", "second message"),
        },
        workspaces: {
          "/repo": { sessions: ["s1", "s2"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
    });
    const { rerender } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s2" focused={false} />
      </RuntimeTestProvider>,
    );
    const el = document.querySelector(".transcript") as HTMLElement;
    el.scrollTop = 200;
    fireEvent.scroll(el);
    expect(document.querySelector(".jump-latest")).not.toBeNull();

    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s2" focused />
      </RuntimeTestProvider>,
    );
    expect(el.scrollTop).toBe(1200);
    expect(document.querySelector(".jump-latest")).toBeNull();
  });

  it("keeps SSE deltas flowing into a background pane and re-pins it", async () => {
    resetAllStreaming();
    const base = initialAppState();
    const state = {
      ...base,
      auth: "authenticated" as const,
      sessions: [s1, s2],
      workspaces: {
        "/repo": { sessions: ["s1", "s2"], focused: "s1", layout: "grid", loaded: true, dirty: false },
      },
      activeCwd: "/repo",
      transcripts: {
        s1: paneTranscript("s1", "first message"),
        s2: paneTranscript("s2", "second message"),
      },
    };
    const runtime = makeRuntime({
      state: state as never,
      rpc: vi.fn(async (method: string) => {
        if (method === "workspace.get") return { sessions: ["s1", "s2"], focused: "s1", layout: "grid" };
        if (method === "session.attach") return { session: s2, events: [], has_more: false, queued: [] };
        return {};
      }) as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s2" />
      </RuntimeTestProvider>,
    );
    const el = container.querySelector(".transcript") as HTMLElement;
    expect(el.scrollTop).toBe(1200);
    scrollHeightValue = 1800;
    act(() => {
      appendStreaming("s2", "background token", undefined);
    });
    expect(screen.getByText("background token")).toBeInTheDocument();
    expect(el.scrollTop).toBe(1800);
  });
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("RuntimeProvider keeps every open pane live over SSE and gap fill", () => {
  it("delivers background deltas and reconnect gaps to all open panes, each pinned", async () => {
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const encoder = new TextEncoder();
    const sse = (notification: unknown) =>
      encoder.encode(`data: ${JSON.stringify(notification)}\n\n`);
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/events")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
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
        calls.push(body.method);
        let result: unknown = {};
        if (body.method === "session.list") {
          result = {
            sessions: [{ ...s1, updated_at: 2 }, { ...s2, updated_at: 1 }],
            projects: [],
            counts: [],
          };
        } else if (body.method === "workspace.get") {
          result = { sessions: ["s1", "s2"], focused: "s1", layout: "grid" };
        } else if (body.method === "session.attach") {
          const id = String(body.params.session_id);
          const row = id === "s1" ? s1 : s2;
          if (body.params.since_seq !== undefined) {
            result = {
              session: row,
              events:
                id === "s2"
                  ? [{ session_id: "s2", seq: 2, ts: 2, kind: "assistant_message", payload: { text: "gap filled" } }]
                  : [],
              has_more: false,
              queued: [],
            };
          } else {
            result = {
              session: row,
              events: [
                { session_id: id, seq: 1, ts: 1, kind: "user_message", payload: { text: `opening ${id}` } },
              ],
              has_more: false,
              queued: [],
            };
          }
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
      const workspace = state.workspaces[state.activeCwd];
      return (
        <div>
          {(workspace?.sessions ?? []).map((id) => (
            <div key={id} data-testid={`pane-${id}`}>
              <Transcript sessionId={id} focused={workspace?.focused === id} />
            </div>
          ))}
        </div>
      );
    }

    render(
      <RuntimeProvider>
        <Harness />
      </RuntimeProvider>,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-testid="pane-s2"] .transcript')).not.toBeNull();
      expect(screen.getByText("opening s2")).toBeInTheDocument();
    });
    await waitFor(() => expect(controllers.length).toBeGreaterThan(0));

    const paneS2 = () =>
      document.querySelector('[data-testid="pane-s2"] .transcript') as HTMLElement;
    await waitFor(() => expect(paneS2().scrollTop).toBe(1200));

    // Open the stream with a notification so syncGaps marks the connection open.
    act(() => {
      controllers[0].enqueue(sse({ method: "session.updated", params: s1 }));
    });
    await waitFor(() => expect(paneS2().scrollTop).toBe(1200));

    // A background session's delta lands in its own pane and re-pins it.
    scrollHeightValue = 1500;
    act(() => {
      controllers[0].enqueue(
        sse({
          method: "message.delta",
          params: { session_id: "s2", turn_id: "t2", delta: "background delta" },
        }),
      );
    });
    await waitFor(() => {
      expect(document.querySelector('[data-testid="pane-s2"]')).toHaveTextContent("background delta");
      expect(paneS2().scrollTop).toBe(1500);
    });

    // Reconnect: a fresh stream re-runs syncGaps, fills the gap on every open
    // pane (including the unfocused one), and each pane stays pinned.
    scrollHeightValue = 1800;
    act(() => {
      controllers[0].close();
    });
    await waitFor(() => expect(controllers.length).toBeGreaterThan(1), { timeout: 4000 });
    act(() => {
      controllers[1].enqueue(sse({ method: "session.updated", params: s1 }));
    });
    await waitFor(
      () => {
        expect(document.querySelector('[data-testid="pane-s2"]')).toHaveTextContent("gap filled");
        expect(paneS2().scrollTop).toBe(1800);
      },
      { timeout: 4000 },
    );
    expect(calls.filter((method) => method === "session.attach").length).toBeGreaterThanOrEqual(2);
  });
});
