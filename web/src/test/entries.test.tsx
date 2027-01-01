import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Workbench } from "../Workbench";
import { useCommandRunner } from "../commandRunner";
import { Composer } from "../composer/Composer";
import { ProjectsPanel } from "../features/ProjectsPanel";
import { SessionRail } from "../panes/SessionRail";
import { SessionPane } from "../panes/Pane";
import { TabbyTabs } from "../panes/TabbyTabs";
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

/** Direct `<SessionRail />` renders need the sidebar visible; its default is closed. */
function railOpenState(overrides: Partial<ReturnType<typeof initialAppState>> = {}) {
  const state = stateWithSession(overrides);
  return { ...state, ui: { ...state.ui, railOpen: true } };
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

  it("/effort validates against the focused model's variants", async () => {
    const setError = vi.fn();
    const rpc = vi.fn(async (method: string, params?: unknown) => {
      if (method === "model.list") {
        return {
          models: [
            {
              id: "router/gpt-6",
              name: "GPT-6",
              provider: "router",
              default: false,
              variants: ["low", "high", "max"],
            },
          ],
        };
      }
      if (method === "session.get") return { session: session({ model: "router/gpt-6#max" }) };
      if (method === "session.model") return { session: session({ model: "router/gpt-6#max" }) };
      void params;
      return {};
    });
    const base = stateWithSession({
      sessions: [session({ model: "router/gpt-6" })],
    });
    const runtime = makeRuntime({ state: base, setError, rpc: rpc as never });
    const { result, unmount } = renderHook(() => useCommandRunner(), {
      wrapper: ({ children }) => (
        <RuntimeTestProvider runtime={runtime}>{children}</RuntimeTestProvider>
      ),
    });
    await result.current.runSlash("/effort xhigh");
    expect(setError).toHaveBeenCalledWith(
      expect.stringContaining("supported by this model: low, high, max"),
    );
    await result.current.runSlash("/effort max");
    expect(rpc).toHaveBeenCalledWith("session.model", {
      session_id: "s1",
      model: "router/gpt-6#max",
    });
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

    // The header is intentionally minimal: sidebar toggle, titles, layout
    // cycle, Commands and the overflow menu. Everything else moved into ⋯.
    expect(screen.getByRole("button", { name: "Cycle layout (Grid)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Commands" })).toBeInTheDocument();
    expect(topbar!.querySelector('summary[aria-label="More actions"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Context" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Diff" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Help" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ pane" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ thread" })).toBeNull();

    const menu = topbar!.querySelector<HTMLDetailsElement>("details.topbar-menu");
    expect(menu).not.toBeNull();
    menu!.setAttribute("open", "");
    for (const name of [
      "New thread",
      "New worktree",
      "Add pane",
      "Terminal",
      "Context ledger",
      "Workspace diff",
      "Thread details",
      "Settings",
      "Keyboard shortcuts",
    ]) {
      expect(screen.getByRole("menuitem", { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  it("Workbench renders no top status row and forwards errors to toasts", () => {
    const dispatch = vi.fn();
    const runtime = makeRuntime({
      state: stateWithSession({
        status: "colorscheme → dark-desert (Vim Desert)",
        error: "boom",
      }),
      dispatch,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    expect(container.querySelector(".workbench-notice")).toBeNull();
    expect(screen.queryByText(/colorscheme/)).toBeNull();
    expect(screen.queryByText("boom")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({ type: "toast/push", kind: "error", message: "boom" });
    expect(dispatch).toHaveBeenCalledWith({ type: "error/set", error: null });
  });

  it("Composer shows model, plan model, agent and interrupt inline and opens their pickers", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: stateWithSession(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );
    // No overflow menu for the four settings anymore.
    expect(document.querySelector("details.composer-more")).toBeNull();
    expect(screen.queryByTitle("More model options")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Model test-model" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan model test-model" }));
    fireEvent.click(screen.getByRole("button", { name: "Agent default" }));
    fireEvent.click(screen.getByRole("button", { name: "Interrupt policy always idle" }));
    expect(openPanel.mock.calls).toEqual([
      ["picker", { mode: "models", sessionId: "s1" }],
      ["picker", { mode: "plan-models", sessionId: "s1" }],
      ["picker", { mode: "agents", sessionId: "s1" }],
      ["picker", { mode: "interrupt", sessionId: "s1" }],
    ]);
  });

  it("SessionRail starts with the focused workspace expanded, then collapses and expands on toggle", () => {
    const runtime = makeRuntime({ state: railOpenState() });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const toggle = screen.getByRole("button", { name: /^repo/ });
    // Default: the focused session's workspace is expanded.
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Thread")).toBeInTheDocument();
    // Clicking collapses it.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Thread")).toBeNull();
    // Clicking again expands it back.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Thread")).toBeInTheDocument();
  });

  it("SessionRail marks the selected row current with a paired, high-contrast fill", () => {
    const readStyle = (name: string): string => {
      for (const base of [process.cwd(), resolve(process.cwd(), "web")]) {
        try {
          return readFileSync(resolve(base, "src/styles", name), "utf8");
        } catch {
          // try the next candidate root
        }
      }
      throw new Error(`cannot read ${name}`);
    };
    const runtime = makeRuntime({ state: railOpenState() });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const selected = container.querySelector(".rail-session.active");
    expect(selected).not.toBeNull();
    const main = selected!.querySelector(".rail-session-main");
    expect(main).toHaveAttribute("aria-current", "true");

    const layout = readStyle("layout.css");
    const selectedRule = layout.match(
      /\.rail-session\.active,\s*\.rail-session\.selected\s*\{([^}]*)\}/,
    );
    expect(selectedRule?.[1]).toMatch(/background:\s*var\(--rail-selected-bg/);
    expect(selectedRule?.[1]).toMatch(/color:\s*var\(--rail-selected-fg/);
    // Selecting a row must never dim it; hover/focus keep a distinct, readable state.
    const selectedRules = [...layout.matchAll(/\.rail-session\.active[^{]*\{([^}]*)\}/g)];
    expect(selectedRules.length).toBeGreaterThan(0);
    for (const [, body] of selectedRules) {
      // Full opacity is fine; dimming/filtering a selected row is not.
      expect(body).not.toMatch(/opacity\s*:\s*0?\.\d|filter|grayscale|brightness/);
    }
    expect(layout).toMatch(/\.rail-session\.active:hover[\s\S]*?color-mix\(in srgb, var\(--rail-selected-bg/);
    expect(layout).toMatch(/\.rail-session-main:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
  });

  it("SessionRail fork menu opens the fork picker", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: railOpenState(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const details = document.querySelector<HTMLDetailsElement>("details.row-menu");
    expect(details).not.toBeNull();
    details!.setAttribute("open", "");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fork…" }));
    expect(openPanel).toHaveBeenCalledWith("picker", { mode: "fork", sessionId: "s1" });
  });

  it("SessionRail omits the model subtitle and renders each thread as one line", () => {
    const withModel = session({ id: "s1", name: "With model", model: "deepseek/deepseek-v4.1" });
    const withoutModel = session({ id: "s2", name: "No model", model: null as unknown as string });
    const runtime = makeRuntime({
      state: railOpenState({ sessions: [withModel, withoutModel] }),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    // The model name is no longer rendered in the rail, for either row shape.
    expect(container.querySelector(".rail-session-meta")).toBeNull();
    expect(screen.queryByText("deepseek/deepseek-v4.1")).toBeNull();
    expect(screen.queryByText("test-model")).toBeNull();

    // Every thread row carries just the name in a single text line.
    const rows = container.querySelectorAll(".rail-session-main");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const text = row.querySelector(".rail-session-text");
      expect(text).not.toBeNull();
      expect(Array.from(text!.children).map((child) => child.className)).toEqual(["rail-session-name"]);
    }
  });

  it("SessionRail hides archived threads by default and reveals them via the archive toggle", () => {
    const active = session();
    const archived = session({ id: "s2", name: "Archived thread", archived: true });
    const renderRail = (includeArchived: boolean) => {
      const runtime = makeRuntime({
        state: railOpenState({ sessions: [active, archived], includeArchived }),
      });
      return render(
        <RuntimeTestProvider runtime={runtime}>
          <SessionRail />
        </RuntimeTestProvider>,
      );
    };

    // No checkbox row: the archive control is now an icon button (default off).
    const first = renderRail(false);
    expect(screen.queryByText(/Show archived/)).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show archived" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Thread")).toBeInTheDocument();
    expect(screen.queryByText("Archived thread")).toBeNull();
    first.unmount();

    const second = renderRail(true);
    expect(screen.getByRole("button", { name: "Show archived" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Archived thread")).toBeInTheDocument();
    second.unmount();
  });

  it("marks opened sidebar sessions with a thick accent border and leaves unopened rows thin", () => {
    const open = session({ id: "s1", name: "Open thread" });
    const closed = session({ id: "s2", name: "Closed thread" });
    const runtime = makeRuntime({
      state: railOpenState({
        sessions: [open, closed],
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
      }),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );
    const rows = [...container.querySelectorAll(".rail-session")];
    const openRow = rows.find((row) => row.textContent?.includes("Open thread"));
    const closedRow = rows.find((row) => row.textContent?.includes("Closed thread"));
    expect(openRow).not.toBeNull();
    expect(closedRow).not.toBeNull();
    expect(openRow!.className).toMatch(/\bin-pane\b/);
    expect(closedRow!.className).not.toMatch(/\bin-pane\b/);

    const layout = readFileSync(resolve(process.cwd(), "src/styles/layout.css"), "utf8");
    expect(layout).toMatch(/\.rail-session\s*\{[^}]*border:\s*1px solid transparent/);
    expect(layout).toMatch(/\.rail-session\.in-pane\s*\{[^}]*box-shadow:\s*inset 2px 0 0 var\(--accent\)/);
  });

  it("TabbyTabs highlights every opened tab with a thick border and distinguishes focus and hover", () => {
    const first = session({ id: "s1", name: "First" });
    const second = session({ id: "s2", name: "Second" });
    const onFocus = vi.fn();
    const onClose = vi.fn();
    const runtime = makeRuntime({
      state: railOpenState({ sessions: [first, second] }),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <TabbyTabs sessions={[first, second]} focusedId="s1" onFocus={onFocus} onClose={onClose} />
      </RuntimeTestProvider>,
    );
    const tabs = [...container.querySelectorAll(".tabby-tab")];
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(tab.className).toMatch(/\bopened\b/);
      expect(tab).toHaveAttribute("data-open", "true");
    }
    expect(tabs[0].className).toMatch(/\bactive\b/);
    expect(tabs[1].className).not.toMatch(/\bactive\b/);
    expect(tabs[0].querySelector(".tabby-tab-main")).toHaveAttribute("aria-selected", "true");
    expect(tabs[1].querySelector(".tabby-tab-main")).toHaveAttribute("aria-selected", "false");

    fireEvent.click(tabs[1].querySelector(".tabby-tab-main")!);
    expect(onFocus).toHaveBeenCalledWith("s2");
    fireEvent.click(tabs[1].querySelector(".tabby-tab-close")!);
    expect(onClose).toHaveBeenCalledWith("s2");

    const layout = readFileSync(resolve(process.cwd(), "src/styles/layout.css"), "utf8");
    expect(layout).toMatch(/\.tabby-tab\s*\{[^}]*border:\s*1px solid var\(--border\)/);
    expect(layout).toMatch(/\.tabby-tab\.opened\s*\{[^}]*border:\s*2px solid var\(--accent\)/);
    expect(layout).toMatch(/\.tabby-tab:hover\s*\{[^}]*border-color:\s*var\(--border-strong\)/);
    expect(layout).toMatch(/\.tabby-tab\.active\s*\{[^}]*border-color:\s*var\(--accent-strong\)/);
  });

  it("SessionRail merges New thread and Browse into the search row and keeps icon footer controls", () => {
    const openPanel = vi.fn();
    const logout = vi.fn(async () => undefined);
    const setTheme = vi.fn();
    const createSession = vi.fn(async () => null);
    const runtime = makeRuntime({
      state: railOpenState({
        projects: [{ id: "p1", kind: "git", name: "repo", root: "/repo" }],
      }),
      openPanel,
      logout,
      setTheme,
      createSession,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );

    const newThread = screen.getByRole("button", { name: "New thread" });
    expect(newThread).toHaveAttribute("title", "New thread (Space n)");
    const tools = newThread.closest(".rail-tools");
    expect(tools).not.toBeNull();
    expect(tools!.querySelector('input[aria-label="Search threads"]')).not.toBeNull();
    expect(tools!.querySelector('button[aria-label="Browse folders"]')).not.toBeNull();
    expect(screen.queryByText("New thread")).toBeNull();

    // Workspace project kind is an accessible glyph with a tooltip.
    expect(screen.getByRole("img", { name: "git" })).toHaveAttribute("title", "git");

    fireEvent.click(newThread);
    expect(createSession).toHaveBeenCalledWith({ cwd: "/repo" });

    const footer = document.querySelector(".rail-footer-row");
    expect(footer).not.toBeNull();
    for (const name of ["Toggle theme", "Settings", "Sign out"]) {
      expect(footer!.querySelector(`button[aria-label="${name}"]`)).not.toBeNull();
    }
    // Buttons are icon-only; labels live in aria-label/title.
    expect(footer!.textContent?.trim()).toBe("");
    expect(screen.queryByText("web workbench")).toBeNull();
    expect(screen.queryByText(/eikasiad/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Toggle theme" }));
    expect(setTheme).toHaveBeenCalledWith("dark");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(openPanel).toHaveBeenCalledWith("settings");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(logout).toHaveBeenCalled();
  });

  it("SessionRail shows distinct git and directory glyphs, one theme button, and a grouped search field", () => {
    const projectSession = session();
    const dirSession = session({ id: "s2", name: "Loose thread", cwd: "/plain", project_id: null });
    const runtime = makeRuntime({
      state: railOpenState({
        sessions: [projectSession, dirSession],
        projects: [{ id: "p1", kind: "git", name: "repo", root: "/repo" }],
      }),
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionRail />
      </RuntimeTestProvider>,
    );

    // Both workspace kinds render their own accessible glyph with a tooltip.
    const gitKind = screen.getByRole("img", { name: "git" });
    const dirKind = screen.getByRole("img", { name: "directory" });
    expect(gitKind).toHaveAttribute("title", "git");
    expect(dirKind).toHaveAttribute("title", "directory");
    expect(gitKind.querySelector("path")?.getAttribute("d")).not.toBe(
      dirKind.querySelector("path")?.getAttribute("d"),
    );
    // Desaturated by default: both kinds resolve to the muted token.
    expect(gitKind).toHaveClass("rail-kind");
    expect(dirKind).toHaveClass("kind-dir");

    // Search input lives inside a grouped field with a short placeholder and a full tooltip.
    const search = screen.getByLabelText("Search threads") as HTMLInputElement;
    expect(search).toHaveAttribute("placeholder", "Search…");
    expect(search).toHaveAttribute("title", "Search threads and workspaces…");
    const field = search.closest(".rail-search-field");
    expect(field).not.toBeNull();
    expect(field!.querySelector(".rail-search-icon")).not.toBeNull();

    // Footer renders exactly one theme toggle button (plus archive, settings, sign out).
    const footer = document.querySelector(".rail-footer-row")!;
    expect(footer.querySelectorAll('button[aria-label="Toggle theme"]')).toHaveLength(1);
    expect(footer.querySelectorAll("button")).toHaveLength(4);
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
    const bubble = screen.getByRole("button", { name: "You" });
    fireEvent.click(bubble);
    expect(openPanel).toHaveBeenCalledWith("picker", {
      mode: "message-actions",
      sessionId: "s1",
      seq: 7,
    });
  });
});

describe("Transcript icons", () => {
  it("renders a rotating TUI-style spinner for a running pane and drops the running text pill", () => {
    const running = session({ id: "s1", name: "Running thread", status: "running" });
    const runtime = makeRuntime({ state: railOpenState({ sessions: [running] }) });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionPane session={running} focused onFocus={vi.fn()} />
      </RuntimeTestProvider>,
    );
    const title = container.querySelector(".pane-title")!;
    const spin = title.querySelector(".pane-running-spin");
    expect(spin).not.toBeNull();
    expect(spin!.querySelector('.transcript-icon[data-icon="spinner"]')).not.toBeNull();
    expect(spin).toHaveAttribute("aria-label", "Running");
    expect(spin).toHaveAttribute("title", "Running");
    expect(title.querySelector(".status-pill")).toBeNull();
    expect(title).not.toHaveTextContent("running");

    const idle = session({ id: "s1", name: "Idle thread", status: "idle" });
    const idleRuntime = makeRuntime({ state: railOpenState({ sessions: [idle] }) });
    const idleRender = render(
      <RuntimeTestProvider runtime={idleRuntime}>
        <SessionPane session={idle} focused onFocus={vi.fn()} />
      </RuntimeTestProvider>,
    );
    expect(idleRender.container.querySelector(".pane-running-spin")).toBeNull();
    expect(idleRender.container.querySelector(".pane-title .status-dot")).not.toBeNull();

    const layout = readFileSync(resolve(process.cwd(), "src/styles/layout.css"), "utf8");
    expect(layout).toMatch(/\.pane-title h2\s*\{[^}]*font-size:\s*var\(--font-sm\)/);
    expect(layout).toMatch(/\.pane-title h2\s*\{[^}]*font-weight:\s*500/);
    expect(layout).not.toMatch(/\.pane-title h2\s*\{[^}]*font-weight:\s*[67]00/);
    expect(layout).toMatch(/\.pane-running-spin\s*\{[^}]*color:\s*var\(--status-running\)/);
    expect(layout).toMatch(/\.pane-running-spin \.transcript-icon\s*\{[^}]*animation:\s*spin 0\.9s linear infinite/);
    expect(layout).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.pane-running-spin \.transcript-icon\s*\{[^}]*animation:\s*none/);
  });

  it("renders inline SVG icons instead of Unicode glyphs for tools, reasoning and meta rows", () => {
    const base = initialAppState();
    const row = session();
    const state = {
      ...base,
      sessions: [row],
      transcripts: {
        s1: {
          session: row,
          events: [
            { seq: 1, ts: 1, kind: "tool_call", payload: { call_id: "c1", tool: "exec_command", arguments: { command: "ls" } } },
            { seq: 2, ts: 1, kind: "tool_result", payload: { call_id: "c1", tool: "exec_command", ok: true, output: "ok" } },
            { seq: 3, ts: 1, kind: "assistant_message", payload: { text: "done", reasoning: "thought" } },
            { seq: 4, ts: 1, kind: "process_started", payload: { process_id: "p1", command: "sleep 1" } },
            { seq: 5, ts: 1, kind: "process_exited", payload: { process_id: "p1", status: "exited", exit_code: 0 } },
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
    const runtime = makeRuntime({ state: state as never });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );

    const toolHead = container.querySelector("button.tool-head");
    expect(toolHead).not.toBeNull();
    expect(toolHead!.querySelector("svg.transcript-icon")).not.toBeNull();
    expect(toolHead!.querySelector(".disclosure-arrow svg.transcript-icon")).not.toBeNull();
    expect(toolHead!.textContent).not.toMatch(/[▸▶▾■✓✕⊘•]/);

    const reasoning = container.querySelector("details.reasoning > summary");
    expect(reasoning).not.toBeNull();
    expect(reasoning).toHaveTextContent("Reasoning");
    expect(reasoning!.querySelector("svg.transcript-icon.summary-chevron")).not.toBeNull();

    const metaIcons = container.querySelectorAll(".meta-icon svg.transcript-icon");
    expect(metaIcons.length).toBeGreaterThanOrEqual(2);
    for (const icon of Array.from(metaIcons)) {
      expect(icon.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(icon.getAttribute("fill")).toBe("none");
      expect(icon.getAttribute("stroke-width")).toBe("1.7");
      expect(icon.getAttribute("aria-hidden")).toBe("true");
    }
    expect(container.querySelector(".transcript")!.textContent).not.toMatch(/[▸▶▾■✓✕⊘•◈▤⌫⚠⇄↩]/);

    const button = toolHead as HTMLButtonElement;
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".disclosure-arrow")!.classList.contains("open")).toBe(true);
  });

  it("maps tool and meta states to the TUI glyph vocabulary as SVGs", () => {
    const base = initialAppState();
    const row = session();
    const state = {
      ...base,
      sessions: [row],
      transcripts: {
        s1: {
          session: row,
          events: [
            { seq: 1, ts: 1, kind: "tool_call", payload: { call_id: "c1", tool: "exec_command", arguments: { command: "ls" } } },
            { seq: 2, ts: 1, kind: "tool_result", payload: { call_id: "c1", tool: "exec_command", ok: true, output: "ok" } },
            { seq: 3, ts: 1, kind: "tool_call", payload: { call_id: "c2", tool: "exec_command", arguments: { command: "false" } } },
            { seq: 4, ts: 1, kind: "tool_result", payload: { call_id: "c2", tool: "exec_command", ok: false, output: "no" } },
            { seq: 5, ts: 1, kind: "approval_resolved", payload: { decision: "approve", call_id: "c1" } },
            { seq: 6, ts: 1, kind: "process_started", payload: { process_id: "p1", command: "sleep 1" } },
            { seq: 7, ts: 1, kind: "process_exited", payload: { process_id: "p1", status: "exited", exit_code: 0 } },
            { seq: 8, ts: 1, kind: "permission_evaluated", payload: { tool: "exec_command", action: "allow", risk: "low" } },
            { seq: 9, ts: 1, kind: "snapshot", payload: { scope: "file", tool: "exec_command", ok: true, files: 1 } },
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
    const runtime = makeRuntime({ state: state as never });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    // TUI `ok` is a filled dot, `failed` is x; both tool cards expose data-icon.
    const icons = Array.from(container.querySelectorAll("svg.transcript-icon"));
    const names = icons.map((icon) => icon.getAttribute("data-icon"));
    expect(names).toContain("dot");
    expect(names).toContain("x");
    expect(names).toContain("half");
    expect(names).toContain("square");
    expect(names).toContain("shield");
    expect(names).toContain("file");
    // Every SVG icon is decorative and stroked with the shared line language.
    for (const icon of icons) {
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.getAttribute("fill")).toBe("none");
      expect(icon.getAttribute("stroke")).toBe("currentColor");
    }
    const text = container.querySelector(".transcript")!.textContent ?? "";
    expect(text).not.toMatch(/[▸▶▾◂■□✓✔✕✗●○◐◦◆⑂❯↩⇄⚠▤▥▦▣⌕⌗⧉✎✚◈◌◔☰☑❖❏↵⇣↻ⓘ]/);
  });

  it("does not show event sequence numbers or a gutter column in the transcript", () => {
    const base = initialAppState();
    const row = session();
    const state = {
      ...base,
      sessions: [row],
      transcripts: {
        s1: {
          session: row,
          events: [
            { seq: 7091, ts: 1, kind: "user_message", payload: { text: "hello there" } },
            { seq: 7092, ts: 1, kind: "assistant_message", payload: { text: "general reply", phase: "commentary" } },
            { seq: 7093, ts: 1, kind: "assistant_message", payload: { text: "reasoning answer", reasoning: "considering" } },
            { seq: 7094, ts: 1, kind: "tool_call", payload: { call_id: "c1", tool: "exec_command", arguments: { command: "ls" } } },
            { seq: 7095, ts: 1, kind: "tool_result", payload: { call_id: "c1", tool: "exec_command", ok: true, output: "ok" } },
            { seq: 7096, ts: 1, kind: "process_started", payload: { process_id: "p1", command: "sleep 1" } },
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
    const runtime = makeRuntime({ state: state as never });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    const transcript = container.querySelector(".transcript")!;
    const text = transcript.textContent ?? "";
    for (const seq of [7091, 7092, 7093, 7094, 7095, 7096]) {
      expect(text).not.toContain(`#${seq}`);
    }
    expect(text).not.toMatch(/Event #\d+/);
    expect(transcript.querySelector(".event-gutter")).toBeNull();
    expect(transcript.querySelector(".event-seq")).toBeNull();
    expect(transcript.querySelector(".event-block")).toBeNull();
    expect(transcript.querySelector(".event-inline")).toBeNull();
    // tool_result is folded into its tool_call card, so five rows render.
    expect(transcript.querySelectorAll(".event-row")).toHaveLength(5);
    // seq stays on the row id for history jumps; content, icons and actions remain.
    expect(transcript.querySelector("#event-7091")).not.toBeNull();
    expect(screen.getByText("hello there")).toBeInTheDocument();
    expect(screen.getByText("reasoning answer")).toBeInTheDocument();
    const bubble = transcript.querySelector(".msg-user") as HTMLElement;
    expect(bubble).not.toBeNull();
    expect(bubble).toHaveRole("button");
    expect(transcript.querySelector(".message-actions")).toBeNull();
    expect(transcript.querySelectorAll("svg.transcript-icon").length).toBeGreaterThan(0);
    expect(transcript.textContent).toContain("commentary");
    expect(transcript.textContent).toContain("Reasoning");
  });
});
