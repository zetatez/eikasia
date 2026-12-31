import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { SessionRail } from "../panes/SessionRail";
import { sessionStatus } from "../panes/status";
import {
  RuntimeActionsContext,
  RuntimeContext,
  RuntimeStoreContext,
  createRuntimeStore,
} from "../state/runtime";
import { initialAppState, reducer } from "../state/store";
import { makeRuntime } from "./helpers";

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

function railState(sessions: Session[]) {
  const base = initialAppState();
  return {
    ...base,
    sessions,
    workspaces: {
      "/repo": { sessions: sessions.map((s) => s.id), focused: "s1", layout: "grid", loaded: true, dirty: false },
    },
    activeCwd: "/repo",
    ui: { ...base.ui, railOpen: true },
  };
}

function transcript(overrides: Record<string, unknown> = {}) {
  return {
    session: session(),
    events: [],
    hasMore: false,
    queued: [],
    goal: null,
    pendingApprovals: [],
    pendingInputs: [],
    streaming: { turnId: null, text: "", reasoning: "" },
    toolStatus: {},
    ...overrides,
  };
}

function readStyle(name: string): string {
  for (const base of [process.cwd(), resolve(process.cwd(), "web")]) {
    try {
      return readFileSync(resolve(base, "src/styles", name), "utf8");
    } catch {
      // try the next candidate root
    }
  }
  throw new Error(`cannot read ${name}`);
}

describe("sessionStatus mapping aligns with TUI session semantics", () => {
  it("maps running/awaiting states to busy tones", () => {
    expect(sessionStatus(session({ status: "running" }))).toMatchObject({
      tone: "accent",
      busy: true,
      statusText: "Running",
    });
    expect(sessionStatus(session({ status: "awaiting_approval" }))).toMatchObject({
      tone: "warn",
      busy: true,
      statusText: "Awaiting approval",
    });
    expect(sessionStatus(session({ status: "awaiting_input" }))).toMatchObject({
      tone: "accent",
      busy: true,
      statusText: "Awaiting input",
    });
    expect(
      sessionStatus(session({ status: "idle" }), transcript({ streaming: { turnId: "t1", text: "", reasoning: "" } })),
    ).toMatchObject({ tone: "accent", busy: true, statusText: "Running" });
    expect(
      sessionStatus(session({ status: "idle" }), transcript({ pendingInputs: [{ id: "i1" }] })),
    ).toMatchObject({ tone: "accent", busy: true, statusText: "Awaiting input" });
    expect(
      sessionStatus(session({ status: "idle" }), transcript({ pendingApprovals: [{ approval_id: "a1" }] })),
    ).toMatchObject({ tone: "warn", busy: true, statusText: "Awaiting approval" });
  });

  it("separates finished, error and paused states", () => {
    expect(sessionStatus(session({ status: "idle" }))).toMatchObject({
      tone: "ok",
      busy: false,
      statusText: "Finished",
    });
    expect(sessionStatus(session({ status: "error" }))).toMatchObject({
      tone: "error",
      busy: false,
      statusText: "Error",
    });
    expect(
      sessionStatus(session({ status: "idle" }), transcript({ error: "boom" })),
    ).toMatchObject({ tone: "error", statusText: "Error" });
    expect(sessionStatus(session({ status: "paused" }))).toMatchObject({
      tone: "neutral",
      busy: false,
      statusText: "Paused",
    });
  });
});

