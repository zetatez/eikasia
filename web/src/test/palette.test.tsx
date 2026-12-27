import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../components/CommandPalette";
import { COMMAND_HEADER_MARK } from "../commands";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function openPalette(runtimeOverrides = {}) {
  const base = initialAppState();
  const runtime = makeRuntime({
    state: { ...base, ui: { ...base.ui, paletteOpen: true } },
    ...runtimeOverrides,
  });
  render(
    <RuntimeTestProvider runtime={runtime}>
      <CommandPalette />
    </RuntimeTestProvider>,
  );
  return screen.getByLabelText("Search commands");
}

describe("CommandPalette", () => {
  it("filters commands, supports keyboard selection and runs the chosen command", async () => {
    const openPanel = vi.fn();
    const input = openPalette({ openPanel });
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "help" } });
    expect(screen.getByRole("option", { name: /Help/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /New thread/ })).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(openPanel).toHaveBeenCalledWith("help"));
  });

  it("closes on Escape", () => {
    const base = initialAppState();
    const dispatch = vi.fn();
    const runtime = makeRuntime({
      state: { ...base, ui: { ...base.ui, paletteOpen: true } },
      dispatch,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <CommandPalette />
      </RuntimeTestProvider>,
    );
    fireEvent.keyDown(screen.getByLabelText("Search commands"), { key: "Escape" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui/patch",
      patch: { paletteOpen: false },
    });
  });

  it("renders category headers that are not selectable options", () => {
    openPalette();
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    const headers = Array.from(dialog.querySelectorAll<HTMLElement>(".palette-header"));
    expect(headers.map((el) => el.querySelector("strong")?.textContent)).toEqual([
      "common",
      "files & search",
      "conversation",
      "sessions",
      "tools",
      "review",
      "settings",
      "custom",
    ]);
    expect(headers[0].getAttribute("data-category")).toBe(`${COMMAND_HEADER_MARK}common`);
    // Headers are presentational; every role=option is a real command.
    expect(headers.every((el) => el.getAttribute("role") === "presentation")).toBe(true);
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(20);
    expect(options[0].id).toBe("palette-help");
    expect(options.some((el) => el.classList.contains("palette-header"))).toBe(false);
  });

  it("fuzzy-ranks results and keeps headers by category", () => {
    const openPanel = vi.fn();
    const input = openPalette({ openPanel });
    // "hlp" is not a substring of any command; fuzzy matching still ranks
    // /help first, and the header for its category precedes it.
    fireEvent.change(input, { target: { value: "hlp" } });
    const options = screen.getAllByRole("option");
    expect(options[0].id).toBe("palette-help");
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    const headers = Array.from(dialog.querySelectorAll<HTMLElement>(".palette-header"));
    expect(headers.length).toBeGreaterThan(0);
    expect(headers[0].querySelector("strong")?.textContent).toBe("common");
    // Flat prefix filtering would have returned nothing for this query.
    expect(screen.queryByText(/No commands match/)).toBeNull();
  });

  it("keyboard navigation skips headers and wraps across options only", async () => {
    const openPanel = vi.fn();
    const input = openPalette({ openPanel });
    fireEvent.change(input, { target: { value: "help" } });
    const options = screen.getAllByRole("option");
    const activeId = () => screen.getByRole("option", { selected: true }).id;
    expect(activeId()).toBe("palette-help");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeId()).toBe(options[1].id);
    expect(screen.getByRole("option", { selected: true }).classList.contains("palette-header")).toBe(false);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(activeId()).toBe("palette-help");
    // ArrowUp from the first option wraps to the last selectable option, not a header.
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(activeId()).toBe(options[options.length - 1].id);
    // The active option is always a real command, never a header row.
    const selected = screen.getByRole("option", { selected: true });
    expect(selected.classList.contains("palette-header")).toBe(false);
    expect(input.getAttribute("aria-activedescendant")).toBe(selected.id);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(openPanel).toHaveBeenCalled());
  });
});
