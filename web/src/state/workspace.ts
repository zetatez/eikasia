import type { SharedWorkspace } from "../api/web";
import type { Action, AppState, WorkspaceState } from "./store";

export interface WorkspaceSaverOptions {
  save: (cwd: string, workspace: SharedWorkspace) => Promise<SharedWorkspace>;
  getState: () => AppState;
  dispatch: (action: Action) => void;
  delayMs?: number;
  /** Return false to stop automatic retries (for example after a 401). */
  shouldRetry?: (error: unknown) => boolean;
  onError?: (error: unknown) => void;
}

/**
 * Debounced, per-workspace persistence through `workspace.set`. Each save
 * snapshots the latest state; if the user changed something while the RPC was
 * in flight the response is ignored and another save is scheduled instead.
 */
export class WorkspaceSaver {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pending = new Set<string>();
  private readonly options: WorkspaceSaverOptions;
  private readonly delayMs: number;
  private disposed = false;

  constructor(options: WorkspaceSaverOptions) {
    this.options = options;
    this.delayMs = options.delayMs ?? 450;
  }

  schedule(cwd: string): void {
    if (this.disposed) return;
    if (this.timers.has(cwd)) return;
    const timer = setTimeout(() => {
      this.timers.delete(cwd);
      void this.flush(cwd);
    }, this.delayMs);
    this.timers.set(cwd, timer);
  }

  async flush(cwd: string): Promise<void> {
    if (this.disposed) return;
    const timer = this.timers.get(cwd);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(cwd);
    }
    if (this.pending.has(cwd)) return;
    const state = this.options.getState();
    if (state.auth !== "authenticated") return;
    const current = state.workspaces[cwd];
    if (!current || !current.loaded || !current.dirty) return;
    const snapshot: SharedWorkspace = {
      sessions: [...current.sessions],
      focused: current.focused,
      layout: current.layout,
    };
    if (snapshot.sessions.length === 0) {
      // The server clears the record for an empty session list.
      snapshot.focused = null;
    }
    this.pending.add(cwd);
    try {
      const saved = await this.options.save(cwd, snapshot);
      const latest = this.options.getState();
      if (this.disposed || latest.auth !== "authenticated") return;
      const latestWorkspace = latest.workspaces[cwd];
      if (latestWorkspace && sameSnapshot(latestWorkspace, snapshot)) {
        this.options.dispatch({ type: "workspace/markSaved", cwd, workspace: saved });
      } else if (latestWorkspace?.dirty) {
        this.schedule(cwd);
      }
    } catch (error) {
      this.options.onError?.(error);
      // Retry once on the next tick if the workspace is still dirty.
      const retry = this.options.shouldRetry?.(error) ?? true;
      if (
        retry &&
        !this.disposed &&
        this.options.getState().workspaces[cwd]?.dirty
      ) {
        this.schedule(cwd);
      }
    } finally {
      this.pending.delete(cwd);
    }
  }

  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll();
  }
}

export function sameSnapshot(workspace: WorkspaceState, snapshot: SharedWorkspace): boolean {
  return (
    workspace.focused === snapshot.focused &&
    (workspace.layout ?? null) === (snapshot.layout ?? null) &&
    workspace.sessions.length === snapshot.sessions.length &&
    workspace.sessions.every((id, index) => id === snapshot.sessions[index])
  );
}
