import defaultKeymapJson from "./keymap.default.json";
import type { WebConfig } from "./api/web";

export type KeyModifier = "shift" | "control" | "alt";
export type KeyCodeWire =
  | { char: string }
  | { f: number }
  | "tab"
  | "back_tab"
  | "enter"
  | "esc"
  | "backspace"
  | "delete"
  | "insert"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "page_up"
  | "page_down";

export interface KeyChord {
  code: KeyCodeWire;
  modifiers: KeyModifier[];
}

export interface KeyBinding {
  action: string;
  key: KeyChord;
  scope: "global" | "normal";
  leader: boolean;
}

export interface Keymap {
  leader: KeyChord;
  bindings: KeyBinding[];
}

/**
 * Snapshot of the shared Rust default keymap. The daemon sends the resolved
 * keymap (defaults + `[keys]` overrides) in `/web/config`; this snapshot is only
 * a fallback for older daemons and tests that render without config. A Rust
 * test keeps it in sync with `eikasia_core::keymap::Keymap::default()`.
 */
export const DEFAULT_KEYMAP = defaultKeymapJson as unknown as Keymap;

export function resolveKeymapFrom(raw?: Keymap | null): Keymap {
  if (raw && raw.leader && Array.isArray(raw.bindings)) return raw;
  return DEFAULT_KEYMAP;
}

export function resolveKeymap(config?: Pick<WebConfig, "keymap"> | null): Keymap {
  return resolveKeymapFrom(config?.keymap);
}

function codeMatches(bound: KeyCodeWire, pressed: KeyCodeWire): boolean {
  if (typeof bound === "object" && "char" in bound) {
    return typeof pressed === "object" && "char" in pressed && pressed.char === bound.char;
  }
  if (typeof bound === "object" && "f" in bound) {
    return typeof pressed === "object" && "f" in pressed && pressed.f === bound.f;
  }
  return bound === pressed;
}

function modifierMask(modifiers: readonly KeyModifier[]): number {
  let mask = 0;
  for (const modifier of modifiers) {
    if (modifier === "shift") mask |= 1;
    else if (modifier === "control") mask |= 2;
    else if (modifier === "alt") mask |= 4;
  }
  return mask;
}

/** Matches the Rust `KeyChord::matches` rules. */
export function chordMatches(bound: KeyChord, pressed: KeyChord): boolean {
  const boundRaw = typeof bound.code === "string" ? bound.code : "";
  const pressedRaw = typeof pressed.code === "string" ? pressed.code : "";
  const boundChar = typeof bound.code === "object" && "char" in bound.code;
  const pressedChar = typeof pressed.code === "object" && "char" in pressed.code;

  // Browsers report Shift-Tab as Tab+Shift while terminals report BackTab.
  if (boundRaw === "back_tab") {
    if (pressedRaw === "back_tab") return true;
    return pressedRaw === "tab" && (modifierMask(pressed.modifiers) & 1) !== 0;
  }
  if (pressedRaw === "back_tab") return false;

  if (!codeMatches(bound.code, pressed.code)) return false;
  if (boundChar && pressedChar) {
    const withoutShift = (mask: number) => mask & ~1;
    return withoutShift(modifierMask(bound.modifiers)) === withoutShift(modifierMask(pressed.modifiers));
  }
  return modifierMask(bound.modifiers) === modifierMask(pressed.modifiers);
}

function eventCode(key: string): KeyCodeWire | null {
  switch (key) {
    case "Tab":
      return "tab";
    case "Enter":
      return "enter";
    case "Escape":
      return "esc";
    case "Backspace":
      return "backspace";
    case "Delete":
      return "delete";
    case "Insert":
      return "insert";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "Home":
      return "home";
    case "End":
      return "end";
    case "PageUp":
      return "page_up";
    case "PageDown":
      return "page_down";
    default:
      break;
  }
  const functionKey = /^F([1-9]|1[0-2])$/.exec(key);
  if (functionKey) return { f: Number(functionKey[1]) };
  if (Array.from(key).length === 1) return { char: key };
  return null;
}

export function chordFromEvent(event: KeyboardEvent): KeyChord | null {
  const code = eventCode(event.key);
  if (!code) return null;
  const modifiers: KeyModifier[] = [];
  if (event.shiftKey) modifiers.push("shift");
  // Treat Cmd as Ctrl on macOS so the TUI `Ctrl-*` bindings keep working.
  if (event.ctrlKey || event.metaKey) modifiers.push("control");
  if (event.altKey) modifiers.push("alt");
  return { code, modifiers };
}

export function isPlainChord(chord: KeyChord): boolean {
  return !chord.modifiers.some((modifier) => modifier === "control" || modifier === "alt");
}

export function isCharChord(chord: KeyChord, char: string): boolean {
  return (
    typeof chord.code === "object" &&
    "char" in chord.code &&
    chord.code.char === char &&
    isPlainChord(chord)
  );
}

export function isLeaderChord(keymap: Keymap, chord: KeyChord): boolean {
  return chordMatches(keymap.leader, chord);
}

function findAction(
  keymap: Keymap,
  chord: KeyChord,
  scope: KeyBinding["scope"],
  leader: boolean,
): string | null {
  const binding = keymap.bindings.find(
    (entry) => entry.scope === scope && entry.leader === leader && chordMatches(entry.key, chord),
  );
  return binding?.action ?? null;
}

export function globalAction(keymap: Keymap, chord: KeyChord): string | null {
  return findAction(keymap, chord, "global", false);
}

export function normalAction(keymap: Keymap, chord: KeyChord): string | null {
  return findAction(keymap, chord, "normal", false);
}

