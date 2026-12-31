import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { emptyTranscript, initialAppState, reducer } from "../state/store";
import {
  RuntimeActionsContext,
  RuntimeContext,
  RuntimeStoreContext,
  createRuntimeStore,
} from "../state/runtime";
import { CoordinatorWorkers, deriveWorkers } from "../transcript/CoordinatorWorkers";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id: string, patch: Partial<Session> = {}): Session {
  return {
    id,
    name: id,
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
    ...patch,
  } as Session;
}

function stateWith(
  sessions: Session[],
  transcripts: Record<string, any> = {},
  openSessionIds: string[] = [],
) {
  const base = initialAppState();
  const rows = sessions.map((row) => ({
    ...emptyTranscript(row),
    loaded: true,
    ...(transcripts[row.id] ?? {}),
  }));
  return {
    ...base,
    activeCwd: "/repo",
    sessions,
    transcripts: Object.fromEntries(sessions.map((row, index) => [row.id, rows[index]])),
    workspaces: {
      "/repo": {
        sessions: openSessionIds,
        focused: openSessionIds[0] ?? null,
        layout: null,
        loaded: true,
        dirty: false,
      },
    },
  };
}

describe("CoordinatorWorkers", () => {
  it("shows only active, non-agent workers of the coordinator's project", () => {
    const workers = deriveWorkers(
      "p1",
      [
        session("c1", { role: "coordinator", status: "running" }),
        session("w-run", { status: "running" }),
        session("w-queue", { status: "idle" }),
        session("w-approval", { status: "awaiting_approval" }),
        session("w-idle", { status: "idle" }),
        session("w-agent", { status: "running", origin: "agent" }),
        session("w-other", { status: "running", project_id: "p2" }),
      ],
      {
        "w-queue": { queued: ["next"] },
        "w-approval": { pendingApprovals: [{ summary: "apply patch" }] },
      },
    );
    expect(workers.map((worker) => worker.id)).toEqual(["w-run", "w-queue", "w-approval"]);
    expect(workers[0].detail).toBe("thinking…");
    expect(workers[1].queued).toBe(1);
    expect(workers[2].attention).toBe(true);
    expect(workers[2].detail).toBe("awaiting approval: apply patch");
  });

  it("reflects worker transitions to completed/failed and hides the strip when none remain", () => {
    const running = session("w1", { status: "running" });
    expect(deriveWorkers("p1", [running], {})).toHaveLength(1);
    for (const status of ["idle", "error", "paused"] as const) {
      expect(deriveWorkers("p1", [{ ...running, status }], {})).toHaveLength(0);
    }
  });

  it("renders nothing for a non-coordinator session", () => {
    const runtime = makeRuntime({
      state: stateWith([session("w1", { status: "running" })]),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="w1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelector(".worker-strip")).toBeNull();
  });

  it("hides the strip when a coordinator has no active workers", () => {
    const runtime = makeRuntime({
      state: stateWith([
        session("c1", { role: "coordinator" }),
        session("w-idle", { status: "idle" }),
      ]),
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="c1" />
      </RuntimeTestProvider>,
    );
    expect(container.querySelector(".worker-strip")).toBeNull();
    expect(screen.queryByRole("region", { name: "Running sub-sessions" })).toBeNull();
  });

  it("shows only compact worker tiles without header, detail block or Open button", () => {
    const openSession = vi.fn(async () => undefined);
    const workerId = "11765dac-eebd-4135-a83a-43242a5d7df6";
    const workerEvents = [
      {
        seq: 1,
        ts: 1,
        kind: "assistant_message",
        payload: { text: "reviewing the patch" },
      },
    ];
    const runtime = makeRuntime({
      state: stateWith([
        session("c1", { role: "coordinator", status: "running" }),
        session(workerId, { name: "alpha", status: "running" }),
        session("worker-b", { name: "beta", status: "awaiting_input" }),
      ], { [workerId]: { events: workerEvents } }),
      openSession,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="c1" />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("region", { name: "Running sub-sessions" })).toBeInTheDocument();
    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.getByText("beta")).toBeInTheDocument();
    expect(container.querySelectorAll(".worker-tile")).toHaveLength(2);
    expect(screen.queryByText(/sub-sessions/i)).toBeNull();
    expect(screen.queryByText(/running/i)).toBeNull();
    expect(screen.queryByText(/show|hide/i)).toBeNull();
    expect(container.querySelector(".worker-strip-detail")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show details for alpha" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide details for alpha" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.queryByRole("button", { name: /details for/i })).toBeNull();
    expect(screen.queryByText(workerId)).toBeNull();
    expect(container.querySelector(".worker-detail-row")).toBeNull();
    expect(screen.queryByText("~1")).toBeNull();
    expect(screen.queryByText(/exec_command/)).toBeNull();
    expect(container.querySelectorAll(".worker-tile-detail")).toHaveLength(2);
    expect(container.querySelectorAll(".worker-tile-detail")[0]).toHaveTextContent(
      "reviewing the patch",
    );
    expect(container.querySelector(".worker-strip .badge")).toBeNull();

    const alpha = screen.getByRole("button", { name: "Open sub-session alpha" });
    expect(alpha).toHaveAttribute("aria-pressed", "false");
    expect(alpha).toHaveAttribute("title", `Open alpha (${workerId})`);
    fireEvent.click(alpha);
    expect(openSession).toHaveBeenCalledWith(workerId, { focus: true });
  });

  it("opens a closed worker tile and closes an already-open worker pane on toggle", () => {
    const openSession = vi.fn(async () => undefined);
    const removePane = vi.fn();
    const runtime = makeRuntime({
      state: stateWith(
        [
          session("c1", { role: "coordinator", status: "running" }),
          session("worker-a", { name: "alpha", status: "running" }),
          session("worker-b", { name: "beta", status: "awaiting_input" }),
        ],
        {},
        ["c1", "worker-b"],
      ),
      openSession,
      removePane,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <CoordinatorWorkers projectId="p1" />
      </RuntimeTestProvider>,
    );

    const alpha = screen.getByRole("button", { name: "Open sub-session alpha" });
    const beta = screen.getByRole("button", { name: "Close sub-session beta" });
    expect(alpha).toHaveAttribute("aria-pressed", "false");
    expect(beta).toHaveAttribute("aria-pressed", "true");
    expect(beta.closest(".worker-tile")).toHaveClass("worker-tile-open");
    expect(alpha.closest(".worker-tile")).not.toHaveClass("worker-tile-open");

    fireEvent.click(alpha);
    expect(openSession).toHaveBeenCalledWith("worker-a", { focus: true });
    expect(removePane).not.toHaveBeenCalled();

    fireEvent.click(beta);
    expect(removePane).toHaveBeenCalledWith("worker-b");
    expect(openSession).toHaveBeenCalledTimes(1);

    // Keyboard activation on the native button follows the same toggle path.
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "Enter" });
    expect(openSession).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(alpha, { key: "Enter", isComposing: true } as never);
    fireEvent.keyDown(alpha, { key: "a" });
    expect(openSession).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(alpha, { key: " " });
    expect(openSession).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(beta, { key: "Enter" });
    expect(removePane).toHaveBeenCalledTimes(2);
  });

  it("syncs tile toggle state from store workspace updates and reopens on the next click", () => {
    const openSession = vi.fn(async () => undefined);
    const initial = stateWith(
      [
        session("c1", { role: "coordinator", status: "running" }),
        session("worker-a", { name: "alpha", status: "running" }),
      ],
      {},
      ["c1"],
    );
    const store = createRuntimeStore(initial);
    const runtime = makeRuntime({ state: initial, openSession });
    render(
      <RuntimeContext.Provider value={runtime}>
        <RuntimeStoreContext.Provider value={store}>
          <RuntimeActionsContext.Provider value={runtime as never}>
            <CoordinatorWorkers projectId="p1" />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
    const tile = screen.getByRole("button", { name: "Open sub-session alpha" });
    expect(tile).toHaveAttribute("aria-pressed", "false");
    expect(tile.closest(".worker-tile")).not.toHaveClass("worker-tile-open");

    act(() => {
      store.setState(
        reducer(store.getState(), {
          type: "workspace/update",
          cwd: "/repo",
          patch: { sessions: ["c1", "worker-a"], focused: "worker-a", dirty: true },
        }),
      );
      store.notify();
    });
    const opened = screen.getByRole("button", { name: "Close sub-session alpha" });
    expect(opened).toHaveAttribute("aria-pressed", "true");
    expect(opened.closest(".worker-tile")).toHaveClass("worker-tile-open");
    expect(opened).toHaveAttribute("title", "Close alpha (worker-a)");

    fireEvent.click(opened);
    expect(openSession).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close sub-session alpha" })).toBeInTheDocument();
  });
});
