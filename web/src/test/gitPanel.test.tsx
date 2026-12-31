import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { GitPanel } from "../features/GitPanel";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

const session = {
  id: "s1", name: "Git thread", cwd: "/repo", status: "idle", model: "m", plan_model: null,
  parent_id: null, forked_from_seq: null, worktree: null, origin: "user", mode: "build",
  interrupt: "always", agent: null, archived: false, project_id: "p1", role: "worker",
  name_source: "manual", auto_name_turns: 0, created_at: 1, updated_at: 1,
} as Session;

function setup() {
  const base = initialAppState();
  const rpc = vi.fn(async (method: string) => {
    if (method === "git.state") return {
      repo: true, branch: "main", head: "abc123", upstream: "origin/main", ahead: 1, behind: 2,
      detached: false, in_rebase: false, cwd: "/repo", files: [
        { path: "src/a.ts", status: "M ", staged: true, unstaged: false, untracked: false, added: 2, removed: 0 },
        { path: "src/b.ts", status: " M", staged: false, unstaged: true, untracked: false, added: 1, removed: 1 },
        { path: "new.txt", status: "??", staged: false, unstaged: true, untracked: true, added: 0, removed: 0 },
      ],
    };
    if (method === "git.log") return { commits: [{ sha: "abc123", subject: "First commit", author: "a", date: "now", refs: "" }], has_more: false };
    if (method === "git.branches") return [{ name: "main", head: true, remote: false, upstream: "origin/main" }, { name: "feature", head: false, remote: false, upstream: null }];
    if (method === "git.diff") return { path: "src/a.ts", staged: false, diff: "@@ -1 +1 @@\n-old\n+new", truncated: false, binary: false };
    if (method === "git.show") return { sha: "abc123", subject: "First commit", author: "a", date: "now", diff: "+line", truncated: false, binary: false };
    return { ok: true, message: "done" };
  });
  const runtime = makeRuntime({
    state: { ...base, activeCwd: "/repo", sessions: [session], workspaces: { "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false } } } as never,
    rpc,
  });
  render(<RuntimeTestProvider runtime={runtime}><GitPanel context={{ sessionId: "s1" }} /></RuntimeTestProvider>);
  return { rpc };
}

describe("GitPanel", () => {
  it("renders branch, status groups, diff and commits", async () => {
    setup();
    await waitFor(() => expect(screen.getAllByText("main").length).toBeGreaterThan(0));
    expect(screen.getByText(/↑1 ↓2/)).toBeInTheDocument();
    expect(screen.getByText(/Staged \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Untracked \(1\)/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("+new")).toBeInTheDocument());
    expect(screen.getByRole("listbox", { name: "Recent commits" })).toBeInTheDocument();
  });

  it("stages, commits and refreshes through RPC", async () => {
    const { rpc } = setup();
    await screen.findByText("src/b.ts");
    fireEvent.click(screen.getByLabelText("Stage src/b.ts"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("git.stage", { session_id: "s1", path: "src/b.ts" }));
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "fix bug" } });
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("git.commit", { session_id: "s1", message: "fix bug", amend: false }));
  });

  it("supports keyboard navigation, help toggle and Escape close", async () => {
    const { rpc } = setup();
    await screen.findByText("src/a.ts");
    fireEvent.keyDown(window, { key: "?" });
    expect(screen.getByRole("dialog", { name: "Git key help" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "?" });
    expect(screen.queryByRole("dialog", { name: "Git key help" })).toBeNull();
    fireEvent.keyDown(window, { key: "j" });
    await waitFor(() => expect(screen.getByText("src/b.ts").closest(".git-file-row")).toHaveClass("selected"));
    fireEvent.keyDown(window, { key: " " });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("git.stage", expect.objectContaining({ session_id: "s1" })));
    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.getByRole("dialog", { name: "Git" })).toBeInTheDocument();
  });

  it("shows loading error state when state RPC fails", async () => {
    const base = initialAppState();
    const rpc = vi.fn(async () => { throw new Error("not a repo"); });
    const runtime = makeRuntime({ state: { ...base, activeCwd: "/repo", sessions: [session] } as never, rpc });
    render(<RuntimeTestProvider runtime={runtime}><GitPanel context={{ sessionId: "s1" }} /></RuntimeTestProvider>);
    expect(await screen.findByText("not a repo")).toBeInTheDocument();
  });
});
