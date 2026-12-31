import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { SessionPane } from "../panes/Pane";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "s1",
    name: "coordinator · eikasia",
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

function paneState(row: Session) {
  const base = initialAppState();
  return {
    ...base,
    sessions: [row],
    workspaces: {
      "/repo": { sessions: [row.id], focused: row.id, layout: "grid", loaded: true, dirty: false },
    },
    activeCwd: "/repo",
  } as never;
}

const layoutCss = readFileSync(resolve(__dirname, "../styles/layout.css"), "utf8");
const tokensCss = readFileSync(resolve(__dirname, "../styles/tokens.css"), "utf8");

describe("pane header", () => {
  it("keeps title, status, details and close semantics on a compact header", () => {
    const row = session();
    const removePane = vi.fn();
    const openPanel = vi.fn();
    const onFocus = vi.fn();
    const runtime = makeRuntime({
      state: paneState(row),
      removePane,
      openPanel,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionPane session={row} focused onFocus={onFocus} />
      </RuntimeTestProvider>,
    );

    const head = container.querySelector(".pane-head") as HTMLElement;
    expect(head).not.toBeNull();
    const title = head.querySelector(".pane-title h2") as HTMLElement;
    expect(title).toHaveTextContent("coordinator · eikasia");
    expect(title).toHaveAttribute("title", "coordinator · eikasia\n/repo");
    expect(head.querySelector(".status-dot")).not.toBeNull();
    expect(head.querySelector(".pane-running-spin")).toBeNull();

    const details = screen.getByRole("button", { name: "Thread details" });
    const close = screen.getByRole("button", { name: "Close coordinator · eikasia" });
    expect(details.closest(".pane-head-actions")).toBe(head.querySelector(".pane-head-actions"));
    expect(close.closest(".pane-head-actions")).toBe(head.querySelector(".pane-head-actions"));

    fireEvent.click(details);
    expect(openPanel).toHaveBeenCalledWith("details", { sessionId: "s1" });
    expect(removePane).not.toHaveBeenCalled();

    fireEvent.click(close);
    expect(removePane).toHaveBeenCalledWith("s1");
    expect(openPanel).toHaveBeenCalledTimes(1);
  });

  it("marks running panes with the spinner and supports compact header mode", () => {
    const row = session({ name: "worker~4", status: "running" });
    const runtime = makeRuntime({ state: paneState(row) });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionPane session={row} focused onFocus={vi.fn()} compactHeader />
      </RuntimeTestProvider>,
    );
    const head = container.querySelector(".pane-head")!;
    expect(head).toHaveClass("compact");
    expect(head.querySelector('.pane-running-spin[aria-label="Running"]')).not.toBeNull();
    expect(head.querySelector(".status-pill")).toBeNull();
  });

  it("renders long titles on one line with ellipsis and a full title tooltip", () => {
    const name = "A very long coordinator session title that should never wrap the header";
    const row = session({ name });
    const runtime = makeRuntime({ state: paneState(row) });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <SessionPane session={row} focused onFocus={vi.fn()} />
      </RuntimeTestProvider>,
    );
    const title = container.querySelector(".pane-title h2") as HTMLElement;
    expect(title).toHaveTextContent(name);
    expect(title).toHaveAttribute("title", `${name}\n/repo`);
    expect(layoutCss).toMatch(/\.pane-title h2\s*\{[^}]*white-space:\s*nowrap/);
    expect(layoutCss).toMatch(/\.pane-title h2\s*\{[^}]*overflow:\s*hidden/);
    expect(layoutCss).toMatch(/\.pane-title h2\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it("weakens the focused header to a neutral surface with a thin accent bar and compact height", () => {
    // Compact header heights: desktop 28px / compact 24px; touch breakpoint keeps larger targets.
    expect(layoutCss).toMatch(/\.pane-head\s*\{[^}]*min-height:\s*28px/);
    expect(layoutCss).toMatch(/\.pane-head\.compact\s*\{[^}]*min-height:\s*24px/);
    expect(layoutCss).toMatch(/\.pane-head\s*\{[^}]*padding:\s*2px 6px 2px 8px/);
    expect(layoutCss).toMatch(/@media \(max-width: 719px\)[\s\S]*?\.pane-head\s*\{\s*min-height:\s*36px/);

    // Focus indicator is a restrained inset accent bar, not a full accent-tinted strip.
    const focusedHead = layoutCss.match(/\.pane-session\.focused \.pane-head\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(focusedHead).toMatch(/background:\s*var\(--bg-elev\)/);
    expect(focusedHead).not.toMatch(/color-mix|--accent-bg/);
    expect(focusedHead).toMatch(/box-shadow:\s*inset 2px 0 0 var\(--accent\)/);

    // Quiet title hierarchy, no persistent underline; focused title only brightens.
    expect(layoutCss).toMatch(/\.pane-title h2\s*\{[^}]*color:\s*var\(--text-2\)/);
    expect(layoutCss).toMatch(/\.pane-title h2\s*\{[^}]*font-size:\s*var\(--font-sm\)/);
    expect(layoutCss).toMatch(/\.pane-session\.focused \.pane-title h2\s*\{[^}]*text-decoration:\s*none/);
    expect(layoutCss).toMatch(/\.pane-session\.focused \.pane-title h2\s*\{[^}]*color:\s*var\(--text\)/);

    // Header actions stay muted at rest, brighten on hover, and keep a visible focus ring.
    expect(layoutCss).toMatch(/\.pane-head-actions \.icon-button\.tiny\s*\{[^}]*color:\s*var\(--muted\)/);
    expect(layoutCss).toMatch(/\.pane-head-actions \.icon-button\.tiny\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.pane-head-actions \.icon-button\.tiny:hover[^{]*\{[^}]*color:\s*var\(--text\)/);
    expect(layoutCss).toMatch(/\.pane-head-actions \.icon-button\.tiny:hover[^{]*\{[^}]*background:\s*var\(--bg-hover\)/);
    expect(layoutCss).toMatch(/\.pane-head-actions \.icon-button\.tiny:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);

    // Existing theme tokens supply all surfaces used by the header.
    for (const theme of ["dark", "light", "oled"]) {
      const block = tokensCss.match(new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`))?.[1] ?? "";
      for (const token of ["--bg-elev", "--bg-hover", "--text", "--text-2", "--muted", "--accent", "--border"]) {
        expect(block, `${theme} missing ${token}`).toContain(`${token}:`);
      }
    }
  });
});
