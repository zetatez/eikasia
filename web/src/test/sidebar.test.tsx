import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { SessionRail } from "../panes/SessionRail";
import { Workbench } from "../Workbench";
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  clampRailWidth,
  loadPrefs,
  railMaxWidth,
} from "../state/prefs";
import { initialAppState, reducer } from "../state/store";
import {
  RuntimeActionsContext,
  RuntimeContext,
  RuntimeStoreContext,
  createRuntimeStore,
} from "../state/runtime";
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

function readStyle(name: string): string {
  for (const base of [process.cwd(), resolve(process.cwd(), "web")]) {
    try {
      return readFileSync(resolve(base, "src/styles", name), "utf8");
    } catch {
      // try the next candidate root
    }
  }
  throw new Error(`style not found: ${name}`);
}

function baseState(overrides: Record<string, unknown> = {}) {
  const base = initialAppState();
  return {
    ...base,
    auth: "authenticated" as const,
    sessions: [s1],
    workspaces: {
      "/repo": {
        sessions: ["s1"],
        focused: "s1",
        layout: "grid",
        loaded: true,
        dirty: false,
      },
    },
    activeCwd: "/repo",
    ...overrides,
  };
}

function stubRpc() {
  return vi.fn(async (method: string) => {
    if (method === "draft.get") return { text: "" };
    if (method === "draft.set") return { text: "" };
    if (method === "session.input_history") return { events: [] };
    if (method === "workspace.get") return { sessions: ["s1"], focused: "s1", layout: "grid" };
    if (method === "session.attach") {
      return { session: s1, events: [], has_more: false, queued: [] };
    }
    return {};
  }) as never;
}

let pointerCaptureTarget: Element | null = null;
let capturedPointer: number | null = null;
const origSetPointerCapture = (HTMLElement.prototype as any).setPointerCapture;
const origReleasePointerCapture = (HTMLElement.prototype as any).releasePointerCapture;
const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
const origPointerEvent = (globalThis as any).PointerEvent;

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  // jsdom has no PointerEvent; a MouseEvent subclass carries pointerId/clientX.
  (globalThis as any).PointerEvent = class PointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
    }
  };
  pointerCaptureTarget = null;
  capturedPointer = null;
  (HTMLElement.prototype as any).setPointerCapture = function (pointerId: number) {
    pointerCaptureTarget = this;
    capturedPointer = pointerId;
  };
  (HTMLElement.prototype as any).releasePointerCapture = function () {
    capturedPointer = null;
  };
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList?.contains("session-rail")) {
      const width = Number((this.style as CSSStyleDeclaration).getPropertyValue("--rail-width").replace("px", "")) || RAIL_DEFAULT_WIDTH;
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: width,
        bottom: 800,
        width,
        height: 800,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return origGetBoundingClientRect.call(this);
  };
});

afterEach(() => {
  if (origSetPointerCapture) (HTMLElement.prototype as any).setPointerCapture = origSetPointerCapture;
  else delete (HTMLElement.prototype as any).setPointerCapture;
  if (origReleasePointerCapture) (HTMLElement.prototype as any).releasePointerCapture = origReleasePointerCapture;
  else delete (HTMLElement.prototype as any).releasePointerCapture;
  if (origPointerEvent) (globalThis as any).PointerEvent = origPointerEvent;
  else delete (globalThis as any).PointerEvent;
  HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
  document.body.classList.remove("rail-resizing");
  localStorage.clear();
});

