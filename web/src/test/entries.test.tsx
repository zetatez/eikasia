import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Workbench } from "../Workbench";
import { useCommandRunner } from "../commandRunner";
import { Composer } from "../composer/Composer";
import { ProjectsPanel } from "../features/ProjectsPanel";
import { SessionRail } from "../panes/SessionRail";
import { initialAppState } from "../state/store";
import { Transcript } from "../transcript/Transcript";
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
  const row = session();
  return {
    ...base,
    sessions: [row],
    workspaces: {
      "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
    },
    activeCwd: "/repo",
    ...overrides,
  };
}

function runner(openPanel = vi.fn(), overrides: Parameters<typeof makeRuntime>[0] = {}) {
  const runtime = makeRuntime({ state: stateWithSession(), openPanel, ...overrides });
  const { result, unmount } = renderHook(() => useCommandRunner(), {
    wrapper: ({ children }) => (
      <RuntimeTestProvider runtime={runtime}>{children}</RuntimeTestProvider>
    ),
  });
  return { result, unmount, openPanel, runtime };
}

describe("slash commands open the unified picker", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["/model", { mode: "models", sessionId: "s1" }],
    ["/model-plan", { mode: "plan-models", sessionId: "s1" }],
    ["/agents", { mode: "agents", sessionId: "s1" }],
    ["/project", { mode: "coordinators", sessionId: "s1" }],
    ["/editor", { mode: "editor" }],
    ["/effort", { mode: "effort", sessionId: "s1" }],
    ["/interrupt", { mode: "interrupt", sessionId: "s1" }],
    ["/subagents limit", { mode: "subagents", sessionId: "s1" }],
    ["/fork", { mode: "fork", sessionId: "s1" }],
    ["/skills", { mode: "data", kind: "skills", sessionId: "s1" }],
    ["/plugins pick demo board", { mode: "plugin", plugin: "demo", id: "board", title: "board", query: "" }],
  ];
  for (const [text, context] of cases) {
    it(`${text} dispatches ui/panel picker with ${JSON.stringify(context)}`, async () => {
      const openPanel = vi.fn();
      const { result, unmount } = runner(openPanel);
      await result.current.runSlash(text);
      expect(openPanel).toHaveBeenCalledWith("picker", context);
      unmount();
    });
  }

  it("/editor vim updates the local editor preference", async () => {
    const setEditor = vi.fn();
    const { result, unmount } = runner(vi.fn(), { setEditor });
    await result.current.runSlash("/editor vim");
    expect(setEditor).toHaveBeenCalledWith("vim");
    unmount();
  });
});

describe("entry points open the unified picker", () => {
  it("Workbench Ctrl+/ opens the models picker", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    fireEvent.keyDown(window, { key: "/", ctrlKey: true });
    expect(openPanel).toHaveBeenCalledWith("picker", { mode: "models", sessionId: "s1" });
  });

  it("Workbench merges the workspace row into a single top bar", () => {
    const runtime = makeRuntime({
      state: {
        ...stateWithSession(),
        projects: [{ id: "p1", kind: "git", name: "eikasia", root: "/repo" }],
      },
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    const topbar = container.querySelector("header.topbar");
    expect(topbar).not.toBeNull();
    expect(container.querySelectorAll("header.topbar")).toHaveLength(1);
    expect(container.querySelector(".workspace-bar")).toBeNull();

    // The workspace name stays inline; the full path moves to the tooltip and
    // the second-row uppercase WORKSPACE label is gone.
    const workspaceTitle = topbar!.querySelector(".workspace-title");
    expect(workspaceTitle).toHaveAttribute("title", "/repo");
    expect(workspaceTitle).toHaveTextContent("eikasia");
    expect(topbar).not.toHaveTextContent("/repo");
    expect(topbar).not.toHaveTextContent("WORKSPACE");

    // One layout control, no duplicate layout button, all top-bar actions kept.
    expect(screen.getAllByRole("combobox", { name: "Layout" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Fibonacci/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Context" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Diff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terminal" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Commands" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Help" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ pane" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ thread" })).toBeInTheDocument();
  });

  it("Composer keeps defaults quiet and opens pickers from the model chip and overflow menu", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );
    // Defaults (no plan model, no agent override, default interrupt) stay hidden.
    expect(screen.queryByText(/plan: default/)).toBeNull();
    expect(screen.queryByText("default agent")).toBeNull();
    expect(screen.queryByText(/interrupt:/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Model test-model" }));
    const more = document.querySelector<HTMLDetailsElement>("details.composer-more");
    expect(more).not.toBeNull();
    more!.setAttribute("open", "");
    fireEvent.click(screen.getByRole("menuitem", { name: "Plan model…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Agent…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Interrupt policy…" }));
    expect(openPanel.mock.calls).toEqual([
      ["picker", { mode: "models", sessionId: "s1" }],
      ["picker", { mode: "plan-models", sessionId: "s1" }],
      ["picker", { mode: "agents", sessionId: "s1" }],
      ["picker", { mode: "interrupt", sessionId: "s1" }],
    ]);
  });

  it("SessionRail starts with workspaces collapsed, then expands and collapses on toggle", () => {
    const runtime = makeRuntime({ state: stateWithSession() });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const toggle = screen.getByRole("button", { name: /^repo/ });
    // Default: the workspace is collapsed, so no session rows are rendered.
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Thread")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Thread")).toBeInTheDocument();
    // Clicking again collapses it back.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Thread")).toBeNull();
  });

  it("SessionRail fork menu opens the fork picker", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    // Workspaces default to collapsed; expand the group to reach its rows.
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));
    const details = document.querySelector<HTMLDetailsElement>("details.row-menu");
    expect(details).not.toBeNull();
    details!.setAttribute("open", "");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fork…" }));
    expect(openPanel).toHaveBeenCalledWith("picker", { mode: "fork", sessionId: "s1" });
  });

  it("ProjectsPanel Tasks opens the tasks picker for a session in the project", async () => {
    const openPanel = vi.fn();
    const rpc = vi.fn(async (method: string) => {
      if (method === "project.list") {
        return {
          projects: [{ id: "p1", kind: "git", name: "Repo", root: "/repo", coordinator_id: "c1" }],
          counts: [],
        };
      }
      return {};
    });
    const runtime = makeRuntime({ state: stateWithSession(), openPanel, rpc: rpc as never });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ProjectsPanel />
      </RuntimeTestProvider>,
    );
    const button = await screen.findByRole("button", { name: "Tasks" });
    fireEvent.click(button);
    expect(openPanel).toHaveBeenCalledWith("picker", { mode: "tasks", sessionId: "s1" });
  });
});

describe("Transcript message actions", () => {
  it("opens message-actions for a user message with its seq", () => {
    const openPanel = vi.fn();
    const base = initialAppState();
    const row = session();
    const state = {
      ...base,
      sessions: [row],
      transcripts: {
        s1: {
          session: row,
          events: [
            { seq: 7, ts: 1, kind: "user_message", payload: { text: "please fix it" } },
          ],
          hasMore: false,
          queued: [],
          goal: null,
          loaded: true,
          loading: false,
          streaming: { turnId: null, text: "", reasoning: "" },
          toolStatus: {},
          pendingApprovals: [],
          pendingInputs: [],
          btw: null,
          memorySuggestion: null,
          subagents: {},
        },
      },
    };
    const runtime = makeRuntime({ state: state as never, openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    const button = screen.getByRole("button", { name: "Message actions for #7" });
    fireEvent.click(button);
    expect(openPanel).toHaveBeenCalledWith("picker", {
      mode: "message-actions",
      sessionId: "s1",
      seq: 7,
    });
  });
});
