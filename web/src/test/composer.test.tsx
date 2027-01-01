import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Composer } from "../composer/Composer";
import { emptyTranscript, initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(): Session {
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
    project_id: null,
    role: "worker",
    name_source: "manual",
    auto_name_turns: 0,
    created_at: 1,
    updated_at: 1,
  } as Session;
}

describe("Composer image attachments", () => {
  it("skips oversized files without mis-pairing the remaining upload and sends blob ids", async () => {
    const base = initialAppState();
    const state = {
      ...base,
      config: {
        version: "0.9",
        layouts: { enabled: ["grid"], default: "grid" },
        images: { max_prompt_images: 2, max_image_bytes: 100 },
        features: {},
      },
    };
    const uploadImage = vi.fn(async (_file: File | Blob, _name?: string) => ({
      blob: "b1",
      mime: "image/png",
      bytes: 12,
      name: "small.png",
    }));
    const sendPrompt = vi.fn(async () => ({
      session: session(),
      turn_id: "t1",
      queued: false,
    }));
    const toast = vi.fn();
    const runtime = makeRuntime({
      state,
      uploadImage,
      sendPrompt,
      toast,
      rpc: vi.fn(async (method: string) => {
        if (method === "draft.get") return { text: "" };
        if (method === "draft.set") return { text: "" };
        return {};
      }) as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );

    const big = new File(["x".repeat(200)], "big.png", { type: "image/png" });
    const small = new File(["x".repeat(12)], "small.png", { type: "image/png" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: [big, small] } });

    await waitFor(() => expect(uploadImage).toHaveBeenCalledTimes(1));
    expect((uploadImage.mock.calls[0][0] as File).name).toBe("small.png");
    expect(screen.getByText(/big\.png.*limit/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Message input"), { target: { value: "look at this" } });
    const send = screen.getByRole("button", { name: "Send" });
    await waitFor(() => expect(send).not.toBeDisabled());
    fireEvent.click(send);
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith("s1", "look at this", ["blob:b1"]));
    expect(screen.queryByText("small.png")).toBeNull();
  });

  it("runs slash commands without submitting a prompt", async () => {
    const base = initialAppState();
    const state = { ...base, config: { version: "0.9", layouts: { enabled: ["grid"], default: "grid" }, images: { max_prompt_images: 2, max_image_bytes: 1000 }, features: {} } };
    const sendPrompt = vi.fn();
    const openPanel = vi.fn();
    const runtime = makeRuntime({
      state,
      sendPrompt,
      openPanel,
      rpc: vi.fn(async () => ({ text: "" })) as never,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );
    const box = screen.getByLabelText("Message input");
    fireEvent.change(box, { target: { value: "/help" } });
    // Slash menu opens with all commands; Enter on the exact slash executes it.
    expect(screen.getByRole("listbox", { name: "Slash command suggestions" })).toBeInTheDocument();
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(openPanel).toHaveBeenCalledWith("help"));
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});

describe("Composer toolbar", () => {
  function withModel(overrides: Partial<Session>): Session {
    return { ...session(), ...overrides } as Session;
  }

  it("shows model, plan model, agent and interrupt inline with the effective daemon model", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        config: {
          version: "0.9",
          layouts: { enabled: ["grid"], default: "grid" },
          default_model: "openai/gpt-5.2",
          images: { max_prompt_images: 2, max_image_bytes: 100 },
          features: {},
        },
      },
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={withModel({ model: null, plan_model: null, agent: null, interrupt: "focused" })} />
      </RuntimeTestProvider>,
    );
    expect(screen.getByLabelText("Message input")).not.toHaveAttribute("placeholder");
    expect(screen.getByRole("button", { name: "Attach images" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Permission mode" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();

    // No uppercase "MODEL"/"INTERRUPT" labels or overflow menu; chips use clear inline prefixes.
    expect(document.querySelectorAll(".composer-chip-label")).toHaveLength(0);
    expect(screen.queryByText("MODEL")).toBeNull();
    expect(screen.queryByText("INTERRUPT")).toBeNull();
    expect(document.querySelector("details.composer-more")).toBeNull();
    expect(screen.queryByTitle("More model options")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    // No session pin: show the server's effective default model name, not "default".
    const modelChip = screen.getByRole("button", { name: "Model openai/gpt-5.2" });
    expect(modelChip).toHaveTextContent("openai/gpt-5.2");
    expect(modelChip).not.toHaveTextContent(/default/);
    expect(modelChip).toHaveAttribute("title", "Model: openai/gpt-5.2 (click to choose)");
    // Plan model follows the effective model when unset; agent/interrupt show their defaults.
    const planChip = screen.getByRole("button", { name: "Plan model openai/gpt-5.2" });
    expect(planChip).toHaveTextContent("openai/gpt-5.2");
    expect(planChip).not.toHaveTextContent(/Plan model/);
    expect(planChip).toHaveAttribute(
      "title",
      "Plan model: openai/gpt-5.2 (click to change)",
    );
    const agentChip = screen.getByRole("button", { name: "Agent default" });
    expect(agentChip).toHaveTextContent("default");
    expect(agentChip).not.toHaveTextContent(/Agent/);
    expect(agentChip).toHaveAttribute("title", "Agent: default (built-in) (click to change)");
    const interruptChip = screen.getByRole("button", { name: "Interrupt policy focused" });
    expect(interruptChip).toHaveTextContent("focused");
    expect(interruptChip).not.toHaveTextContent(/Interrupt/);
    expect(interruptChip).not.toHaveTextContent("idle");
    expect(screen.getByTitle("Session activity")).toHaveTextContent("idle");
    expect(interruptChip).toHaveAttribute(
      "title",
      "Interrupt policy: focused (click to change)",
    );
  });

  it("shows the plan role model in plan mode when the session has no explicit pin", () => {
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        config: {
          version: "0.9",
          layouts: { enabled: ["grid"], default: "grid" },
          default_model: "openai/gpt-5.2",
          plan_default_model: "anthropic/claude-sonnet-4-5",
          images: { max_prompt_images: 2, max_image_bytes: 100 },
          features: {},
        },
      },
    });
    const { rerender } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={withModel({ model: null, mode: "plan" })} />
      </RuntimeTestProvider>,
    );
    const planChip = screen.getByRole("button", { name: "Model anthropic/claude-sonnet-4-5" });
    expect(planChip).toHaveTextContent("anthropic/claude-sonnet-4-5");
    expect(planChip).toHaveAttribute("title", "Model: anthropic/claude-sonnet-4-5 (click to choose)");
    const inlinePlan = screen.getByRole("button", { name: "Plan model anthropic/claude-sonnet-4-5" });
    expect(inlinePlan).toHaveTextContent("anthropic/claude-sonnet-4-5");
    expect(inlinePlan).not.toHaveTextContent(/Plan model/);
    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={withModel({ model: "openai/gpt-5.2", mode: "build" })} />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("button", { name: "Model openai/gpt-5.2" })).toHaveTextContent("openai/gpt-5.2");
    expect(screen.getByRole("button", { name: "Plan model anthropic/claude-sonnet-4-5" })).toBeInTheDocument();
    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={withModel({ model: "openai/gpt-5.2", mode: "plan" })} />
      </RuntimeTestProvider>,
    );
    // The plan role beats the session model on a plan turn, as on the daemon.
    expect(screen.getByRole("button", { name: "Model anthropic/claude-sonnet-4-5" })).toHaveTextContent(
      "anthropic/claude-sonnet-4-5",
    );
  });

  it("shows concrete values inline and opens the matching picker for each control", () => {
    const openPanel = vi.fn();
    const runtime = makeRuntime({ state: initialAppState(), openPanel });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            model: "deepseek/deepseek-v4.1",
            plan_model: "deepseek/deepseek-v4.1-plan",
            agent: "reviewer",
          })}
        />
      </RuntimeTestProvider>,
    );
    const modelChip = screen.getByRole("button", { name: "Model deepseek/deepseek-v4.1" });
    expect(modelChip).toHaveTextContent("deepseek/deepseek-v4.1");
    expect(modelChip).not.toHaveTextContent(/Model /);
    expect(modelChip).toHaveAttribute(
      "title",
      "Model: deepseek/deepseek-v4.1 (click to choose)",
    );
    const planChip = screen.getByRole("button", { name: "Plan model deepseek/deepseek-v4.1-plan" });
    expect(planChip).toHaveAttribute(
      "title",
      "Plan model: deepseek/deepseek-v4.1-plan (click to change)",
    );
    expect(planChip).toHaveTextContent("deepseek/deepseek-v4.1-plan");
    expect(planChip).not.toHaveTextContent(/Plan model/);
    const agentChip = screen.getByRole("button", { name: "Agent reviewer" });
    expect(agentChip).toHaveTextContent("reviewer");
    expect(agentChip).not.toHaveTextContent(/Agent/);
    expect(agentChip).toHaveAttribute("title", "Agent: reviewer (click to change)");
    const interruptChip = screen.getByRole("button", { name: "Interrupt policy always" });
    expect(interruptChip).toHaveTextContent("always");
    expect(interruptChip).not.toHaveTextContent(/Interrupt/);
    expect(interruptChip).toHaveAttribute("title", "Interrupt policy: always (click to change)");

    fireEvent.click(screen.getByTitle("Session activity"));
    expect(openPanel).not.toHaveBeenCalled();

    fireEvent.click(modelChip);
    fireEvent.click(planChip);
    fireEvent.click(agentChip);
    fireEvent.click(interruptChip);
    expect(openPanel.mock.calls).toEqual([
      ["picker", { mode: "models", sessionId: "s1" }],
      ["picker", { mode: "plan-models", sessionId: "s1" }],
      ["picker", { mode: "agents", sessionId: "s1" }],
      ["picker", { mode: "interrupt", sessionId: "s1" }],
    ]);
    // All four are native buttons (Enter/Space activation) and focusable.
    for (const chip of [modelChip, planChip, agentChip, interruptChip]) {
      expect(chip.tagName).toBe("BUTTON");
      expect(chip).toHaveAttribute("type", "button");
    }
  });

  it("updates every inline control when the session or SSE state changes and keeps the branch chip", () => {
    const runtime = makeRuntime({
      state: { ...initialAppState(), config: { version: "0.9", layouts: { enabled: ["grid"], default: "grid" }, default_model: "openai/gpt-5.2", images: { max_prompt_images: 2, max_image_bytes: 100 }, features: {} } },
    });
    const { rerender } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            model: "openai/gpt-5",
            plan_model: "anthropic/claude-sonnet-4-5",
            agent: "reviewer",
            interrupt: "never",
            worktree: "feat/bottom-bar",
          })}
        />
      </RuntimeTestProvider>,
    );
    const modelChip = screen.getByRole("button", { name: "Model openai/gpt-5" });
    expect(modelChip).toHaveTextContent("openai/gpt-5");
    expect(modelChip).not.toHaveTextContent(/Model /);
    expect(modelChip).toHaveAttribute("title", "Model: openai/gpt-5 (click to choose)");
    expect(screen.getByRole("button", { name: "Plan model anthropic/claude-sonnet-4-5" })).toHaveTextContent(
      "anthropic/claude-sonnet-4-5",
    );
    expect(screen.getByRole("button", { name: "Agent reviewer" })).toHaveTextContent("reviewer");
    expect(screen.getByRole("button", { name: "Interrupt policy never" })).toHaveTextContent("never");
    // The worktree chip keeps its own "branch" label; model/interrupt labels are gone.
    const labels = Array.from(document.querySelectorAll(".composer-chip-label")).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["branch"]);
    expect(screen.getByLabelText("Worktree branch feat/bottom-bar")).toHaveTextContent(
      "feat/bottom-bar",
    );
    // Long ids stay in the tooltip while the visible text truncates to the short name.
    expect(modelChip).toHaveAttribute("title", "Model: openai/gpt-5 (click to choose)");

    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            model: "anthropic/claude-sonnet-4",
            plan_model: null,
            agent: null,
            interrupt: "focused",
            worktree: null,
          })}
        />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("button", { name: "Model anthropic/claude-sonnet-4" })).toHaveTextContent(
      "anthropic/claude-sonnet-4",
    );
    // Unpinned plan model falls back to the effective daemon default/current model.
    expect(screen.getByRole("button", { name: "Plan model anthropic/claude-sonnet-4" })).toHaveTextContent(
      "anthropic/claude-sonnet-4",
    );
    expect(screen.getByRole("button", { name: "Agent default" })).toHaveTextContent("default");
    expect(screen.getByRole("button", { name: "Interrupt policy focused" })).toHaveTextContent(
      "focused",
    );
    expect(document.querySelectorAll(".composer-chip-label")).toHaveLength(0);
    expect(screen.queryByLabelText(/Worktree branch/)).toBeNull();
    // Switching sessions re-renders with the other session's values.
    rerender(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            id: "s2",
            model: "deepseek/deepseek-v4.1",
            plan_model: "deepseek/deepseek-v4.1-plan",
            agent: "explore",
            interrupt: "always",
          })}
        />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("button", { name: "Model deepseek/deepseek-v4.1" })).toHaveTextContent(
      "deepseek/deepseek-v4.1",
    );
    expect(screen.getByRole("button", { name: "Plan model deepseek/deepseek-v4.1-plan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agent explore" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Interrupt policy always" })).toHaveTextContent(
      "always",
    );
  });

  it("shows full model names for the model and plan chips and labels the agent chip explicitly", () => {
    const runtime = makeRuntime({ state: initialAppState() });
    const longModel = "deepseek/deepseek-v4.1-flash";
    const longPlan = "anthropic/claude-sonnet-4-5-20250929";
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            model: longModel,
            plan_model: longPlan,
            agent: null,
            interrupt: "focused",
          })}
        />
      </RuntimeTestProvider>,
    );
    const modelChip = screen.getByRole("button", { name: `Model ${longModel}` });
    expect(modelChip).toHaveTextContent(longModel);
    expect(modelChip).toHaveClass("composer-chip-model");
    const planChip = screen.getByRole("button", { name: `Plan model ${longPlan}` });
    expect(planChip).toHaveTextContent(longPlan);
    expect(planChip).not.toHaveTextContent(/Plan model/);
    expect(planChip).toHaveClass("composer-chip-model");
    // The bare "default" chip was ambiguous: it now names the setting it shows.
    const agentChip = screen.getByRole("button", { name: "Agent default" });
    expect(agentChip).toHaveTextContent("default");
    expect(agentChip).toHaveAttribute("title", "Agent: default (built-in) (click to change)");
  });

  it("shows every status inline without ellipsis or overflow menus and wraps on narrow screens", () => {
    const runtime = makeRuntime({ state: initialAppState() });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer
          session={withModel({
            model: "deepseek/deepseek-v4.1",
            plan_model: "anthropic/claude-sonnet-4-5",
            agent: "architect",
            interrupt: "focused",
            status: "running",
          })}
        />
      </RuntimeTestProvider>,
    );
    const bar = document.querySelector(".composer-bar")!;
    expect(bar).not.toBeNull();
    // No overflow/more menu or ellipsis affordance inside the status bar.
    expect(bar.querySelector("details, .composer-more")).toBeNull();
    for (const button of Array.from(bar.querySelectorAll("button"))) {
      expect(button.textContent ?? "").not.toMatch(/\.\.\.|…/);
      expect(button.getAttribute("aria-label") ?? "").not.toMatch(/more|\.\.\.|…/i);
      expect(button.getAttribute("title") ?? "").not.toMatch(/more model|more options/i);
    }
    // All four key fields are visible inline without opening anything.
    const modelChip = screen.getByRole("button", { name: "Model deepseek/deepseek-v4.1" });
    const planChip = screen.getByRole("button", { name: "Plan model anthropic/claude-sonnet-4-5" });
    const agentChip = screen.getByRole("button", { name: "Agent architect" });
    const interruptChip = screen.getByRole("button", { name: "Interrupt policy focused" });
    expect(modelChip).toBeVisible();
    expect(planChip).toBeVisible();
    expect(agentChip).toBeVisible();
    expect(interruptChip).toBeVisible();
    expect(modelChip).toHaveTextContent("deepseek/deepseek-v4.1");
    expect(modelChip).not.toHaveTextContent(/Model /);
    expect(planChip).toHaveTextContent("anthropic/claude-sonnet-4-5");
    expect(planChip).not.toHaveTextContent(/Plan model/);
    expect(agentChip).toHaveTextContent("architect");
    expect(agentChip).not.toHaveTextContent(/Agent/);
    expect(interruptChip).toHaveTextContent("focused");
    expect(interruptChip).not.toHaveTextContent("running");
    expect(screen.getByTitle("Session activity")).toHaveTextContent("running");
    expect(interruptChip).not.toHaveTextContent(/Interrupt/);

    // Narrow screens wrap chips instead of truncating with an ellipsis or hiding them.
    let css = "";
    for (const base of [process.cwd(), resolve(process.cwd(), "web")]) {
      try {
        css = readFileSync(resolve(base, "src/styles/layout.css"), "utf8");
        break;
      } catch {
        // try the next candidate root
      }
    }
    expect(css).not.toBe("");
    expect(css).toMatch(/\.composer-bar\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.composer-tools[^{]*\{[^}]*flex-wrap:\s*wrap/);
    const chipBlock = css.match(/\.composer-chip\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(chipBlock).toMatch(/white-space:\s*normal/);
    expect(chipBlock).toMatch(/overflow-wrap:\s*anywhere/);
    expect(chipBlock).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(chipBlock).not.toMatch(/white-space:\s*nowrap/);
  });
});