export function leaderAction(keymap: Keymap, chord: KeyChord): string | null {
  return findAction(keymap, chord, "normal", true);
}

function formatKeyCode(code: KeyCodeWire): { label: string; shiftShown: boolean } {
  if (typeof code === "object" && "char" in code) {
    if (code.char === " ") return { label: "Space", shiftShown: false };
    return { label: code.char, shiftShown: /^[A-Z]$/.test(code.char) };
  }
  if (typeof code === "object" && "f" in code) return { label: `F${code.f}`, shiftShown: false };
  switch (code) {
    case "tab":
      return { label: "Tab", shiftShown: false };
    case "back_tab":
      return { label: "Tab", shiftShown: true };
    case "enter":
      return { label: "Enter", shiftShown: false };
    case "esc":
      return { label: "Esc", shiftShown: false };
    case "backspace":
      return { label: "Backspace", shiftShown: false };
    case "delete":
      return { label: "Delete", shiftShown: false };
    case "insert":
      return { label: "Insert", shiftShown: false };
    case "up":
      return { label: "Up", shiftShown: false };
    case "down":
      return { label: "Down", shiftShown: false };
    case "left":
      return { label: "Left", shiftShown: false };
    case "right":
      return { label: "Right", shiftShown: false };
    case "home":
      return { label: "Home", shiftShown: false };
    case "end":
      return { label: "End", shiftShown: false };
    case "page_up":
      return { label: "PageUp", shiftShown: false };
    case "page_down":
      return { label: "PageDown", shiftShown: false };
  }
}

/** Human-readable chord label, e.g. `Ctrl+P`, `Space n`, `Shift+Tab`. */
export function formatChord(chord: KeyChord): string {
  const parts: string[] = [];
  const has = (modifier: KeyModifier) => chord.modifiers.includes(modifier);
  if (has("control")) parts.push("Ctrl");
  if (has("alt")) parts.push("Alt");
  const { label, shiftShown } = formatKeyCode(chord.code);
  if (has("shift") && !shiftShown) parts.push("Shift");
  let keyLabel = label;
  if (
    typeof chord.code === "object" &&
    "char" in chord.code &&
    /^[a-z]$/.test(chord.code.char) &&
    (has("control") || has("alt"))
  ) {
    keyLabel = chord.code.char.toUpperCase();
  }
  parts.push(keyLabel);
  return parts.join("+");
}

export function bindingLabel(keymap: Keymap, binding: KeyBinding): string {
  if (!binding.leader) return formatChord(binding.key);
  return `${formatChord(keymap.leader)} ${formatChord(binding.key)}`;
}

export function keysForAction(keymap: Keymap, action: string): string[] {
  const labels: string[] = [];
  for (const binding of keymap.bindings) {
    if (binding.action !== action) continue;
    const label = bindingLabel(keymap, binding);
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

export function actionHint(keymap: Keymap, action: string): string {
  return keysForAction(keymap, action).join(" / ");
}

/** Shared TUI action backing a command, for showing config-aware key hints. */
const COMMAND_ACTIONS: Record<string, string> = {
  help: "help",
  new: "new_session",
  "new-worktree": "new_worktree",
  sessions: "sessions",
  model: "models",
  abort: "abort",
  colorscheme: "colorscheme",
  timeline: "timeline",
  todos: "todos",
  fork: "fork",
  diff: "git_changes",
  stats: "stats",
  processes: "processes",
  approvals: "inbox",
  fzf: "files",
  files: "files",
  grep: "grep",
  project: "coordinators",
  palette: "palette",
  layout: "layout_cycle",
  mode: "mode",
  perm: "mode",
  close: "close_pane",
  quit: "quit",
  exit: "quit",
};

export function commandKeyHint(keymap: Keymap, commandName: string): string {
  const action = COMMAND_ACTIONS[commandName];
  return action ? actionHint(keymap, action) : "";
}

export const KEY_ACTION_LABELS: Record<string, string> = {
  quit: "Quit / sign out",
  help: "Help and shortcuts",
  new_session: "New thread",
  new_worktree: "New worktree",
  sessions: "Threads picker",
  palette: "Command palette",
  files: "Find files",
  grep: "Search contents",
  stats: "Stats panel",
  models: "Model picker",
  git: "Git",
  processes: "Processes",
  inbox: "Approval inbox",
  fork: "Fork thread",
  attention: "Attention",
  abort: "Abort turn",
  next_session: "Next thread",
  prev_session: "Previous thread",
  pane_next: "Next pane",
  pane_prev: "Previous pane",
  workers_prev: "Worker strip back",
  workers_next: "Worker strip forward",
  scroll_down: "Scroll down",
  scroll_up: "Scroll up",
  page_down: "Page down",
  page_up: "Page up",
  timeline: "Timeline",
  todos: "Todos",
  undo: "Undo",
  redo: "Redo",
  close_pane: "Close pane",
  mode: "Mode picker",
  colorscheme: "Colorscheme",
  layout_rows: "Layout rows",
  layout_tabby: "Layout tabby",
  layout_fibonacci: "Layout fibonacci",
  layout_hacker: "Layout hacker",
  layout_cycle: "Cycle layout",
  coordinators: "Project coordinator",
  git_changes: "Workspace diff",
  cycle_mode: "Next mode",
  cycle_mode_back: "Previous mode",
  cycle_reasoning: "Cycle reasoning",
  voice: "Hold to dictate",
  voice_toggle: "Toggle dictation",
};

export function actionLabel(action: string): string {
  const tab = /^tab_(\d+)$/.exec(action);
  if (tab) return `Focus pane ${tab[1]}`;
  return KEY_ACTION_LABELS[action] ?? action;
}