describe("sidebar defaults", () => {
  it("starts closed on a first visit and opens/closes from the topbar toggle", () => {
    const setRailOpen = vi.fn();
    const runtime = makeRuntime({
      state: baseState() as never,
      rpc: stubRpc(),
      setRailOpen,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    expect(initialAppState().ui.railOpen).toBe(false);
    expect(loadPrefs().railOpen).toBe(false);
    expect(container.querySelector(".app-shell")).toHaveClass("rail-closed");
    const show = screen.getByRole("button", { name: "Show sidebar" });
    expect(show).toHaveAttribute("title", "Toggle sidebar");
    expect(screen.queryByRole("button", { name: "Hide sidebar" })).toBeNull();

    fireEvent.click(show);
    expect(runtime.dispatch).toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { railOpen: true },
    });
    expect(setRailOpen).toHaveBeenCalledWith(true);
  });

  it("hides the sidebar and remembers a manual open/close through prefs", () => {
    const setRailOpen = vi.fn();
    const runtime = makeRuntime({
      state: baseState({
        ui: { ...initialAppState().ui, railOpen: true },
      }) as never,
      rpc: stubRpc(),
      setRailOpen,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(runtime.dispatch).toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { railOpen: false },
    });
    expect(setRailOpen).toHaveBeenCalledWith(false);
  });

  it("narrows the default rail width from 260px and keeps it responsive", () => {
    expect(RAIL_DEFAULT_WIDTH).toBeLessThan(260);
    expect(RAIL_DEFAULT_WIDTH).toBeGreaterThanOrEqual(200);
    expect(RAIL_MIN_WIDTH).toBe(180);
    expect(RAIL_MAX_WIDTH).toBe(480);
    const css = readStyle("tokens.css");
    expect(css).toMatch(/--rail-width:\s*220px/);
    // Wrapper width in the 960px drawer never exceeds the viewport.
    const layout = readStyle("layout.css");
    expect(layout).toMatch(/width:\s*min\(var\(--rail-width\),\s*86vw\)/);
  });
});

