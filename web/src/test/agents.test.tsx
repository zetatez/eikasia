import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { PickerPanel } from "../features/PickerPanel";
import { agentItems } from "../features/pickerModel";
import { initialAppState } from "../state/store";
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

function stateWith(sessions: Session[]) {
  const base = initialAppState();
  return {
    ...base,
    sessions,
    workspaces: {
      "/repo": {
        sessions: sessions.map((item) => item.id),
        focused: sessions[0]?.id ?? null,
        layout: "single",
        loaded: true,
        dirty: false,
      },
    },
    activeCwd: "/repo",
  };
}

const AGENTS = [
  { name: "architect", description: "designs", role: "primary", builtin: true },
  { name: "reviewer", description: "reviews", role: "both", builtin: false },
  { name: "sub-only", description: "sub", role: "subagent", builtin: false },
];

function renderAgents(agent: string | null, rpc: ReturnType<typeof vi.fn> = vi.fn(async () => ({}))) {
  const state = stateWith([session("s1", { agent: agent as Session["agent"] })]);
  const dispatch = vi.fn();
  const closePanel = vi.fn();
  const runtime = makeRuntime({ state, dispatch, closePanel, rpc: rpc as never });
  render(
    <RuntimeTestProvider runtime={runtime}>
      <PickerPanel context={{ mode: "agents", sessionId: "s1" }} />
    </RuntimeTestProvider>,
  );
  return { dispatch, closePanel, rpc };
}

const filterInput = () => screen.getByLabelText("Filter picker");

describe("agents picker default option", () => {
  it("lists a default (built-in) row first and filters non-primary agents", () => {
    const rows = agentItems(AGENTS as never);
    expect(rows.map((row) => row.value)).toEqual(["@default", "architect", "reviewer"]);
    expect(rows[0].label).toBe("default (built-in)");
    expect(rows[0].detail).toMatch(/built-in/);
  });

  it("highlights the current agent when one is set and default when none is", async () => {
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "agent.list") return { agents: AGENTS };
      return {};
    });
    renderAgents("architect", rpc);
    const current = await screen.findByRole("option", { selected: true });
    expect(current).toHaveTextContent("architect");
    expect(screen.getByRole("option", { name: /default \(built-in\)/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("highlights default when the session has no agent", async () => {
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "agent.list") return { agents: AGENTS };
      return {};
    });
    renderAgents(null, rpc);
    const current = await screen.findByRole("option", { selected: true });
    expect(current).toHaveTextContent("default (built-in)");
  });

  it("clears the agent back to default and calls session.agent with null", async () => {
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "agent.list") return { agents: AGENTS };
      if (method === "session.agent") {
        return { session: session("s1", { agent: null }) };
      }
      return {};
    });
    const { dispatch, closePanel } = renderAgents("architect", rpc);
    await screen.findByRole("option", { name: /architect/ });
    fireEvent.keyDown(filterInput(), { key: "ArrowUp" });
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("session.agent", { session_id: "s1", agent: null }),
    );
    expect(closePanel).toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "session/upsert",
      session: expect.objectContaining({ id: "s1", agent: null }),
    });
  });

  it("can pick a concrete agent after default is highlighted", async () => {
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "agent.list") return { agents: AGENTS };
      if (method === "session.agent") return { session: session("s1", { agent: "reviewer" }) };
      return {};
    });
    renderAgents(null, rpc);
    await screen.findByRole("option", { name: /default \(built-in\)/ });
    fireEvent.keyDown(filterInput(), { key: "ArrowDown" });
    fireEvent.keyDown(filterInput(), { key: "ArrowDown" });
    fireEvent.keyDown(filterInput(), { key: "Enter" });
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("session.agent", { session_id: "s1", agent: "reviewer" }),
    );
  });

  it("finds the default row through the filter and clicks it with the mouse", async () => {
    const rpc = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "agent.list") return { agents: AGENTS };
      if (method === "session.agent") return { session: session("s1", { agent: null }) };
      return {};
    });
    renderAgents("architect", rpc);
    await screen.findByRole("option", { name: /architect/ });
    fireEvent.change(filterInput(), { target: { value: "built-in" } });
    const row = await screen.findByRole("option", { name: /default \(built-in\)/ });
    fireEvent.click(row);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("session.agent", { session_id: "s1", agent: null }),
    );
  });
});
