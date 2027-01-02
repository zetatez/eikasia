import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { diffPreviewTail } from "../features/pickerModel";
import { PickerPanel } from "../features/PickerPanel";
import { initialAppState, type ProjectRow } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    name: `Thread ${id}`,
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

function stateWith(sessions: Session[], projects: ProjectRow[] = [], focused?: string) {
  const base = initialAppState();
  return {
    ...base,
    sessions,
    projects,
    workspaces: {
      "/repo": {
        sessions: sessions.map((item) => item.id),
        focused: focused ?? sessions[0]?.id ?? null,
        layout: "single",
        loaded: true,
        dirty: false,
      },
    },
    activeCwd: "/repo",
  };
}

function renderPicker(context: Record<string, unknown>, runtime = makeRuntime({})) {
  return render(
    <RuntimeTestProvider runtime={runtime}>
      <PickerPanel context={context} />
    </RuntimeTestProvider>,
  );
}

const filterInput = () => screen.getByLabelText("Filter picker");

describe("PickerPanel fixes", () => {
  it("inserts a picked file into the composer exactly once", async () => {
    const state = stateWith([session("s1")]);
    const dispatch = vi.fn();
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "picker.query") return { items: [{ value: "src/a.rs", label: "src/a.rs" }] };
      if (method === "picker.preview") return { text: "" };
      return {};
    });
    renderPicker(
      { mode: "data", kind: "files", sessionId: "s1" },
      makeRuntime({ state, dispatch, rpc: rpc as never }),
    );
    await screen.findByRole("option", { name: /src\/a\.rs/ });
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    const inserts = dispatch.mock.calls.filter(([action]) => action?.type === "composer/insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0][0]).toEqual({
      type: "composer/insert",
      sessionId: "s1",
      text: "@src/a.rs",
    });
  });

  it("guards tasks r/x against ctrl/meta/alt but keeps plain r", async () => {
    const state = stateWith([session("s1", { project_id: "p1" })]);
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "task.list") {
        return {
          project_id: "p1",
          tasks: [{ id: "t1", title: "Task one", state: "queued" }],
          leases: [],
        };
      }
      return {};
    });
    renderPicker({ mode: "tasks", sessionId: "s1" }, makeRuntime({ state, rpc: rpc as never }));
    await screen.findByRole("option", { name: /Task one/ });
    fireEvent.keyDown(filterInput(), { key: "r", ctrlKey: true });
    fireEvent.keyDown(filterInput(), { key: "x", metaKey: true });
    fireEvent.keyDown(filterInput(), { key: "r", altKey: true });
    expect(
      rpc.mock.calls.some(([method]) => method === "task.assign" || method === "task.cancel"),
    ).toBe(false);
    fireEvent.keyDown(filterInput(), { key: "r" });
    await waitFor(() =>
      expect(rpc.mock.calls.some(([method]) => method === "task.assign")).toBe(true),
    );
    expect(rpc).toHaveBeenCalledWith("task.assign", { task_id: "t1" });
  });

  it("toggles an mcp server on plain Space only", async () => {
    const state = stateWith([session("s1")]);
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "mcp.list") {
        return {
          servers: [
            {
              name: "files",
              enabled: false,
              command: "files-mcp",
              tools: 2,
              resources: 0,
              prompts: 0,
              error: null,
            },
          ],
        };
      }
      return {};
    });
    renderPicker({ mode: "mcp", sessionId: "s1" }, makeRuntime({ state, rpc: rpc as never }));
    const option = await screen.findByRole("option", { name: /files/ });
    expect(option).toHaveTextContent("[ ] files");
    fireEvent.keyDown(filterInput(), { key: " ", ctrlKey: true });
    expect(option).toHaveTextContent("[ ] files");
    fireEvent.keyDown(filterInput(), { key: " " });
    expect(option).toHaveTextContent("[x] files");
    await waitFor(
      () => expect(rpc.mock.calls.some(([method]) => method === "mcp.set_enabled")).toBe(true),
      { timeout: 1000 },
    );
    expect(rpc).toHaveBeenCalledWith("mcp.set_enabled", { name: "files", enabled: true });
  });

  it("previews a session with kind sessions and no session_id", async () => {
    const sessions = [session("s1"), session("s2")];
    const state = stateWith(sessions);
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "picker.preview") return { text: "conversation preview" };
      return {};
    });
    renderPicker({ mode: "sessions", sessionId: "s1" }, makeRuntime({ state, rpc: rpc as never }));
    await waitFor(() => {
      const call = rpc.mock.calls.find(([method]) => method === "picker.preview");
      expect(call).toBeTruthy();
      expect(call?.[1]).toEqual({ kind: "sessions", value: "s1" });
      expect(call?.[1]).not.toHaveProperty("session_id");
    });
  });

  it("keeps the explicit selected row when drilling from a project into sessions", async () => {
    const project: ProjectRow = {
      id: "p1",
      kind: "project",
      name: "Repo",
      root: "/repo",
      coordinator_id: null,
    };
    // Scoped rows are newest-first: s2 (updated 3), s1 (2), s3 (1).
    // Focused session is s3, which is index 2, so it must NOT win over selected: 0.
    const sessions = [
      session("s1", { updated_at: 2 }),
      session("s2", { updated_at: 3 }),
      session("s3", { updated_at: 1 }),
    ];
    const state = stateWith(sessions, [project], "s3");
    const rpc = vi.fn(async (_method: string, _params?: unknown) => ({}));
    renderPicker({ mode: "projects", sessionId: "s3" }, makeRuntime({ state, rpc: rpc as never }));
    await screen.findByRole("option", { name: /\/repo/ });
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    await waitFor(() => {
      const rows = screen.getAllByRole("option");
      expect(rows).toHaveLength(sessions.length);
      expect(rows[0]).toHaveAttribute("aria-selected", "true");
      expect(rows[0]).toHaveTextContent(/Thread s2/);
      expect(rows[2]).toHaveAttribute("aria-selected", "false");
    });
  });

  it("renders catalog command rows under disabled category headers", async () => {
    const state = stateWith([session("s1")]);
    const openPanel = vi.fn();
    const rpc = vi.fn(async (_method: string, _params?: unknown) => ({}));
    renderPicker(
      { mode: "data", kind: "commands", sessionId: "s1" },
      makeRuntime({ state, openPanel, rpc: rpc as never }),
    );
    const first = await screen.findByRole("option", { selected: true });
    // Cursor lands on the first selectable catalog row (/help), not a header.
    expect(first).not.toBeDisabled();
    expect(first).toHaveTextContent(/\/help/);
    const headers = screen
      .getAllByRole("option")
      .filter((node) => node.getAttribute("disabled") !== null);
    expect(headers.length).toBeGreaterThan(0);
    expect(headers[0]).toHaveTextContent(/▍ common/);
    // Clicking a header does nothing; Enter on the selected row runs /help.
    fireEvent.click(headers[0]);
    expect(openPanel).not.toHaveBeenCalled();
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    await waitFor(() => expect(openPanel).toHaveBeenCalledWith("help"));
  });

  it("routes revert-confirm/message-actions seq to pendingMessageSeq, not pendingRewind", async () => {
    const state = stateWith([session("s1")]);
    const dispatch = vi.fn();
    const rpc = vi.fn(async (_method: string, _params?: unknown) => ({}));
    renderPicker(
      { mode: "revert-confirm", sessionId: "s1", seq: 7 },
      makeRuntime({ state, dispatch, rpc: rpc as never }),
    );
    const patches = dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action?.type === "ui/patch");
    expect(patches).toContainEqual({
      type: "ui/patch",
      patch: { pendingMessageSeq: 7, pendingRewind: null },
    });
    expect(
      patches.some((action) => (action.patch as Record<string, unknown>)?.pendingRewind === 7),
    ).toBe(false);

    const dispatch2 = vi.fn();
    renderPicker(
      { mode: "message-actions", sessionId: "s1", seq: 9 },
      makeRuntime({ state, dispatch: dispatch2, rpc: rpc as never }),
    );
    const patches2 = dispatch2.mock.calls
      .map(([action]) => action)
      .filter((action) => action?.type === "ui/patch");
    expect(patches2).toContainEqual({
      type: "ui/patch",
      patch: { pendingMessageSeq: 9, pendingRewind: null },
    });
  });

  it("applies a colorscheme without writing a colorscheme status line", async () => {
    const state = stateWith([session("s1")]);
    state.config = {
      version: "0.9",
      themes: {
        current: "dark-desert",
        presets: [
          {
            name: "dark-desert",
            description: "Vim Desert",
            slots: { background: "#101010", normal: "#eeeeee", panel: "#1c2430" },
          },
        ],
        custom: [],
      },
      layouts: { enabled: ["single"], default: "single" },
      images: { max_prompt_images: 4, max_image_bytes: 1024 },
      features: {},
    };
    const setColorscheme = vi.fn();
    const setStatus = vi.fn();
    renderPicker(
      { mode: "themes" },
      makeRuntime({
        state,
        prefs: {
          theme: "system",
          colorscheme: "dark-desert",
          fontSize: 13,
          defaultLayout: null,
          math: true,
          editor: "vim",
          railOpen: false,
          railWidth: null,
        },
        setColorscheme,
        setStatus,
      }),
    );
    await screen.findByRole("option", { name: /dark-desert/ });
    // Opening the picker must not write the preview hint into the top status.
    expect(setStatus).not.toHaveBeenCalledWith(expect.stringMatching(/colorscheme/));
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    await waitFor(() => expect(setColorscheme).toHaveBeenCalledWith("dark-desert"));
    // The palette is applied live, but nothing mentions colorscheme in the status line.
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("#101010");
    expect(
      setStatus.mock.calls.some(([message]) => /colorscheme/i.test(String(message))),
    ).toBe(false);
    expect(screen.queryByText(/colorscheme →/)).toBeNull();
  });

  it("adds no colorscheme status when a palette preview is cancelled", async () => {
    const state = stateWith([session("s1")]);
    state.config = {
      version: "0.9",
      themes: {
        current: "dark-desert",
        presets: [
          {
            name: "dark-desert",
            description: "Vim Desert",
            slots: { background: "#101010", normal: "#eeeeee", panel: "#1c2430" },
          },
        ],
        custom: [],
      },
      layouts: { enabled: ["single"], default: "single" },
      images: { max_prompt_images: 4, max_image_bytes: 1024 },
      features: {},
    };
    const setStatus = vi.fn();
    renderPicker({ mode: "themes" }, makeRuntime({ state, setStatus }));
    await screen.findByRole("option", { name: /dark-desert/ });
    fireEvent.keyDown(filterInput(), { key: "Escape" });
    expect(
      setStatus.mock.calls.some(([message]) => /colorscheme/i.test(String(message))),
    ).toBe(false);
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("");
  });

  it("coalesces theme previews to one frame and confirms with a single apply", async () => {
    const state = stateWith([session("s1")]);
    state.config = {
      version: "0.9",
      themes: {
        current: "dark-a",
        presets: [
          {
            name: "dark-a",
            description: "A",
            slots: { background: "#111111", normal: "#eeeeee", panel: "#222222" },
          },
          {
            name: "dark-b",
            description: "B",
            slots: { background: "#333333", normal: "#eeeeee", panel: "#444444" },
          },
          {
            name: "dark-c",
            description: "C",
            slots: { background: "#555555", normal: "#eeeeee", panel: "#666666" },
          },
        ],
        custom: [],
      },
      layouts: { enabled: ["single"], default: "single" },
      images: { max_prompt_images: 4, max_image_bytes: 1024 },
      features: {},
    };
    const setColorscheme = vi.fn();
    renderPicker(
      { mode: "themes" },
      makeRuntime({
        state,
        setColorscheme,
        prefs: {
          theme: "system",
          colorscheme: null,
          fontSize: 13,
          defaultLayout: null,
          math: true,
          editor: "vim",
          railOpen: false,
          railWidth: null,
        },
      }),
    );
    await screen.findByRole("option", { name: /dark-a/ });
    const style = document.documentElement.style;
    style.removeProperty("--bg");
    const setSpy = vi.spyOn(style, "setProperty");
    const bgWrites = () => setSpy.mock.calls.filter(([key]) => key === "--bg").length;

    const filter = filterInput();
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    // Three rapid moves schedule one preview flush; nothing is written synchronously.
    expect(bgWrites()).toBe(0);
    await waitFor(() => expect(style.getPropertyValue("--bg")).toBe("#555555"));
    expect(bgWrites()).toBe(1);

    fireEvent.keyDown(filter, { key: "Enter" });
    await waitFor(() => expect(setColorscheme).toHaveBeenCalledTimes(1));
    expect(setColorscheme).toHaveBeenCalledWith("dark-c");
    // The confirmed theme is already in the DOM, so confirm adds no writes.
    expect(bgWrites()).toBe(1);
  });
});

describe("diffPreviewTail", () => {
  it("reserves the last row for the hidden-line marker and counts replaced lines", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const out = diffPreviewTail(lines.join("\n"), 24).split("\n");
    // 24-row pane: 23 shown rows + 1 marker row; 30 - 23 = 7 hidden lines.
    expect(out).toHaveLength(24);
    expect(out[22]).toBe("line 23");
    expect(out[23]).toBe("… 7 more line(s) · Enter opens the full diff");
    expect(diffPreviewTail("a\nb", 24)).toBe("a\nb");
  });
});
