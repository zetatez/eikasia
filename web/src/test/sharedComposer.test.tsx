import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Workbench } from "../Workbench";
import { OpenPanePanel } from "../features/OpenPanePanel";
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
const s2 = session("s2", "Second thread");

let width = 1200;
let height = 900;
const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

beforeEach(() => {
  width = 1200;
  height = 900;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => height,
  });
});

afterEach(() => {
  if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
  else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

function workbenchState(focused: string, sessions = [s1, s2]) {
  const base = initialAppState();
  return {
    ...base,
    sessions,
    workspaces: {
      "/repo": {
        sessions: sessions.map((item) => item.id),
        focused,
        layout: "grid",
        loaded: true,
        dirty: false,
      },
    },
    activeCwd: "/repo",
  };
}

function draftRpc() {
  return vi.fn(async (method: string) => {
    if (method === "draft.get") return { text: "" };
    if (method === "draft.set") return { text: "" };
    if (method === "session.input_history") return { events: [] };
    if (method === "workspace.get") return { sessions: ["s1", "s2"], focused: "s1", layout: "grid" };
    return {};
  }) as never;
}

function StatefulWorkbench({
  sendPrompt,
  focusPane,
  uploadImage,
}: {
  sendPrompt: ReturnType<typeof vi.fn>;
  focusPane: (sessionId: string) => void;
  uploadImage?: ReturnType<typeof vi.fn>;
}) {
  const [focused, setFocused] = useState("s1");
  const runtime = makeRuntime({
    state: workbenchState(focused) as never,
    sendPrompt: sendPrompt as never,
    uploadImage: (uploadImage ?? makeRuntime().uploadImage) as never,
    rpc: draftRpc(),
    focusPane: (id: string) => {
      focusPane(id);
      setFocused(id);
    },
  });
  return (
    <RuntimeTestProvider runtime={runtime}>
      <Workbench />
    </RuntimeTestProvider>
  );
}

describe("shared bottom composer", () => {
  it("shares one horizontal gutter between panes and the composer", () => {
    const layoutCss = readFileSync(
      resolve(process.cwd().endsWith("web") ? process.cwd() : resolve(process.cwd(), "web"), "src/styles/layout.css"),
      "utf8",
    );
    expect(layoutCss).toMatch(/\.main-shell\s*\{[^}]*--workspace-inline-gutter:\s*3px/);
    expect(layoutCss).toMatch(/\.pane-slot\s*\{[^}]*padding:\s*3px var\(--workspace-inline-gutter\)/);
    expect(layoutCss).toMatch(/\.tabby-body\s*\{[^}]*padding:\s*3px var\(--workspace-inline-gutter\)/);
    expect(layoutCss).toMatch(/\.composer\s*\{[^}]*padding:\s*5px var\(--workspace-inline-gutter\)/);
    expect(layoutCss).toMatch(/@media \(max-width: 719px\)\s*\{[^}]*\.main-shell\s*\{[^}]*--workspace-inline-gutter:\s*0px/);
    expect(layoutCss).toMatch(/\.main-shell > \.composer\s*\{[^}]*padding:\s*6px var\(--workspace-inline-gutter\)/);
    expect(layoutCss).toMatch(/\.pane-slot\.hacker\s*\{[^}]*padding:\s*0/);
    expect(layoutCss).toMatch(/\.main-shell:has\(\.pane-stage\.hacker\) > \.composer\s*\{[^}]*--workspace-inline-gutter:\s*0px/);
  });
  it("renders one composer for a two-pane desktop workspace", () => {
    const runtime = makeRuntime({
      state: workbenchState("s1") as never,
      rpc: draftRpc(),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    expect(screen.getAllByRole("textbox", { name: "Message input" })).toHaveLength(1);
    expect(container.querySelectorAll(".pane-session")).toHaveLength(2);
    expect(container.querySelectorAll(".pane-session .composer")).toHaveLength(0);
    expect(container.querySelectorAll(".main-shell > .composer")).toHaveLength(1);
    // The focused pane carries the accent state; the other pane does not.
    expect(container.querySelector('.pane-session[data-session-id="s1"]')).toHaveClass("focused");
    expect(container.querySelector('.pane-session[data-session-id="s2"]')).not.toHaveClass("focused");
    expect(container.querySelector('.pane-session[data-session-id="s1"]')).toHaveAttribute("data-focused", "true");
    expect(container.querySelector('.pane-session[data-session-id="s2"]')).toHaveAttribute("data-focused", "false");
  });

  it("marks focus with the pane border color instead of dimming unfocused panes", () => {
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
    const layoutCss = readStyle("layout.css");
    const tokensCss = readStyle("tokens.css");

    // No non-focused pane rule may lower opacity, filter, or text/background contrast.
    const unfocusedRules = [...layoutCss.matchAll(/\.pane-session:not\(\.focused\)[^{]*\{([^}]*)\}/g)];
    expect(unfocusedRules.length).toBeGreaterThan(0);
    for (const [, body] of unfocusedRules) {
      expect(body).not.toMatch(/opacity|filter|grayscale|brightness|(^|[;\s])color\s*:/);
      expect(body).not.toMatch(/background\s*:/);
    }
    expect(layoutCss).not.toMatch(/\.pane-session[^{]*\{[^}]*opacity\s*:/);
    expect(layoutCss).not.toMatch(/\.pane-session[^{]*\{[^}]*filter\s*:/);

    // Every pane has a resting border; only the focused pane switches it to the accent.
    expect(layoutCss).toMatch(/\.pane-session\s*\{[^}]*border:\s*1px solid var\(--border-pane,\s*var\(--border\)\)/);
    expect(layoutCss).toMatch(/\.pane-session\.focused\s*\{[^}]*border-color:\s*var\(--accent\)/);
    expect(layoutCss).not.toMatch(/\.pane-session:not\(\.focused\)\s*\{[^}]*border-color:\s*var\(--accent\)/);
    // Focus also thickens the frame and marks the header with a quiet accent bar.
    expect(layoutCss).toMatch(/\.pane-session\.focused\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--accent\)/);
    expect(layoutCss).toMatch(/\.pane-session\.focused \.pane-head\s*\{[^}]*background:\s*var\(--bg-elev\)/);
    expect(layoutCss).not.toMatch(/\.pane-session\.focused \.pane-head\s*\{[^}]*color-mix\([^}]*--accent/);
    expect(layoutCss).toMatch(/\.pane-session\.focused \.pane-head\s*\{[^}]*box-shadow:\s*inset 2px 0 0 var\(--accent\)/);
    expect(layoutCss).toMatch(/\.pane-session\.focused \.pane-title h2\s*\{[^}]*text-decoration:\s*none/);

    // The resting pane border is defined in both built-in themes and derived per colorscheme.
    const dark = tokensCss.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/);
    const light = tokensCss.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/);
    expect(dark?.[1]).toMatch(/--border-pane:\s*#[0-9a-f]+/i);
    expect(light?.[1]).toMatch(/--border-pane:\s*#[0-9a-f]+/i);
  });

  it("sends to the focused pane and switches target when another pane is clicked", async () => {
    const sendPrompt = vi.fn(async () => ({
      session: s1,
      turn_id: "t1",
      queued: false,
    }));
    const focusPane = vi.fn();
    const { container } = render(<StatefulWorkbench sendPrompt={sendPrompt} focusPane={focusPane} />);

    const input = screen.getByRole("textbox", { name: "Message input" });
    fireEvent.change(input, { target: { value: "hello first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith("s1", "hello first", []));

    // Clicking the second pane focuses it and points the shared composer there.
    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s2"]')!);
    expect(focusPane).toHaveBeenCalledWith("s2");
    await waitFor(() =>
      expect(container.querySelector('.pane-session[data-session-id="s2"]')).toHaveClass("focused"),
    );
    const switched = screen.getByRole("textbox", { name: "Message input" });
    expect(switched).toHaveValue("");
    fireEvent.change(switched, { target: { value: "hello second" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith("s2", "hello second", []));
    expect(sendPrompt).toHaveBeenCalledTimes(2);
  });

  it("keeps each session's draft when focus moves between panes", async () => {
    const sendPrompt = vi.fn(async () => ({ session: s1, turn_id: "t1", queued: false }));
    const { container } = render(
      <StatefulWorkbench sendPrompt={sendPrompt} focusPane={vi.fn()} />,
    );
    const input = screen.getByRole("textbox", { name: "Message input" });
    fireEvent.change(input, { target: { value: "draft for first" } });

    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s2"]')!);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message input" })).toHaveValue(""),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Message input" }), {
      target: { value: "draft for second" },
    });

    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s1"]')!);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message input" })).toHaveValue("draft for first"),
    );
    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s2"]')!);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message input" })).toHaveValue("draft for second"),
    );
  });

  it("omits the composer when the workspace has no focused session", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [],
        workspaces: {
          "/repo": { sessions: [], focused: null, layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
      rpc: draftRpc(),
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Workbench />
      </RuntimeTestProvider>,
    );
    expect(screen.queryByRole("textbox", { name: "Message input" })).toBeNull();
    expect(screen.getByText("No threads open in this workspace")).toBeInTheDocument();
  });

  it("focuses the newly added pane when chosen from the + pane picker", async () => {
    const openSession = vi.fn(async () => undefined);
    const closePanel = vi.fn();
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s1, s2],
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
      } as never,
      openSession,
      closePanel,
      rpc: draftRpc(),
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <OpenPanePanel context={{}} />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Second thread/ }));
    await waitFor(() => expect(openSession).toHaveBeenCalledWith("s2", { focus: true }));
    expect(closePanel).toHaveBeenCalled();
  });

  it("keeps per-session attachments from leaking across a switch", async () => {
    const uploadImage = vi.fn(async (file: File) => ({
      blob: file.name === "a.png" ? "b1" : "b2",
      mime: "image/png",
      bytes: 12,
      name: file.name,
    }));
    const sendPrompt = vi.fn(async () => ({ session: s1, turn_id: "t1", queued: false }));
    const { container } = render(
      <StatefulWorkbench sendPrompt={sendPrompt} focusPane={vi.fn()} uploadImage={uploadImage} />,
    );
    const fileInput = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;

    fireEvent.change(fileInput(), {
      target: { files: [new File(["a"], "a.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(screen.getByText("a.png")).toBeInTheDocument());

    // Switching to the second pane hides the first pane's attachment.
    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s2"]')!);
    await waitFor(() => expect(screen.queryByText("a.png")).toBeNull());
    fireEvent.change(fileInput(), {
      target: { files: [new File(["b"], "b.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(screen.getByText("b.png")).toBeInTheDocument());

    // Back on the first pane its own attachment returns, and it sends with that blob.
    fireEvent.mouseDown(container.querySelector('.pane-session[data-session-id="s1"]')!);
    await waitFor(() => expect(screen.getByText("a.png")).toBeInTheDocument());
    expect(screen.queryByText("b.png")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message input" }), {
      target: { value: "with image" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith("s1", "with image", ["blob:b1"]));
  });
});
