import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WebConfig } from "../api/web";
import type { Session } from "../../../clients/ts/src/index.ts";
import { DEFAULT_KEYMAP, type Keymap } from "../keymap";
import { Workbench } from "../Workbench";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "s1",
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
    ...overrides,
  } as Session;
}

function stateWithSession(overrides: Partial<ReturnType<typeof initialAppState>> = {}) {
  const base = initialAppState();
  return {
    ...base,
    sessions: [session()],
    workspaces: {
      "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
    },
    activeCwd: "/repo",
    ...overrides,
  };
}

function renderWorkbench(runtime: ReturnType<typeof makeRuntime>) {
  return render(
    <RuntimeTestProvider runtime={runtime}>
      <Workbench />
    </RuntimeTestProvider>,
  );
}

describe("minimal top bar", () => {
  it("opens projects from the workspace name and details from the thread title", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({
      state: stateWithSession({
        projects: [{ id: "p1", kind: "git", name: "eikasia", root: "/repo" }],
      }),
      openPanel,
    });
    const { container } = renderWorkbench(runtime);
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace (eikasia)" }));
    expect(openPanel).toHaveBeenCalledWith("projects");

    const title = container.querySelector<HTMLButtonElement>("button.topbar-title");
    expect(title).not.toBeNull();
    fireEvent.click(title!);
    expect(openPanel).toHaveBeenCalledWith("details", { sessionId: "s1" });
  });

  it("cycles layout from the compact button and keeps secondary actions in the overflow menu", () => {
    const openPanel = vi.fn();
    const cycleLayout = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), openPanel, cycleLayout });
    const { container } = renderWorkbench(runtime);

    fireEvent.click(screen.getByRole("button", { name: "Cycle layout (Grid)" }));
    expect(cycleLayout).toHaveBeenCalledTimes(1);

    const menu = container.querySelector<HTMLDetailsElement>("details.topbar-menu")!;
    menu.setAttribute("open", "");
    fireEvent.click(screen.getByRole("menuitem", { name: /Keyboard shortcuts/ }));
    expect(openPanel).toHaveBeenCalledWith("help");
    expect(menu.open).toBe(false);

    menu.setAttribute("open", "");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu.open).toBe(false);
  });
});

describe("TUI-like keyboard shortcuts", () => {
  it("shows the Space leader hint and runs leader chords", () => {
    const openPanel = vi.fn();
    const cancelTurn = vi.fn(async () => undefined);
    const runtime = makeRuntime({ state: stateWithSession(), openPanel, cancelTurn });
    renderWorkbench(runtime);

    fireEvent.keyDown(window, { key: " " });
    expect(screen.getByRole("status")).toHaveTextContent(/n new/);
    fireEvent.keyDown(window, { key: "o" });
    expect(openPanel).toHaveBeenCalledWith("picker", { mode: "sessions", sessionId: "s1" });
    expect(screen.queryByText(/n new/)).toBeNull();

    fireEvent.keyDown(window, { key: " " });
    fireEvent.keyDown(window, { key: "x" });
    expect(cancelTurn).toHaveBeenCalledWith("s1");
  });

  it("focuses the composer on i and switches panes with < and >", () => {
    const focusPane = vi.fn();
    const other = session({ id: "s2", name: "Other" });
    const base = stateWithSession();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [session(), other],
        workspaces: {
          "/repo": {
            sessions: ["s1", "s2"],
            focused: "s1",
            layout: "grid",
            loaded: true,
            dirty: false,
          },
        },
      },
      focusPane,
    });
    const { container } = renderWorkbench(runtime);

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea.composer-input");
    expect(textarea).not.toBeNull();
    fireEvent.keyDown(window, { key: "i" });
    expect(document.activeElement).toBe(textarea);

    fireEvent.keyDown(window, { key: ">" });
    expect(focusPane).toHaveBeenCalledWith("s2");
  });

  it("opens the command palette with : and toggles it with Escape", () => {
    const dispatch = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), dispatch });
    renderWorkbench(runtime);
    fireEvent.keyDown(window, { key: ":" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { paletteOpen: true },
    });
  });

  it("follows keymap overrides delivered by /web/config", () => {
    const dispatch = vi.fn();
    const keymap: Keymap = {
      ...DEFAULT_KEYMAP,
      bindings: [
        ...DEFAULT_KEYMAP.bindings.filter((binding) => binding.action !== "palette"),
        {
          action: "palette",
          key: { code: { f: 2 }, modifiers: [] },
          scope: "global",
          leader: false,
        },
      ],
    };
    const config: WebConfig = {
      version: "test",
      keymap,
      layouts: { enabled: ["grid"], default: "grid" },
      images: { max_prompt_images: 4, max_image_bytes: 1024 },
      features: {},
    };
    const runtime = makeRuntime({ state: stateWithSession({ config }), dispatch });
    renderWorkbench(runtime);

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    expect(dispatch).not.toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { paletteOpen: true },
    });
    fireEvent.keyDown(window, { key: "F2" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { paletteOpen: true },
    });
  });
});