describe("Composer double Escape recalls the last queued prompt", () => {
  function queuedRuntime(queued: string[]) {
    const base = initialAppState();
    const s = session();
    const recallQueued = vi.fn(async () => null);
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [s],
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        activeCwd: "/repo",
        transcripts: { s1: { ...emptyTranscript(s), loaded: true, queued } },
      } as never,
      recallQueued: recallQueued as never,
      rpc: vi.fn(async (method: string) => {
        if (method === "draft.get") return { text: "" };
        if (method === "draft.set") return { text: "" };
        if (method === "session.input_history") return { events: [] };
        return {};
      }) as never,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={s} />
      </RuntimeTestProvider>,
    );
    return { recallQueued, runtime };
  }

  it("recalls the newest queued prompt only when Escape is pressed twice within 500ms", () => {
    const now = vi.spyOn(Date, "now");
    const { recallQueued } = queuedRuntime(["first", "second"]);
    const input = screen.getByLabelText("Message input");

    now.mockReturnValue(1000);
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(recallQueued).not.toHaveBeenCalled();

    now.mockReturnValue(1400);
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(recallQueued).toHaveBeenCalledTimes(1);
    expect(recallQueued).toHaveBeenCalledWith("s1");
  });

  it("does not recall when the second Escape arrives after the 500ms window", () => {
    const now = vi.spyOn(Date, "now");
    const { recallQueued } = queuedRuntime(["first", "second"]);
    const input = screen.getByLabelText("Message input");

    now.mockReturnValue(1000);
    fireEvent.keyDown(input, { key: "Escape" });
    now.mockReturnValue(1501);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(recallQueued).not.toHaveBeenCalled();
  });

  it("leaves a single Escape and composing keystrokes alone, and ignores empty queues", () => {
    const now = vi.spyOn(Date, "now");
    const { recallQueued } = queuedRuntime(["first"]);
    const input = screen.getByLabelText("Message input");

    now.mockReturnValue(2000);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(recallQueued).not.toHaveBeenCalled();

    now.mockReturnValue(2100);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    now.mockReturnValue(2200);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(recallQueued).not.toHaveBeenCalled();

    // The composing Escape happened within 500ms of the earlier one; it must
    // not have armed recall either, so another plain Escape alone still waits.
    now.mockReturnValue(2300);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(recallQueued).not.toHaveBeenCalled();
  });

  it("closes the slash menu first instead of recalling on Escape", () => {
    const now = vi.spyOn(Date, "now");
    const { recallQueued } = queuedRuntime(["first", "second"]);
    const input = screen.getByLabelText("Message input");
    fireEvent.change(input, { target: { value: "/" } });
    expect(
      screen.getByRole("listbox", { name: "Slash command suggestions" }),
    ).toBeInTheDocument();

    now.mockReturnValue(3000);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.queryByRole("listbox", { name: "Slash command suggestions" }),
    ).toBeNull();
    expect(recallQueued).not.toHaveBeenCalled();

    // The Escape that closed the menu did not arm the double-Escape timer.
    now.mockReturnValue(3100);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(recallQueued).not.toHaveBeenCalled();
  });
});
