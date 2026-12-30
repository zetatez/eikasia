import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { PaneGrid } from "../panes/PaneGrid";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

vi.mock("../panes/Pane", () => ({
  SessionPane: ({ session, compactHeader }: { session: Session; compactHeader?: boolean }) => (
    <div data-testid="session-pane" data-compact={compactHeader ? "yes" : "no"}>
      {session.name}
    </div>
  ),
}));

vi.mock("../panes/TabbyTabs", () => ({
  TabbyTabs: ({ sessions }: { sessions: Session[] }) => (
    <div data-testid="tabby-tabs">{sessions.length} tabs</div>
  ),
}));

function session(id: string, name: string): Session {
  return {
    id,
    name,
    cwd: "/tmp/project",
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

let viewportWidth = 600;
let viewportHeight = 700;
let resizeCallback: (() => void) | null = null;
const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

class TestResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(): void {
    resizeCallback = () => this.callback([], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {
    resizeCallback = null;
  }
}

const sessions = [session("s1", "First thread"), session("s2", "Second thread")];

function renderGrid(layout: string, list = sessions) {
  const base = initialAppState();
  const runtime = makeRuntime({
    state: { ...base, sessions: list, workspaces: { "/repo": { sessions: list.map((s) => s.id), focused: list[0].id, layout, loaded: true, dirty: false } }, activeCwd: "/repo" },
  });
  return render(
    <RuntimeTestProvider runtime={runtime}>
      <PaneGrid
        sessions={list}
        focusedId={list[0]?.id ?? null}
        layout={layout}
        onFocus={vi.fn()}
        onNew={vi.fn()}
        onBrowse={vi.fn()}
      />
    </RuntimeTestProvider>,
  );
}

function resizeTo(width: number, height = viewportHeight) {
  viewportWidth = width;
  viewportHeight = height;
  act(() => {
    resizeCallback?.();
  });
}

beforeEach(() => {
  viewportWidth = 600;
  viewportHeight = 700;
  resizeCallback = null;
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => viewportWidth,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => viewportHeight,
  });
});

afterEach(() => {
  if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
  else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

describe("PaneGrid responsive layout fallback", () => {
  it("uses Tabby below 720px and recovers the chosen layout when widened without mutating it", () => {
    renderGrid("grid");
    expect(screen.getByTestId("tabby-tabs")).toHaveTextContent("2 tabs");
    expect(screen.getAllByTestId("session-pane")).toHaveLength(1);
    expect(screen.getByTestId("session-pane")).toHaveAttribute("data-compact", "yes");
    expect(document.querySelector(".pane-stage")).toBeNull();
    // The strip sits below the active pane, directly above the composer.
    const layout = document.querySelector(".tabby-layout");
    expect(layout?.lastElementChild).toHaveTextContent("2 tabs");

    // The measuring root stays mounted in the fallback branch, so a resize
    // observer callback can bring back the two-pane grid layout.
    resizeTo(1000, 700);
    expect(screen.queryByTestId("tabby-tabs")).toBeNull();
    expect(screen.getAllByTestId("session-pane")).toHaveLength(2);
    const stage = document.querySelector(".pane-stage");
    expect(stage).not.toBeNull();
    expect(Array.from(document.querySelectorAll<HTMLElement>(".pane-slot")).map((node) => node.style.width))
      .toEqual(["500px", "500px"]);

    // Returning to phone width swaps back to Tabby.
    resizeTo(600, 700);
    expect(screen.getByTestId("tabby-tabs")).toBeInTheDocument();
  });

  it("falls back at tablet widths when any pane drops below its minimum size", () => {
    const four = [
      session("s1", "One"),
      session("s2", "Two"),
      session("s3", "Three"),
      session("s4", "Four"),
    ];
    viewportWidth = 800;
    viewportHeight = 500;
    renderGrid("stack-down", four);
    // 4 stack-down panes at 800px wide give each slave pane ~266px < 280px.
    expect(screen.getByTestId("tabby-tabs")).toBeInTheDocument();
  });

  it("keeps a single-pane desktop layout without tabby fallback", () => {
    viewportWidth = 1000;
    viewportHeight = 700;
    renderGrid("grid", [session("s1", "Only")]);
    expect(screen.queryByTestId("tabby-tabs")).toBeNull();
    expect(screen.getAllByTestId("session-pane")).toHaveLength(1);
    expect(screen.getByTestId("session-pane")).toHaveAttribute("data-compact", "no");
  });
});