describe("SessionRail status dots", () => {
  it("renders distinct tone, shape and label for running, finished, error and waiting rows", () => {
    const rows = [
      session({ id: "s1", name: "Running thread", status: "running" }),
      session({ id: "s2", name: "Finished thread", status: "idle" }),
      session({ id: "s3", name: "Failed thread", status: "error" }),
      session({ id: "s4", name: "Waiting thread", status: "awaiting_approval" }),
      session({ id: "s5", name: "Paused thread", status: "paused" }),
    ];
    const runtime = makeRuntime({ state: railState(rows) });
    const { container } = render(
      <RuntimeContext.Provider value={runtime}>
        <RuntimeStoreContext.Provider value={createRuntimeStore(railState(rows))}>
          <RuntimeActionsContext.Provider value={runtime as never}>
            <SessionRail />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));

    const dot = (id: string) => {
      const row = [...container.querySelectorAll(".rail-session")].find((el) =>
        el.textContent?.includes(id),
      )!;
      return row.querySelector(".status-dot")!;
    };
    expect(dot("Running thread").className).toContain("tone-accent");
    expect(dot("Running thread").className).toContain("pulse");
    expect(dot("Running thread")).toHaveAttribute("data-status", "busy");
    expect(dot("Running thread")).toHaveAttribute("title", "Running");
    expect(dot("Running thread")).toHaveAttribute("aria-label", "Running session");
    expect(dot("Running thread").getAttribute("data-shape")).toBe("filled");

    expect(dot("Finished thread").className).toContain("tone-ok");
    expect(dot("Finished thread")).toHaveAttribute("data-status", "done");
    expect(dot("Finished thread")).toHaveAttribute("title", "Finished");
    expect(dot("Finished thread").getAttribute("data-shape")).toBe("hollow");

    expect(dot("Failed thread").className).toContain("tone-error");
    expect(dot("Failed thread")).toHaveAttribute("data-status", "error");
    expect(dot("Failed thread")).toHaveAttribute("title", "Error");
    expect(dot("Failed thread").getAttribute("data-shape")).toBe("filled");

    expect(dot("Waiting thread").className).toContain("tone-warn");
    expect(dot("Waiting thread")).toHaveAttribute("data-status", "busy");
    expect(dot("Waiting thread")).toHaveAttribute("title", "Awaiting approval");

    expect(dot("Paused thread").className).toContain("tone-neutral");
    expect(dot("Paused thread")).toHaveAttribute("data-status", "idle");
    expect(dot("Paused thread")).toHaveAttribute("title", "Paused");
  });

  it("updates the dot when the store receives session.updated transitions", () => {
    const initial = railState([session({ id: "s1", name: "Live thread", status: "running" })]);
    const store = createRuntimeStore(initial);
    const runtime = makeRuntime({ state: initial });
    const { container } = render(
      <RuntimeContext.Provider value={runtime}>
        <RuntimeStoreContext.Provider value={store}>
          <RuntimeActionsContext.Provider value={runtime as never}>
            <SessionRail />
          </RuntimeActionsContext.Provider>
        </RuntimeStoreContext.Provider>
      </RuntimeContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^repo/ }));
    const dot = () => container.querySelector(".rail-session .status-dot")!;
    expect(dot().className).toContain("tone-accent");

    act(() => {
      store.setState(
        reducer(store.getState(), {
          type: "session/upsert",
          session: session({ id: "s1", name: "Live thread", status: "idle" }),
        }),
      );
      store.notify();
    });
    expect(dot().className).toContain("tone-ok");
    expect(dot()).toHaveAttribute("data-status", "done");
    expect(dot()).toHaveAttribute("aria-label", "Finished session");

    act(() => {
      store.setState(
        reducer(store.getState(), {
          type: "session/upsert",
          session: session({ id: "s1", name: "Live thread", status: "error" }),
        }),
      );
      store.notify();
    });
    expect(dot().className).toContain("tone-error");
    expect(dot()).toHaveAttribute("data-status", "error");
    expect(dot()).toHaveAttribute("title", "Error");
  });

  it("uses theme tokens, not hardcoded colors, for dot states", () => {
    const base = readStyle("base.css");
    const layout = readStyle("layout.css");
    expect(base).toMatch(/\.status-dot\.tone-ok[^{]*\{[^}]*background:\s*var\(--ok\)/);
    expect(base).toMatch(/\.status-dot\.tone-accent[^{]*\{[^}]*background:\s*var\(--accent\)/);
    expect(base).toMatch(/\.status-dot\.tone-warn[^{]*\{[^}]*background:\s*var\(--warn\)/);
    expect(base).toMatch(/\.status-dot\.tone-error[^{]*\{[^}]*background:\s*var\(--error\)/);
    expect(base).toMatch(/\.status-dot\[data-shape="hollow"\][^{]*\{[^}]*border:\s*1\.5px solid var\(--ok\)/);
    expect(layout).toMatch(/\.rail-session-main \.status-dot\[data-status="error"\][^{]*\{[^}]*background:\s*var\(--error\)/);
    expect(layout).toMatch(/\.rail-session-main \.status-dot\[data-status="done"\][^{]*\{[^}]*border:\s*1\.5px solid var\(--ok\)/);
    expect(layout).not.toMatch(/\[data-status="busy"\][^{]*\{[^}]*background/);
    expect(layout).not.toMatch(/\.status-dot[^{]*\{[^}]*#[0-9a-f]{3,6}/i);
    // Running dots already pulse; ensure reduced motion disables pulse via the
    // global rule in base.css (not a second animation declaration).
    expect(base).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.001ms/);
  });
});
