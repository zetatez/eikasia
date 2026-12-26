import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../components/CommandPalette";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

describe("CommandPalette", () => {
  it("filters commands, supports keyboard selection and runs the chosen command", async () => {
    const base = initialAppState();
    const openPanel = vi.fn();
    const runtime = makeRuntime({
      state: { ...base, ui: { ...base.ui, paletteOpen: true } },
      openPanel,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <CommandPalette />
      </RuntimeTestProvider>,
    );
    const input = screen.getByLabelText("Search commands");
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
});
