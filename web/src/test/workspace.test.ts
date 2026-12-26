import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedWorkspace } from "../api/web";
import type { Action, AppState } from "../state/store";
import { initialAppState } from "../state/store";
import { WorkspaceSaver } from "../state/workspace";

function stateWith(workspace: Partial<AppState["workspaces"][string]> = {}): AppState {
  const base = initialAppState();
  return {
    ...base,
    auth: "authenticated",
    workspaces: {
      "/repo": {
        sessions: ["s1", "s2"],
        focused: "s1",
        layout: "grid",
        loaded: true,
        dirty: true,
        ...workspace,
      },
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("WorkspaceSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces per workspace and collapses an empty pane list", async () => {
    const save = vi.fn(async (cwd: string, workspace: SharedWorkspace) => ({
      ...workspace,
      sessions: [...workspace.sessions],
    }));
    const state = { current: stateWith({ sessions: ["s1", "s2"] }) };
    const saved: SharedWorkspace[] = [];
    save.mockImplementation(async (_cwd, workspace) => {
      saved.push(workspace);
      return workspace;
    });
    const actions: Action[] = [];
    const saver = new WorkspaceSaver({
      save,
      getState: () => state.current,
      dispatch: (action) => actions.push(action),
      delayMs: 100,
    });

    saver.schedule("/repo");
    saver.schedule("/repo");
    await vi.advanceTimersByTimeAsync(99);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saved[0]).toEqual({ sessions: ["s1", "s2"], focused: "s1", layout: "grid" });
    expect(actions.at(-1)).toEqual({
      type: "workspace/markSaved",
      cwd: "/repo",
      workspace: saved[0],
    });

    state.current = stateWith({ sessions: [], focused: "s1", dirty: true });
    await saver.flush("/repo");
    expect(saved.at(-1)).toEqual({ sessions: [], focused: null, layout: "grid" });
    saver.dispose();
  });

  it("schedules another save when the workspace changes while a save is in flight", async () => {
    const first = deferred<SharedWorkspace>();
    const save = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async (_cwd: string, workspace: SharedWorkspace) => workspace);
    const state = { current: stateWith() };
    const actions: Action[] = [];
    const saver = new WorkspaceSaver({
      save,
      getState: () => state.current,
      dispatch: (action) => actions.push(action),
      delayMs: 50,
    });
    const savePromise = saver.flush("/repo");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toEqual({ sessions: ["s1", "s2"], focused: "s1", layout: "grid" });

    // User changes focus while the first workspace.set is still in flight.
    state.current = stateWith({ focused: "s2", dirty: true });
    first.resolve({ sessions: ["s1", "s2"], focused: "s1", layout: "grid" });
    await savePromise;
    // The stale response must not clear the dirty flag; a new save is queued.
    expect(actions.some((action) => action.type === "workspace/markSaved")).toBe(false);

    await vi.advanceTimersByTimeAsync(50);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][1]).toEqual({ sessions: ["s1", "s2"], focused: "s2", layout: "grid" });
    expect(actions.at(-1)).toMatchObject({
      type: "workspace/markSaved",
      cwd: "/repo",
      workspace: { focused: "s2" },
    });
    saver.dispose();
  });

  it("retries a failed save while the workspace is still dirty", async () => {
    const save = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ sessions: ["s1", "s2"], focused: "s1", layout: "grid" });
    const state = { current: stateWith() };
    const errors: unknown[] = [];
    const actions: Action[] = [];
    const saver = new WorkspaceSaver({
      save,
      getState: () => state.current,
      dispatch: (action) => actions.push(action),
      onError: (error) => errors.push(error),
      delayMs: 30,
    });
    await saver.flush("/repo");
    expect(errors).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30);
    expect(save).toHaveBeenCalledTimes(2);
    expect(actions.at(-1)).toMatchObject({ type: "workspace/markSaved" });
    saver.dispose();
  });

  it("stops retrying when shouldRetry rejects an error such as 401", async () => {
    const save = vi.fn().mockRejectedValue(new Error("unauthorized"));
    const state = { current: stateWith() };
    const errors: unknown[] = [];
    const actions: Action[] = [];
    const saver = new WorkspaceSaver({
      save,
      getState: () => state.current,
      dispatch: (action) => actions.push(action),
      onError: (error) => errors.push(error),
      shouldRetry: () => false,
      delayMs: 25,
    });
    await saver.flush("/repo");
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(1);
    saver.dispose();
  });

  it("does not save when the workspace is clean, unloaded or signed out", async () => {
    const save = vi.fn();
    const actions: Action[] = [];
    const states = [
      stateWith({ dirty: false }),
      stateWith({ loaded: false }),
      { ...stateWith(), auth: "unauthenticated" as const },
    ];
    for (const current of states) {
      const saver = new WorkspaceSaver({
        save,
        getState: () => current,
        dispatch: (action) => actions.push(action),
      });
      await saver.flush("/repo");
      saver.dispose();
    }
    expect(save).not.toHaveBeenCalled();
    expect(actions).toEqual([]);
  });
});
