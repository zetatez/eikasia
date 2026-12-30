import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { emptyTranscript, initialAppState } from "../state/store";
import { SearchPanel } from "../features/SearchPanel";
import { Panel } from "../components/Panel";
import { ApprovalCard } from "../transcript/ApprovalCard";
import type { PendingApproval } from "../api/web";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(id = "s1"): Session {
  return {
    id,
    name: "Accessible thread",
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
  } as Session;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Accessibility", () => {
  it("Panel exposes a labelled modal dialog and closes from its close button", () => {
    const onClose = vi.fn();
    render(
      <Panel title="Search transcript" onClose={onClose}>
        <p>body</p>
      </Panel>,
    );
    const dialog = screen.getByRole("dialog", { name: "Search transcript" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ApprovalCard hunk checkboxes carry numbered accessible names", () => {
    const runtime = makeRuntime();
    const approval: PendingApproval = {
      approval_id: "p1",
      patch_id: "p1",
      kind: "patch",
      tool: "write",
      summary: "Change two files",
      hunks: [
        { index: 0, header: "@@ -1 +1 @@", lines: ["-a", "+b"], path: "a.rs" },
        { index: 1, header: "@@ -2 +2 @@", lines: ["-c", "+d"], path: "b.rs" },
      ],
    };
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ApprovalCard approval={approval} sessionId="s1" />
      </RuntimeTestProvider>,
    );
    expect(screen.getByRole("region", { name: "Pending approval" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Hunk 1" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Hunk 2" })).toBeInTheDocument();
  });

  it("SearchPanel jump uses smooth scroll even when prefers-reduced-motion is set (gap)", () => {
    // Documented gap: scrollIntoView is called with behavior: "smooth" and does
    // not consult matchMedia("(prefers-reduced-motion: reduce)"). The CSS rule
    // only sets `scroll-behavior: auto !important`, which an explicit JS
    // behavior option overrides. This test pins the current behavior; fixing
    // it belongs in SearchPanel/DetailsPanel/PickerPanel, not here.
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const row = session();
    const base = initialAppState();
    const runtime = makeRuntime({
      state: {
        ...base,
        activeCwd: "/repo",
        sessions: [row],
        workspaces: {
          "/repo": { sessions: ["s1"], focused: "s1", layout: "grid", loaded: true, dirty: false },
        },
        transcripts: {
          s1: {
            ...emptyTranscript(row),
            loaded: true,
            events: [
              {
                session_id: "s1",
                seq: 1,
                ts: 1,
                kind: "user_message",
                payload: { text: "needle here" },
              },
            ],
          },
        },
      } as never,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <div id="event-1" />
        <SearchPanel context={{ sessionId: "s1" }} />
      </RuntimeTestProvider>,
    );
    fireEvent.change(screen.getByPlaceholderText(/Search messages/), {
      target: { value: "needle" },
    });
    fireEvent.click(screen.getByRole("button", { name: /needle here/ }));
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(scrollIntoView).toHaveBeenCalledWith(
          expect.objectContaining({ behavior: "smooth" }),
        );
        window.matchMedia = originalMatchMedia;
        resolve();
      }, 150);
    });
  });
});
