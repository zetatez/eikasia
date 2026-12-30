import { describe, expect, it } from "vitest";
import {
  DEFAULT_KEYMAP,
  actionHint,
  chordFromEvent,
  chordMatches,
  commandKeyHint,
  formatChord,
  globalAction,
  leaderAction,
  normalAction,
  resolveKeymap,
  type Keymap,
} from "../keymap";

function event(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", init);
}

describe("shared keymap", () => {
  it("falls back to the Rust default snapshot when config is absent", () => {
    expect(resolveKeymap(null)).toBe(DEFAULT_KEYMAP);
    expect(resolveKeymap({})).toBe(DEFAULT_KEYMAP);
  });

  it("matches default global, normal and leader bindings", () => {
    const keymap = resolveKeymap(null);
    expect(globalAction(keymap, chordFromEvent(event({ key: "p", ctrlKey: true }))!)).toBe(
      "palette",
    );
    expect(globalAction(keymap, chordFromEvent(event({ key: "g", ctrlKey: true }))!)).toBeNull();
    expect(normalAction(keymap, chordFromEvent(event({ key: "g", ctrlKey: true }))!)).toBe(
      "git_changes",
    );
    expect(
      leaderAction(keymap, chordFromEvent(event({ key: "n", shiftKey: false }))!),
    ).toBe("new_session");
  });

  it("treats Cmd as Ctrl and ignores Shift on character chords", () => {
    const keymap = resolveKeymap(null);
    expect(globalAction(keymap, chordFromEvent(event({ key: "p", metaKey: true }))!)).toBe(
      "palette",
    );
    const greater = chordFromEvent(event({ key: ">", shiftKey: true }))!;
    expect(normalAction(keymap, greater)).toBe("pane_next");
    const backTab = chordFromEvent(event({ key: "Tab", shiftKey: true }))!;
    expect(normalAction(keymap, backTab)).toBe("cycle_mode_back");
  });

  it("matches configured overrides and replacements", () => {
    const keymap: Keymap = {
      ...DEFAULT_KEYMAP,
      bindings: [
        ...DEFAULT_KEYMAP.bindings.filter((binding) => binding.action !== "palette"),
        {
          action: "palette",
          key: { code: { f: 2 }, modifiers: [] },
          scope: "global",
          leader: false,
        },
      ],
    };
    const resolved = resolveKeymap({ keymap });
    expect(globalAction(resolved, chordFromEvent(event({ key: "F2" }))!)).toBe("palette");
    expect(globalAction(resolved, chordFromEvent(event({ key: "p", ctrlKey: true }))!)).toBeNull();
    const palette = resolved.bindings.find((binding) => binding.action === "palette");
    expect(palette).toBeDefined();
    expect(chordMatches(palette!.key, chordFromEvent(event({ key: "F2" }))!)).toBe(true);
  });

  it("formats keys and command hints from the active keymap", () => {
    const keymap = resolveKeymap(null);
    expect(formatChord({ code: { char: "p" }, modifiers: ["control"] })).toBe("Ctrl+P");
    expect(formatChord({ code: { char: "n" }, modifiers: [] })).toBe("n");
    expect(formatChord({ code: { f: 1 }, modifiers: [] })).toBe("F1");
    expect(formatChord({ code: "tab", modifiers: ["shift"] })).toBe("Shift+Tab");
    expect(actionHint(keymap, "new_session")).toBe("Space n");
    expect(commandKeyHint(keymap, "help")).toBe("F1");
    expect(commandKeyHint(keymap, "diff")).toBe("Ctrl+G");
    expect(commandKeyHint(keymap, "layout")).toBe("Space l");
    expect(commandKeyHint(keymap, "sidebar")).toBe("");
  });
});