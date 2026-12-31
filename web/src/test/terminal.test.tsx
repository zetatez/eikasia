import { render, screen, fireEvent, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { TerminalPanel, terminalSocketUrl } from "../features/TerminalPanel";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

type DataCallback = (data: string) => void;
type ResizeCallback = (size: { cols: number; rows: number }) => void;

interface FakeTerminal {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  write: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  loadAddon: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
  dataCallback: DataCallback | null;
  resizeCallback: ResizeCallback | null;
}

const harness = vi.hoisted(() => ({ terminals: [] as FakeTerminal[] }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    write = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();
    loadAddon = vi.fn();
    open = vi.fn();
    dataCallback: DataCallback | null = null;
    resizeCallback: ResizeCallback | null = null;
    constructor() {
      harness.terminals.push(this as unknown as FakeTerminal);
    }
    onData(callback: DataCallback) {
      this.dataCallback = callback;
      return { dispose: vi.fn() };
    }
    onResize(callback: ResizeCallback) {
      this.resizeCallback = callback;
      return { dispose: vi.fn() };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  url: string;
  readyState = FakeSocket.CONNECTING;
  binaryType = "";
  sent: unknown[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  send = vi.fn((data: string) => {
    this.sent.push(JSON.parse(data));
  });
  close = vi.fn((code?: number, reason?: string) => {
    this.readyState = FakeSocket.CLOSED;
    this.lastClose = { code, reason };
  });
  lastClose: { code?: number; reason?: string } | undefined;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  emitMessage(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }

  fail() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }
}

function session(id = "s1"): Session {
  return {
    id,
    name: "Terminal thread",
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

function stateWithSession() {
  const base = initialAppState();
  const row = session();
  return {
    ...base,
    activeCwd: "/repo",
    sessions: [row],
    workspaces: {
      "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
    },
  } as never;
}

beforeEach(() => {
  harness.terminals.length = 0;
  FakeSocket.instances.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
});

describe("interactive web terminal", () => {
  it("builds a same-origin websocket URL with session id and geometry", () => {
    const url = new URL(terminalSocketUrl("s1", 100.4, 31.6));
    expect(url.protocol).toBe("ws:");
    expect(url.pathname).toBe("/web/terminal");
    expect(url.searchParams.get("session_id")).toBe("s1");
    expect(url.searchParams.get("cols")).toBe("100");
    expect(url.searchParams.get("rows")).toBe("32");
  });

  it("bridges xterm input, resize, output and exit status over the socket", () => {
    const runtime = makeRuntime({ state: stateWithSession() });
    const { unmount } = render(
      <RuntimeTestProvider runtime={runtime}>
        <TerminalPanel context={{ sessionId: "s1" }} />
      </RuntimeTestProvider>,
    );
    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.instances[0];
    const term = harness.terminals[0];
    const url = new URL(socket.url);
    expect(url.pathname).toBe("/web/terminal");
    expect(url.searchParams.get("session_id")).toBe("s1");
    expect(screen.getByRole("status").textContent).toContain("Connecting");

    act(() => {
      socket.open();
    });
    expect(screen.getByRole("status").textContent).toContain("Connected");
    expect(socket.sent[0]).toEqual({ type: "resize", cols: 80, rows: 24 });

    act(() => {
      term.dataCallback?.("ls\r");
      term.resizeCallback?.({ cols: 100, rows: 30 });
    });
    expect(socket.sent).toContainEqual({ type: "input", data: "ls\r" });
    expect(socket.sent).toContainEqual({ type: "resize", cols: 100, rows: 30 });

    act(() => {
      socket.emitMessage(JSON.stringify({ type: "ready", shell: "/bin/zsh" }));
      socket.emitMessage(new Uint8Array([104, 105]).buffer);
    });
    expect(screen.getByRole("status").textContent).toContain("/bin/zsh");
    expect(term.write).toHaveBeenCalledWith(new Uint8Array([104, 105]));

    act(() => {
      socket.emitMessage(JSON.stringify({ type: "exit", code: 0 }));
    });
    expect(screen.getByRole("status").textContent).toContain("Shell exited (code 0)");

    unmount();
    expect(socket.close).toHaveBeenCalledWith(1000, "panel closed");
    expect(term.dispose).toHaveBeenCalled();
  });

  it("reports server and socket errors and can restart on a fresh shell", () => {
    const runtime = makeRuntime({ state: stateWithSession() });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <TerminalPanel context={{ sessionId: "s1" }} />
      </RuntimeTestProvider>,
    );
    const first = FakeSocket.instances[0];
    act(() => {
      first.open();
      first.emitMessage(JSON.stringify({ type: "error", message: "spawn failed" }));
      first.fail();
    });
    expect(screen.getByRole("alert").textContent).toContain("spawn failed");
    expect(screen.getByRole("status").textContent).toContain("Connection failed");

    fireEvent.click(screen.getByRole("button", { name: "Start new shell" }));
    expect(FakeSocket.instances).toHaveLength(2);
    expect(harness.terminals[0].dispose).toHaveBeenCalled();
  });
});
