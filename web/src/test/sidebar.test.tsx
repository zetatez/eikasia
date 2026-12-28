import { fireEvent, render, screen } from "@testing-library/react";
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
import { initialAppState } from "../state/store";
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
    expect(show).toHaveAttribute("title", "Toggle sidebar (Ctrl+B)");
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