describe("rail width resize handle", () => {
  function renderOpenRail(overrides: Parameters<typeof makeRuntime>[0] = {}) {
    const setRailWidth = vi.fn();
    const runtime = makeRuntime({
      state: baseState({
        ui: { ...initialAppState().ui, railOpen: true },
      }) as never,
      rpc: stubRpc(),
      setRailWidth,
      ...overrides,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <div className="app-shell rail-open">
          <SessionRail />
        </div>
      </RuntimeTestProvider>,
    );
    const shell = container.querySelector(".app-shell") as HTMLElement;
    const resizer = screen.getByRole("separator", { name: "Resize sidebar" });
    return { shell, resizer, setRailWidth, runtime };
  }

  it("renders an accessible vertical separator only when the sidebar is open", () => {
    const { resizer } = renderOpenRail();
    expect(resizer).toHaveAttribute("aria-orientation", "vertical");
    expect(resizer).toHaveAttribute("tabindex", "0");
    expect(resizer).toHaveAttribute("aria-valuemin", String(RAIL_MIN_WIDTH));
    expect(resizer).toHaveAttribute("aria-valuemax", String(railMaxWidth(1280)));
    expect(resizer).toHaveAttribute("aria-valuenow", String(RAIL_DEFAULT_WIDTH));
  });

  it("drags with pointer events, clamps, and persists once on pointerup", () => {
    const { shell, resizer, setRailWidth } = renderOpenRail();
    resizer.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: RAIL_DEFAULT_WIDTH, bottom: 800, width: RAIL_DEFAULT_WIDTH, height: 800 }) as DOMRect;
    fireEvent.pointerDown(resizer, { pointerId: 7, pointerType: "mouse", button: 0, clientX: RAIL_DEFAULT_WIDTH });
    expect(pointerCaptureTarget).toBe(resizer);
    expect(capturedPointer).toBe(7);
    expect(document.body.classList.contains("rail-resizing")).toBe(true);

    fireEvent.pointerMove(resizer, { pointerId: 7, clientX: RAIL_DEFAULT_WIDTH + 60 });
    expect(shell.style.getPropertyValue("--rail-width")).toBe("280px");
    expect(setRailWidth).not.toHaveBeenCalled();

    fireEvent.pointerMove(resizer, { pointerId: 7, clientX: 9999 });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${railMaxWidth(1280)}px`);

    fireEvent.pointerMove(resizer, { pointerId: 7, clientX: -500 });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${RAIL_MIN_WIDTH}px`);

    fireEvent.pointerUp(resizer, { pointerId: 7, clientX: -500 });
    expect(setRailWidth).toHaveBeenCalledTimes(1);
    expect(setRailWidth).toHaveBeenCalledWith(RAIL_MIN_WIDTH);
    expect(document.body.classList.contains("rail-resizing")).toBe(false);
    expect(capturedPointer).toBeNull();
  });

  it("adjusts with arrow keys, Home/End, and resets on double-click", () => {
    const { shell, resizer, setRailWidth } = renderOpenRail();
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${RAIL_DEFAULT_WIDTH + 12}px`);
    expect(setRailWidth).toHaveBeenLastCalledWith(RAIL_DEFAULT_WIDTH + 12);

    fireEvent.keyDown(resizer, { key: "ArrowLeft", shiftKey: true });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${RAIL_DEFAULT_WIDTH - 32}px`);

    fireEvent.keyDown(resizer, { key: "Home" });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${RAIL_MIN_WIDTH}px`);
    expect(setRailWidth).toHaveBeenLastCalledWith(RAIL_MIN_WIDTH);

    fireEvent.keyDown(resizer, { key: "End" });
    expect(shell.style.getPropertyValue("--rail-width")).toBe(`${railMaxWidth(1280)}px`);
    expect(setRailWidth).toHaveBeenLastCalledWith(railMaxWidth(1280));

    fireEvent.doubleClick(resizer);
    expect(shell.style.getPropertyValue("--rail-width")).toBe("");
    expect(setRailWidth).toHaveBeenLastCalledWith(null);
  });

  it("ignores pointer drags on mobile drawer widths and hides the handle in CSS", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
    const { resizer, setRailWidth } = renderOpenRail();
    fireEvent.pointerDown(resizer, { pointerId: 3, pointerType: "mouse", button: 0, clientX: 200 });
    fireEvent.pointerMove(resizer, { pointerId: 3, clientX: 300 });
    fireEvent.pointerUp(resizer, { pointerId: 3, clientX: 300 });
    expect(setRailWidth).not.toHaveBeenCalled();
    const layout = readStyle("layout.css");
    expect(layout).toMatch(/@media \(max-width: 959px\)[\s\S]*?\.rail-resizer\s*\{[^}]*display:\s*none/);
  });

  it("clamps requested widths per viewport", () => {
    expect(clampRailWidth(100, 1280)).toBe(RAIL_MIN_WIDTH);
    expect(clampRailWidth(1000, 1280)).toBe(RAIL_MAX_WIDTH);
    expect(clampRailWidth(400, 96)).toBe(RAIL_MIN_WIDTH);
    expect(clampRailWidth(300, 800)).toBe(300);
    expect(clampRailWidth(500, 800)).toBe(360);
  });
});

describe("sidebar session row focus", () => {
  const s2 = session("s2", "Second thread");
  const s3 = session("s3", "Third thread");
  function railFocusState(ids: string[], focused = ids[0] ?? null, layout = "grid") {
    const base = initialAppState();
    return {
      ...base,
      auth: "authenticated" as const,
      ui: { ...base.ui, railOpen: true },
      sessions: [s1, s2, s3],
      workspaces: {
        "/repo": {
          sessions: ids,
          focused,
          layout,
          loaded: true,
          dirty: false,
        },
      },
      activeCwd: "/repo",
    } as never;
  }

  function statefulRuntime(initial: ReturnType<typeof railFocusState>) {
    const store = createRuntimeStore(initial);
    const dispatch = (action: Parameters<typeof reducer>[1]) => {
      store.setState(reducer(store.getState(), action));
      store.notify();
    };
    const openSession = vi.fn(async (id: string) => {
      const ws = store.getState().workspaces["/repo"];
      dispatch({
        type: "workspace/update",
        cwd: "/repo",
        patch: {
          sessions: ws.sessions.includes(id) ? ws.sessions : [...ws.sessions, id],
          focused: id,
          dirty: true,
        },
      });
    });
    const focusPane = vi.fn((id: string) => {
      dispatch({ type: "workspace/update", cwd: "/repo", patch: { focused: id } });
    });
    const removePane = vi.fn((id: string) => {
      const ws = store.getState().workspaces["/repo"];
      const sessions = ws.sessions.filter((item) => item !== id);
      const focused = ws.focused === id ? sessions[0] ?? null : ws.focused;
      dispatch({
        type: "workspace/update",
        cwd: "/repo",
        patch: { sessions, focused, dirty: true },
      });
    });
    const runtime = makeRuntime({
      state: initial,
      rpc: stubRpc(),
      dispatch,
      openSession,
      focusPane,
      removePane,
    });
    return { store, dispatch, openSession, focusPane, removePane, runtime };
  }

  function renderRail(h: ReturnType<typeof statefulRuntime>) {
    return render(
      <RuntimeContext.Provider value={h.runtime}>
        <RuntimeStoreContext.Provider value={h.store}>
          <RuntimeActionsContext.Provider value={h.runtime as never}>
            <SessionRail />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
  }

  it("marks open, focused and closed rows with toggle, current and label state", () => {
    const runtime = makeRuntime({ state: railFocusState(["s1", "s2"], "s1"), rpc: stubRpc() });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );

    expect(screen.getByRole("button", { name: /^repo/ })).toHaveAttribute("aria-expanded", "true");
    const first = screen.getByRole("button", { name: "Close session First thread" });
    const second = screen.getByRole("button", { name: "Close session Second thread" });
    const third = screen.getByRole("button", { name: "Open session Third thread" });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(first).toHaveAttribute("aria-current", "true");
    expect(first).toHaveAttribute("title", "Close session First thread\n/repo");
    expect(first.closest(".rail-session")).toHaveClass("in-pane");
    expect(first.closest(".rail-session")).toHaveClass("active");
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(second).not.toHaveAttribute("aria-current");
    expect(second).toHaveAttribute("title", "Close session Second thread\n/repo");
    expect(second.closest(".rail-session")).toHaveClass("in-pane");
    expect(second.closest(".rail-session")).not.toHaveClass("active");
    expect(third).toHaveAttribute("aria-pressed", "false");
    expect(third).not.toHaveAttribute("aria-current");
    expect(third).toHaveAttribute("title", "Open session Third thread\n/repo");
    expect(third.closest(".rail-session")).not.toHaveClass("in-pane");
    expect(first.querySelector(".status-dot")).not.toBeNull();
    expect(container.querySelectorAll(".rail-session .status-dot")).toHaveLength(3);
  });

  it("closes an open unfocused row without focusing or reordering", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2", "s3"], "s1"));
    renderRail(h);
    fireEvent.click(screen.getByRole("button", { name: "Close session Third thread" }));

    expect(h.removePane).toHaveBeenCalledWith("s3");
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s1", "s2"]);
    expect(h.store.getState().workspaces["/repo"].focused).toBe("s1");
    expect(screen.getByRole("button", { name: "Open session Third thread" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Close session First thread" })).toHaveAttribute("aria-current", "true");
  });

  it("closes the focused row and preserves the other panes", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2", "s3"], "s1"));
    renderRail(h);
    fireEvent.click(screen.getByRole("button", { name: "Close session First thread" }));

    expect(h.removePane).toHaveBeenCalledWith("s1");
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s2", "s3"]);
    expect(h.store.getState().workspaces["/repo"].focused).toBe("s2");
    expect(screen.getByRole("button", { name: "Open session First thread" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Close session Second thread" })).toHaveAttribute("aria-current", "true");
  });

  it("closes a focused pane even when it is not first in sessions", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2", "s3"], "s2"));
    renderRail(h);
    fireEvent.click(screen.getByRole("button", { name: "Close session Second thread" }));

    expect(h.removePane).toHaveBeenCalledWith("s2");
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s1", "s3"]);
    expect(h.store.getState().workspaces["/repo"].focused).toBe("s1");
  });

  it("reopens a closed row in a non-Hacker layout without reordering", async () => {
    const h = statefulRuntime(railFocusState(["s1", "s2"], "s1"));
    renderRail(h);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open session Third thread" }));
    });

    expect(h.openSession).toHaveBeenCalledWith("s3", { focus: true });
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.removePane).not.toHaveBeenCalled();
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s1", "s2", "s3"]);
    expect(h.store.getState().workspaces["/repo"].focused).toBe("s3");
    expect(h.store.getState().workspaces["/repo"].dirty).toBe(true);
    expect(screen.getByRole("button", { name: "Close session Third thread" })).toHaveAttribute("aria-current", "true");
  });

  it("opens a row from a non-active workspace", () => {
    const runtime = makeRuntime({
      state: {
        ...(railFocusState(["s1", "s2"], "s1") as Record<string, unknown>),
        activeCwd: "/elsewhere",
      } as never,
      rpc: stubRpc(),
      openSession: vi.fn(async () => undefined),
      focusPane: vi.fn(),
      removePane: vi.fn(),
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));
    const first = screen.getByRole("button", { name: "Open session First thread" });
    expect(first).not.toHaveAttribute("aria-current");
    expect(first.closest(".rail-session")).not.toHaveClass("in-pane");
    fireEvent.click(first);
    expect(runtime.openSession).toHaveBeenCalledWith("s1", { focus: true });
    expect(runtime.focusPane).not.toHaveBeenCalled();
    expect(runtime.removePane).not.toHaveBeenCalled();
  });

  it("keeps menu actions isolated and Open / focus does not toggle the row closed", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2"], "s1"));
    const openPanel = vi.fn();
    h.runtime.openPanel = openPanel;
    const { container } = renderRail(h);
    const summary = screen.getByLabelText("Actions for First thread");
    fireEvent.click(summary);
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.removePane).not.toHaveBeenCalled();
    const details = container.querySelector<HTMLDetailsElement>("details.row-menu")!;
    details.setAttribute("open", "");
    fireEvent.click(within(details).getByRole("menuitem", { name: "Details" }));
    expect(openPanel).toHaveBeenCalledWith("details", { sessionId: "s1" });
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.removePane).not.toHaveBeenCalled();
    fireEvent.click(within(details).getByRole("menuitem", { name: "Open / focus" }));
    expect(h.openSession).toHaveBeenLastCalledWith("s1", { focus: true });
    expect(h.removePane).not.toHaveBeenCalled();
  });

  it("keeps the pane-mark from triggering the row toggle", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2"], "s1"));
    const { container } = renderRail(h);
    const mark = container.querySelector(".pane-mark")!;
    expect(mark).not.toBeNull();
    fireEvent.click(mark);
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.removePane).not.toHaveBeenCalled();
    expect(h.openSession).not.toHaveBeenCalled();
  });

  it("activates rows with Enter/Space while ignoring IME and unrelated keys", async () => {
    const h = statefulRuntime(railFocusState(["s1", "s2"], "s1"));
    renderRail(h);
    const first = screen.getByRole("button", { name: "Close session First thread" });
    const second = screen.getByRole("button", { name: "Close session Second thread" });
    const third = screen.getByRole("button", { name: "Open session Third thread" });

    second.focus();
    fireEvent.keyDown(second, { key: "Enter" });
    fireEvent.keyDown(second, { key: "Enter", isComposing: true } as never);
    fireEvent.keyDown(second, { key: "Enter", keyCode: 229 } as never);
    fireEvent.keyDown(second, { key: "a" });
    expect(h.removePane).toHaveBeenCalledTimes(1);
    expect(h.removePane).toHaveBeenCalledWith("s2");
    expect(h.focusPane).not.toHaveBeenCalled();
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s1"]);
    expect(document.activeElement).toBe(second);

    // Enter on the remaining open row closes it.
    first.focus();
    fireEvent.keyDown(first, { key: "Enter" });
    expect(h.removePane).toHaveBeenLastCalledWith("s1");

    // Closing every pane clears focus, so the group collapses; re-open it for the
    // closed-row keyboard check.
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));
    const thirdAgain = screen.getByRole("button", { name: "Open session Third thread" });
    thirdAgain.focus();
    fireEvent.keyDown(thirdAgain, { key: " ", isComposing: true } as never);
    expect(h.openSession).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(thirdAgain, { key: "Enter" });
    });
    fireEvent.keyDown(thirdAgain, { key: " ", isComposing: true } as never);
    expect(h.openSession).toHaveBeenCalledTimes(1);
    expect(h.openSession).toHaveBeenCalledWith("s3", { focus: true });
    expect(document.activeElement).toBe(thirdAgain);
  });

  it("updates row focus/open state from store workspace updates", () => {
    const initial = railFocusState(["s1"]);
    const store = createRuntimeStore(initial);
    const runtime = makeRuntime({ state: initial, rpc: stubRpc(), openSession: vi.fn(async () => undefined), focusPane: vi.fn() });
    const { container } = render(
      <RuntimeContext.Provider value={runtime}>
        <RuntimeStoreContext.Provider value={store}>
          <RuntimeActionsContext.Provider value={runtime as never}>
            <SessionRail />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
    expect(screen.getByRole("button", { name: "Close session First thread" })).toHaveAttribute("aria-current", "true");
    act(() => {
      store.setState(reducer(store.getState(), { type: "workspace/update", cwd: "/repo", patch: { sessions: [], focused: null, dirty: true } }));
      store.notify();
    });
    // Clearing focus also returns the only group to its collapsed default.
    expect(screen.getByRole("button", { name: /^repo/ })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));
    expect(screen.getByRole("button", { name: "Open session First thread" })).not.toHaveAttribute("aria-current");
    expect(container.querySelector(".rail-session.in-pane")).toBeNull();
  });

  it("promotes an opened row to the front only in the Hacker layout", async () => {
    for (const layout of ["grid", "rows", "columns", "hacker"]) {
      const h = statefulRuntime(railFocusState(["s1", "s2"], "s1", layout));
      const view = renderRail(h);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Open session Third thread" }));
      });
      expect(h.openSession).toHaveBeenCalledWith("s3", { focus: true });
      const expected = layout === "hacker" ? ["s3", "s1", "s2"] : ["s1", "s2", "s3"];
      expect(h.store.getState().workspaces["/repo"].sessions).toEqual(expected);
      expect(h.store.getState().workspaces["/repo"].focused).toBe("s3");
      expect(h.store.getState().workspaces["/repo"].dirty).toBe(true);
      view.unmount();
    }
  });

  it("closes a row again in the Hacker layout instead of re-promoting it", () => {
    const h = statefulRuntime(railFocusState(["s1", "s2", "s3"], "s3", "hacker"));
    renderRail(h);
    fireEvent.click(screen.getByRole("button", { name: "Close session Third thread" }));
    expect(h.removePane).toHaveBeenCalledWith("s3");
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.store.getState().workspaces["/repo"].sessions).toEqual(["s1", "s2"]);
  });

  it("keeps open, focused and keyboard-focus states visually distinct without heavy row frames", () => {
    const layout = readStyle("layout.css");
    // Rows are quiet by default: transparent border, no thick accent frame.
    expect(layout).toMatch(/\.rail-session\s*\{[^}]*border:\s*1px solid transparent/);
    expect(layout).not.toMatch(/\.rail-session\.in-pane\s*\{[^}]*border:\s*2px/);
    // Open-in-pane uses a restrained left accent bar only.
    expect(layout).toMatch(/\.rail-session\.in-pane\s*\{[^}]*box-shadow:\s*inset 2px 0 0 var\(--accent\)/);
    // Focused/selected keeps the paired selected tokens.
    expect(layout).toMatch(/\.rail-session\.active,\s*\.rail-session\.selected\s*\{[^}]*background:\s*var\(--rail-selected-bg/);
    // Keyboard focus keeps a 2px accent ring on the row body.
    expect(layout).toMatch(/\.rail-session-main:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    // Secondary actions stay available but quiet until row hover/focus.
    expect(layout).toMatch(/\.rail-session \.row-menu > summary\s*\{[^}]*opacity:\s*0\.35/);
    expect(layout).toMatch(/\.rail-session:hover \.row-menu > summary[\s\S]*?opacity:\s*1/);
    expect(layout).toMatch(/\.rail-session:focus-within \.row-menu > summary[\s\S]*?opacity:\s*1/);
    // Touch layouts expose secondary actions unconditionally.
    expect(layout).toMatch(/@media \(max-width: 719px\)[\s\S]*?\.rail-session \.row-menu > summary\s*\{\s*opacity:\s*1/);
  });

  it("renders long session names with full-title tooltips and truncation rules", () => {
    const longName = "A very long session name that should truncate in the narrow sidebar ".repeat(2);
    const longSession = session("long", longName);
    const runtime = makeRuntime({
      state: {
        ...initialAppState(),
        auth: "authenticated" as const,
        ui: { ...initialAppState().ui, railOpen: true },
        sessions: [longSession],
        workspaces: {
          "/repo": {
            sessions: ["long"],
            focused: "long",
            layout: "grid",
            loaded: true,
            dirty: false,
          },
        },
        activeCwd: "/repo",
      } as never,
      rpc: stubRpc(),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const name = container.querySelector(".rail-session-name")!;
    expect(name).toHaveTextContent(longName.trim());
    expect(name).toHaveAttribute("title", longName);
    const layout = readStyle("layout.css");
    expect(layout).toMatch(/\.rail-session-name\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(layout).toMatch(/\.rail-group-name\s*\{[^}]*text-overflow:\s*ellipsis/);
  });
});

describe("sidebar focused project auto expand", () => {
  const p1 = { id: "p1", kind: "project", name: "repo", root: "/repo" };
  const p2 = { id: "p2", kind: "project", name: "other", root: "/other" };
  const a = session("a1", "Alpha thread");
  const a2 = session("a2", "Alpha second");
  const bRaw = session("b1", "Beta thread");
  const b = { ...bRaw, cwd: "/other", project_id: "p2" } as Session;
  const focusedState = (overrides: Record<string, unknown> = {}) => {
    const base = initialAppState();
    return {
      ...base,
      auth: "authenticated" as const,
      ui: { ...base.ui, railOpen: true },
      projects: [p1, p2],
      sessions: [a, a2, b],
      workspaces: {
        "/repo": { sessions: ["a1", "a2"], focused: "a1", layout: "grid", loaded: true, dirty: false },
        "/other": { sessions: ["b1"], focused: "b1", layout: "grid", loaded: true, dirty: false },
      },
      activeCwd: "/repo",
      ...overrides,
    } as never;
  };
  function renderStore(initial: ReturnType<typeof focusedState>) {
    const store = createRuntimeStore(initial);
    const dispatch = vi.fn((action: Parameters<typeof reducer>[1]) => {
      store.setState(reducer(store.getState(), action));
      store.notify();
    });
    const runtime = makeRuntime({ state: initial, rpc: stubRpc(), dispatch });
    const view = render(
      <RuntimeContext.Provider value={runtime}>
        <RuntimeStoreContext.Provider value={store}>
          <RuntimeActionsContext.Provider value={runtime as never}>
            <SessionRail />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
    const toggle = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
    const update = (action: Parameters<typeof reducer>[1]) => {
      act(() => {
        store.setState(reducer(store.getState(), action));
        store.notify();
      });
    };
    return { store, dispatch, view, toggle, update };
  }

  it("expands only the focused project initially and collapses the rest", () => {
    const h = renderStore(focusedState());
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Close session Alpha thread" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /session Beta thread/ })).toBeNull();
  });

  it("moves the single expanded project when focus switches and back", () => {
    const h = renderStore(focusedState());
    h.update({ type: "cwd/set", cwd: "/other" });
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Close session Beta thread" })).toBeInTheDocument();
    h.update({ type: "cwd/set", cwd: "/repo" });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("allows manually collapsing the focused project without forcing it back on refresh", () => {
    const h = renderStore(focusedState());
    fireEvent.click(h.toggle("repo"));
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    h.update({
      type: "sessions/set",
      sessions: [{ ...a, updated_at: 9 }, a2, b],
      projects: [p1, p2],
    });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    // A focus move within the same project is an explicit focus change and
    // restores the automatic expand.
    h.update({ type: "workspace/update", cwd: "/repo", patch: { focused: "a2" } });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
    // Manually collapse again; switching to another project and back restores it.
    fireEvent.click(h.toggle("repo"));
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    h.update({ type: "cwd/set", cwd: "/other" });
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    h.update({ type: "cwd/set", cwd: "/repo" });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a manually expanded other project until focus changes", () => {
    const h = renderStore(focusedState());
    fireEvent.click(h.toggle("other"));
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    h.update({
      type: "sessions/set",
      sessions: [{ ...a, updated_at: 42 }, a2, b],
      projects: [p1, p2],
    });
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "true");
    h.update({ type: "workspace/update", cwd: "/repo", patch: { focused: "a2" } });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("stays idempotent on unrelated updates and does not dispatch", () => {
    const h = renderStore(focusedState());
    const calls = h.dispatch.mock.calls.length;
    h.update({ type: "sessions/archived", include: true });
    h.update({ type: "sessions/archived", include: false });
    expect(h.dispatch.mock.calls.length).toBe(calls);
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("handles missing focus and expands once focused session and project data arrive", () => {
    const base = focusedState({
      sessions: [],
      projects: [],
      workspaces: {
        "/repo": { sessions: ["a1"], focused: null, layout: "grid", loaded: true, dirty: false },
      },
      activeCwd: "/repo",
    });
    const h = renderStore(base);
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /session/ })).toBeNull();

    // Session list arrives with focus, but its project data is still missing:
    // the cwd is used as the temporary group key.
    const aMoved = { ...a, cwd: "/tmp/a", project_id: "p1" } as Session;
    h.update({
      type: "sessions/set",
      sessions: [aMoved],
      projects: [],
    });
    h.update({ type: "workspace/update", cwd: "/repo", patch: { sessions: ["a1"], focused: "a1" } });
    expect(h.toggle("a")).toHaveAttribute("aria-expanded", "true");

    // Projects arrive and remap the session to its project root: only the newly
    // known focused project stays open.
    h.update({
      type: "sessions/set",
      sessions: [{ ...aMoved, project_id: "p1" }, a2, b],
      projects: [p1, p2],
    });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("does not expand when the focused session is unknown", () => {
    const h = renderStore(
      focusedState({
        sessions: [b],
        workspaces: {
          "/repo": { sessions: ["ghost"], focused: "ghost", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      }),
    );
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "false");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });

  it("expands matching projects while searching and restores the focused project after", () => {
    const h = renderStore(focusedState());
    const search = screen.getByLabelText("Search threads") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Beta" } });
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: /^repo/ })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(h.toggle("repo")).toHaveAttribute("aria-expanded", "true");
    expect(h.toggle("other")).toHaveAttribute("aria-expanded", "false");
  });
});
