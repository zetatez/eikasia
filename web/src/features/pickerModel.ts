import type { Event as SessionEvent, Session } from "../../../clients/ts/src/index.ts";
import type { ThemePalette, WebConfig } from "../api/web";
import {
  COMMAND_HEADER_MARK,
  commandPickerItems,
  mergeCommandCatalog,
  type CommandDef,
} from "../commands";
import { INHERIT_THEME } from "../theme";

export interface PickerItem {
  value: string;
  label: string;
  detail?: string;
  preview?: string;
}

export type PickerMode =
  | "data"
  | "sessions"
  | "projects"
  | "coordinators"
  | "models"
  | "plan-models"
  | "agents"
  | "subagents"
  | "subagent-activity"
  | "modes"
  | "timeline"
  | "rewind"
  | "rewind-scope"
  | "revert"
  | "revert-confirm"
  | "fork"
  | "message-actions"
  | "effort"
  | "interrupt"
  | "editor"
  | "themes"
  | "mcp"
  | "todos"
  | "tasks"
  | "diff"
  | "git-help"
  | "plugin";

export type PickerKind =
  | "sessions"
  | "projects"
  | "files"
  | "images"
  | "grep"
  | "git"
  | "commands"
  | "models"
  | "plan-models"
  | "agents"
  | "subagents"
  | "subagent-activity"
  | "modes"
  | "timeline"
  | "rewind"
  | "revert"
  | "revert-confirm"
  | "rewind-scope"
  | "skills"
  | "themes"
  | "mcp"
  | "todos"
  | "tasks"
  | "coordinators"
  | "plugin"
  | "fork"
  | "message-actions"
  | "effort"
  | "interrupt"
  | "editor"
  | "diff"
  | "git-help";

export const PICKER_TITLES: Record<PickerKind, string> = {
  sessions: "sessions — focus or open in a new pane",
  projects: "projects — newest sessions",
  files: "files — insert after @",
  images: "images — attach and insert after @",
  grep: "grep — file contents",
  git: "git — worktree/branch",
  commands: "commands",
  models: "model — search and switch",
  "plan-models": "plan model — search and switch",
  agents: "agents — choose the primary agent",
  subagents: "subagents — parallel limit",
  "subagent-activity": "subagents — live activity",
  modes: "mode — choose session execution",
  timeline: "timeline — user input history",
  rewind: "rewind — pick a checkpoint",
  revert: "revert — pick a user message to undo",
  "revert-confirm": "revert — remove this request and roll back its files",
  "rewind-scope": "rewind — what to restore",
  skills: "skills — preview and insert @mention",
  themes: "colorschemes — live preview",
  mcp: "mcp — servers and tools",
  todos: "todos — model task list",
  tasks: "tasks — routed work in this project",
  plugin: "plugin picker",
  fork: "fork — pick a user message",
  "message-actions": "message — revert, rewind, fork or copy here",
  effort: "effort — reasoning level",
  interrupt: "interrupt — when the agent may interrupt you",
  editor: "editor — prompt key map",
  diff: "diff — changed files",
  coordinators: "coordinators — search a project and open its coordinator",
  "git-help": "git changes — keys",
};

export const PICKER_HINTS: Record<PickerKind, string> = {
  sessions: "Enter focus or open · Tab marks for multi-open · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  projects: "type to search · Enter pick a session · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  files: "Enter insert · Tab marks for multi-insert · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  images: "type to search · Enter attach and insert @path · Tab marks · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  grep: "type to search · Enter insert @path:line · Tab marks · Esc close",
  git: "Enter insert · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  commands: "Enter run · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  models: "type to search · Enter switch · Esc close",
  "plan-models": "type to search · Enter switch · Esc close",
  agents: "Enter select · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  subagents: "Enter apply · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  "subagent-activity": "type to search · Enter open child pane · ↑/↓ or C-j/C-k/C-n/C-p · Esc close",
  modes: "type to search · Enter apply · Esc close",
  timeline: "type to search · C-j/C-k or C-n/C-p · Enter jump · Esc close",
  rewind: "type to search · Enter choose checkpoint · Esc close",
  revert: "type to search · Enter undo this request's files · Esc close",
  "revert-confirm": "Enter confirm · Esc cancel",
  "rewind-scope": "Enter rewind · ↑/↓ choose scope · Esc close",
  skills: "Enter insert @name · Tab marks · preview on the right · Esc close",
  themes: "Enter apply · ↑/↓ live preview · Esc cancel",
  mcp: "type to search · Space toggle · Enter close · ↑/↓ or C-j/C-k/C-n/C-p select · Esc close",
  todos: "Enter close · ↑/↓ or C-j/C-k/C-n/C-p select · Esc close",
  tasks: "Enter close · ↑/↓ or C-j/C-k/C-n/C-p select · Esc close",
  plugin: "type to search · Enter choose · Esc close",
  fork: "type to search · Enter fork before it · Esc close",
  "message-actions": "Enter run · ↑/↓ choose an action · Esc close",
  effort: "Enter apply · ↑/↓ or C-j/C-k/C-p select · Esc close",
  interrupt: "Enter apply · ↑/↓ select · Esc close",
  editor: "Enter apply · ↑/↓ select · Esc close",
  diff: "type to search · Space picks a hunk · Enter stages the picks (or opens the file) · Esc close",
  coordinators: "type to search · Enter opens the coordinator · ↑/↓ select · Esc close",
  "git-help": "type to search a key · Esc close",
};

export function pickerKindForMode(mode: PickerMode, dataKind?: string): PickerKind {
  if (mode === "data") {
    if (
      dataKind === "files" ||
      dataKind === "images" ||
      dataKind === "grep" ||
      dataKind === "git" ||
      dataKind === "commands" ||
      dataKind === "skills"
    ) {
      return dataKind;
    }
    return "files";
  }
  return mode;
}

export function pickerTakesMarks(kind: PickerKind): boolean {
  return (
    kind === "files" ||
    kind === "images" ||
    kind === "grep" ||
    kind === "skills" ||
    kind === "sessions"
  );
}

export function pickerShowsPreview(kind: PickerKind): boolean {
  return kind !== "message-actions";
}

export function isHeaderItem(item: PickerItem): boolean {
  return item.value.startsWith(COMMAND_HEADER_MARK);
}

export function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("") + "…";
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function timelineTimestamp(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function relativeAge(ts: number, now = Date.now()): string {
  if (!ts || ts <= 0) return "unknown";
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds <= 59) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds <= 2_592_000) return `${Math.floor(seconds / 86400)}d ago`;
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function fuzzyScore(query: string, haystack: string): number | null {
  let hayIndex = 0;
  let score = 0;
  let previousMatch: number | null = null;
  for (const needle of query) {
    let found = false;
    for (; hayIndex < haystack.length; hayIndex++) {
      const hay = haystack[hayIndex];
      const position = hayIndex + 1;
      if (hay === needle) {
        score += previousMatch === position - 1 ? 3 : 1;
        previousMatch = position;
        found = true;
        hayIndex++;
        break;
      }
    }
    if (!found) return null;
  }
  return score;
}

export function pickerQueryParts(
  kind: PickerKind,
  raw: string,
): { showScores: boolean; query: string } {
  const trimmed = raw.trim().toLowerCase();
  if (kind === "grep" || kind === "plugin") {
    return { showScores: false, query: trimmed };
  }
  if (trimmed.startsWith("#")) {
    return { showScores: true, query: trimmed.slice(1).trimStart() };
  }
  return { showScores: false, query: trimmed };
}

export function filteredItemsScored(
  kind: PickerKind,
  items: PickerItem[],
  rawQuery: string,
  extra?: { sessions?: PickerSession[]; projects?: PickerProject[] },
): { rows: number[]; scores: number[] } {
  // Grep keeps daemon order and never filters client-side.
  if (kind === "grep") {
    return {
      rows: items.map((_, index) => index),
      scores: items.map(() => 0),
    };
  }
  const { query } = pickerQueryParts(kind, rawQuery);
  if (!query) {
    return {
      rows: items.map((_, index) => index),
      scores: items.map(() => 0),
    };
  }
  const hits: Array<{ score: number; index: number }> = [];
  items.forEach((item, index) => {
    if (kind === "commands" && isHeaderItem(item)) return;
    let haystack =
      kind === "coordinators"
        ? item.label.toLowerCase()
        : `${item.label} ${item.value} ${item.detail ?? ""}`.toLowerCase();
    if (kind === "projects") {
      const sessions = extra?.sessions ?? [];
      const projects = extra?.projects ?? [];
      for (const session of sessions) {
        if (sessionIsAgent(session)) continue;
        if (sessionProjectRoot(session, projects) === item.value) {
          haystack += ` ${session.name.toLowerCase()}`;
        }
      }
    }
    const score = fuzzyScore(query, haystack);
    if (score !== null) hits.push({ score, index });
  });
  hits.sort((a, b) => b.score - a.score || a.index - b.index);
  const scores = new Array<number>(items.length).fill(0);
  for (const hit of hits) scores[hit.index] = hit.score;
  return { rows: hits.map((hit) => hit.index), scores };
}

export function commandItems(catalog: readonly CommandDef[]): PickerItem[] {
  return commandPickerItems(catalog).map((row) => ({
    value: row.value,
    label: row.label,
    detail: row.detail || undefined,
    preview: row.preview || undefined,
  }));
}

export function subagentItems(current: number): PickerItem[] {
  return [2, 4, 8, 16, 32, 64, 128, 256].map((value) => ({
    value: String(value),
    label: value === current ? `${value}  (current)` : String(value),
    detail: "maximum concurrent spawn_agent calls",
  }));
}

export function modeItems(current: string): PickerItem[] {
  const rows: Array<[string, string, string]> = [
    ["chat", "Chat", "chat only; no file or shell access, web search allowed"],
    ["plan", "Plan", "hard read-only; no writes and only read-only shell commands"],
    ["build", "Build", "workspace-write; risky commands ask, workspace edits apply"],
    ["auto", "Auto", "workspace-write; allow unruled default asks (no external writes)"],
    ["full", "Full", "full access; external writes allowed, unsandboxed fallback"],
  ];
  return rows.map(([value, title, detail]) => ({
    value,
    label: value === current ? `${title}  (current)` : title,
    detail,
  }));
}

export const DEFAULT_EFFORT_LEVELS = ["low", "medium", "high"];

export function effortDetail(value: string): string {
  switch (value.toLowerCase()) {
    case "minimal":
      return "minimal reasoning; fastest supported";
    case "low":
      return "minimum reasoning; fastest";
    case "medium":
      return "default; the model's base variant";
    case "high":
      return "more reasoning; slower";
    case "xhigh":
      return "extra-high reasoning; slower than high";
    case "max":
      return "maximum reasoning; slower";
    case "ultra":
      return "deepest reasoning; slowest";
    case "none":
    case "off":
      return "disable reasoning; the model's default effort applies";
    default:
      return "model-specific reasoning level";
  }
}

export function effortLevels(variants: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of variants ?? []) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out.length > 0 ? out : [...DEFAULT_EFFORT_LEVELS];
}

export function currentEffort(selection: string): string {
  const at = selection.trim().lastIndexOf("#");
  if (at < 0) return "medium";
  const variant = selection.trim().slice(at + 1).trim();
  return variant || "medium";
}

export function effortSelectionFor(base: string, effort: string): string {
  return effort.toLowerCase() === "medium" ? base : `${base}#${effort}`;
}

export function effortLevelsForModel(models: PickerModelInfo[], selection: string): string[] {
  const at = selection.trim().lastIndexOf("#");
  const base = at >= 0 ? selection.trim().slice(0, at) : selection.trim();
  const model = models.find((row) => row.id === base);
  return effortLevels(model?.variants);
}

export function effortItems(levels: string[] = DEFAULT_EFFORT_LEVELS): PickerItem[] {
  return levels.map((value) => {
    const detail = effortDetail(value);
    return {
    value,
    label: value,
    detail,
    preview: `${value}\n\n${detail}`,
    };
  });
}

export function editorItems(currentPlain: boolean): PickerItem[] {
  const rows: Array<[string, string, string]> = [
    [
      "vim",
      "Vim modal: Esc for normal mode, i to type",
      "Motion and operators work on the draft: hjkl, gg/G, dw/dd, ciw, visual selection and `.` to repeat. A single Esc leaves insert mode and three Esc presses within the window abort the running turn.",
    ],
    [
      "plain",
      "Plain typing: arrows and Ctrl chords, no modes",
      "Every printable key types, so d/w/x are just letters. Arrows, Home and End move the caret; Backspace, Delete, Ctrl-W, Ctrl-U and Ctrl-K edit like a shell prompt. Esc hands the keyboard back to the transcript on the first press, and Enter still sends.",
    ],
  ];
  return rows.map(([flavour, detail, preview]) => ({
    value: flavour,
    label: (flavour === "plain") === currentPlain ? `${flavour}  (current)` : flavour,
    detail,
    preview: `${flavour}\n\n${preview}`,
  }));
}

export function interruptItems(current: string): PickerItem[] {
  const rows: Array<[string, string, string, string]> = [
    [
      "always",
      "Always",
      "jump to any pane that needs an answer",
      "A card takes the keyboard and sheets the pane to itself, whichever session it came from. The terminal bell still follows `--bell`.",
    ],
    [
      "focused",
      "Focused",
      "only interrupt for the pane you are reading",
      "The visible pane still takes the keyboard. A background pane's card waits in its own pane and the status bar counts it.",
    ],
    [
      "never",
      "Never",
      "never ask; keep working until blocked",
      "No approval cards and no question tool. The agent picks the best feasible option, states the assumption, verifies the result itself and continues until a real blocker remains. Explicit deny rules, secret paths and catastrophic commands still stop the turn.",
    ],
  ];
  return rows.map(([value, label, detail, preview]) => ({
    value,
    label: value === current ? `${label}  (current)` : label,
    detail,
    preview: `${label}\n\n${preview}`,
  }));
}

export function rewindScopeItems(): PickerItem[] {
  const rows: Array<[string, string, string]> = [
    ["both", "conversation and files", "Hide the turn and put the workspace back."],
    ["chat", "conversation only", "Hide the turn but leave the working tree as it is."],
    ["files", "files only", "Restore the workspace but keep the conversation visible."],
  ];
  return rows.map(([value, label, detail]) => ({
    value,
    label,
    detail,
    preview: detail,
  }));
}

export function messageActionItems(): PickerItem[] {
  const rows: Array<[string, string]> = [
    ["revert", "remove this request and undo only its file changes"],
    ["rewind", "roll the conversation and files back to here"],
    ["fork", "copy the history before it into a new pane"],
    ["copy", "copy this message's text to the clipboard"],
  ];
  return rows.map(([value, detail]) => ({ value, label: value, detail }));
}

export function revertConfirmItems(atSeq: number | null): PickerItem[] {
  const what = atSeq === null ? "remove this request" : `remove e${atSeq}`;
  const detail = `${what} from the conversation and roll back the files it changed. Later requests stay visible and keep their own changes. The message comes back in the input box for editing; a file edited elsewhere is left alone and listed. A commit is never rewritten.`;
  return [
    {
      value: "cancel",
      label: "cancel",
      detail: "keep the conversation and files as they are",
    },
    {
      value: "revert",
      label: "revert",
      detail: `${what} and undo only its file changes`,
      preview: detail,
    },
  ];
}

const THEME_SLOTS: Array<[string, keyof ThemePalette["slots"]]> = [
  ["normal", "normal"],
  ["comment", "comment"],
  ["string", "string"],
  ["function", "function"],
  ["error", "error"],
  ["diff_add", "diff_add"],
  ["diff_delete", "diff_delete"],
  ["panel", "panel"],
  ["background", "background"],
  ["stripe", "stripe"],
];

export function themePreview(name: string, description: string, palette?: ThemePalette): string {
  let preview = `${name}\n\n${description}`;
  for (const [slot, key] of THEME_SLOTS) {
    let value: string | null | undefined;
    if (palette) {
      const raw = palette.slots[key];
      value = Array.isArray(raw) ? raw.join(", ") : raw;
      if (!value && raw && typeof raw === "object") {
        const rgb = raw as { r?: number; g?: number; b?: number };
        if (typeof rgb.r === "number") value = `rgb(${rgb.r}, ${rgb.g ?? 0}, ${rgb.b ?? 0})`;
      }
    }
    preview += `\n${slot.padEnd(12, " ")}${value ?? "—"}`;
  }
  return preview;
}

export function themeItems(config: WebConfig | null): PickerItem[] {
  const items: PickerItem[] = [
    {
      value: INHERIT_THEME,
      label: INHERIT_THEME,
      detail: "transparent · terminal palette",
      preview:
        "inherit\n\nUse the terminal background and palette. The prompt has no separate fill.",
    },
  ];
  const presets = [...(config?.themes?.presets ?? [])];
  presets.sort((a, b) => {
    const [ab, as] = a.name.includes("-") ? [a.name.split("-")[0], a.name.split("-").slice(1).join("-")] : ["light", a.name];
    const [bb, bs] = b.name.includes("-") ? [b.name.split("-")[0], b.name.split("-").slice(1).join("-")] : ["light", b.name];
    const aDark = ab === "dark" ? 1 : 0;
    const bDark = bb === "dark" ? 1 : 0;
    return aDark - bDark || as.localeCompare(bs);
  });
  for (const preset of presets) {
    items.push({
      value: preset.name,
      label: preset.name,
      detail: preset.description,
      preview: themePreview(preset.name, preset.description, preset),
    });
  }
  const custom = [...(config?.themes?.custom ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  for (const palette of custom) {
    items.push({
      value: palette.name,
      label: palette.name,
      detail: "[theme.custom]",
      preview: themePreview(palette.name, "custom palette", palette),
    });
  }
  return items;
}

export interface PickerModelInfo {
  id: string;
  api_model?: string | null;
  name: string;
  provider: string;
  default: boolean;
  variants: string[];
  input_cost?: number | null;
  output_cost?: number | null;
  context_tokens?: number | null;
}

function displayId(model: PickerModelInfo): string {
  return model.api_model ?? model.id;
}

export function modelItems(
  models: PickerModelInfo[],
  command: "model" | "model-plan",
  warnings: string[],
): PickerItem[] {
  const meaning = command === "model-plan" ? "Plan-mode model" : "model";
  const items: PickerItem[] = [
    {
      value: "@default",
      label: "@default",
      detail: "daemon default",
      preview: `Clear this session's ${meaning} override.\n\nUse /${command} to pin a model again.`,
    },
  ];
  for (const model of models) {
    const provider = model.default ? "default" : model.provider;
    const preview: string[] = [model.id, model.name, `provider  ${provider}`];
    if (model.default) preview.push("default   yes");
    if (model.variants.length > 0) preview.push(`variants  ${model.variants.join(", ")}`);
    if (model.context_tokens != null) preview.push(`context   ${model.context_tokens} tokens`);
    if (model.input_cost != null) preview.push(`input     $${model.input_cost.toFixed(2)} / 1M tokens`);
    if (model.output_cost != null) preview.push(`output    $${model.output_cost.toFixed(2)} / 1M tokens`);
    items.push({
      value: model.id,
      label: displayId(model),
      detail: provider,
      preview: preview.join("\n"),
    });
    for (const variant of model.variants) {
      const id = `${model.id}#${variant}`;
      items.push({
        value: id,
        label: `${displayId(model)}#${variant}`,
        detail: provider,
        preview: `${id}\n${model.name} (${provider}) with reasoning variant \`${variant}\`.`,
      });
    }
  }
  if (warnings.length > 0) {
    items.push({ value: `${COMMAND_HEADER_MARK}unavailable providers`, label: "unavailable providers" });
    for (const warning of warnings) {
      items.push({
        value: `${COMMAND_HEADER_MARK}${warning}`,
        label: warning,
        detail: "catalog failed",
        preview: `${warning}\n\nThis provider contributes no models to the list.\nCheck the key with \`eka auth list\` and the endpoint with \`eka provider list\`.`,
      });
    }
  }
  return items;
}

export interface PickerAgent {
  name: string;
  description: string;
  prompt?: string;
  role: string;
  model?: string | null;
  source?: string | null;
}

export function agentItems(agents: PickerAgent[]): PickerItem[] {
  const items: PickerItem[] = [
    {
      // Clears the session's primary-agent override back to the built-in
      // default; `PickerPanel` sends `agent: null` for this row.
      value: "@default",
      label: "default (built-in)",
      detail: "no primary agent override; use the built-in default",
      preview:
        "Built-in default agent.\n\nClears the primary agent override for this session; the daemon picks its default behavior until another agent is selected.",
    },
  ];
  for (const agent of agents) {
    if (agent.role !== "both" && agent.role !== "primary") continue;
    let detail = agent.description;
    detail += `  · ${agent.role}`;
    if (agent.model) detail += `  · ${agent.model}`;
    const preview = [agent.name, "", agent.description, `role        ${agent.role}`];
    if (agent.model) preview.push(`model       ${agent.model}`);
    if (agent.prompt) {
      preview.push("", agent.prompt);
    }
    if (agent.source) {
      preview.push("", `source      ${agent.source}`);
    }
    items.push({
      value: agent.name,
      label: agent.name,
      detail,
      preview: preview.join("\n"),
    });
  }
  return items;
}

export interface PickerMcpServer {
  name: string;
  enabled: boolean;
  command: string;
  tools: number;
  resources?: number;
  prompts?: number;
  error?: string | null;
}

export function mcpItems(servers: PickerMcpServer[], connecting: Set<string>): PickerItem[] {
  return servers.map((server) => {
    const state = !server.enabled
      ? "disabled"
      : server.error
        ? "error"
        : connecting.has(server.name)
          ? "connect"
          : `${server.tools} tool(s)`;
    const mark = server.enabled ? "[x]" : "[ ]";
    const preview = [
      server.name,
      `command   ${server.command}`,
      `tools     ${server.tools}`,
      `state     ${state}`,
    ];
    if ((server.resources ?? 0) > 0) preview.push(`resources ${server.resources}`);
    if ((server.prompts ?? 0) > 0) preview.push(`prompts   ${server.prompts}`);
    if (server.error) preview.push("", `error: ${server.error}`);
    return {
      value: server.name,
      label: `${mark} ${server.name}`,
      detail: state,
      preview: preview.join("\n"),
    };
  });
}

export interface PickerTodo {
  content: string;
  status: string;
}

export function todoItems(items: PickerTodo[]): PickerItem[] {
  return items.map((item) => {
    const mark =
      item.status === "completed"
        ? "[x]"
        : item.status === "in_progress"
          ? "[~]"
          : item.status === "cancelled"
            ? "[-]"
            : "[ ]";
    return {
      value: item.content,
      label: `${mark} ${item.content}`,
      detail: item.status,
      preview: `${item.content}\n\nstatus: ${item.status}`,
    };
  });
}

export interface PickerTask {
  id: string;
  title: string;
  body?: string;
  state: string;
  mode?: string;
  mode_source?: string;
  conflict_group?: string | null;
  session_id?: string | null;
  attempts?: number;
  blocked_reason?: string | null;
  result_summary?: string | null;
  read_only?: boolean;
  write_set?: Array<{ path: string } | string>;
}

export interface PickerTaskLease {
  path: string;
  task_id: string;
  session_id: string;
}

export function taskItems(tasks: PickerTask[], leases: PickerTaskLease[]): PickerItem[] {
  return tasks.map((task) => {
    const mark =
      task.state === "queued"
        ? "[ ]"
        : task.state === "running"
          ? "[~]"
          : task.state === "done"
            ? "[x]"
            : task.state === "failed"
              ? "[!]"
              : "[-]";
    const paths = (task.write_set ?? [])
      .map((entry) => (typeof entry === "string" ? entry : entry.path))
      .filter(Boolean);
    let detail = task.state;
    detail += ` · mode ${task.mode ?? "build"} (${task.mode_source ?? "default"})`;
    if (task.conflict_group) detail += ` · group ${task.conflict_group}`;
    if (task.session_id) detail += ` · ${shortId(task.session_id)}`;
    if ((task.attempts ?? 0) > 0) detail += ` · ${task.attempts} attempt(s)`;
    if (task.blocked_reason) detail += " · blocked";
    const preview = [task.title];
    if (task.body && task.body.trim()) preview.push("", task.body);
    if (paths.length > 0) preview.push("", `writes: ${paths.join(", ")}`);
    if (task.read_only) preview.push("", "read-only: runs beside writers");
    if (task.blocked_reason) preview.push("", `blocked: ${task.blocked_reason}`);
    if (task.result_summary) preview.push("", `result: ${task.result_summary}`);
    const leased = leases.filter((lease) => lease.task_id === task.id).map((lease) => lease.path);
    if (leased.length > 0) preview.push(`leased: ${leased.join(", ")}`);
    return {
      value: task.id,
      label: `${mark} ${task.title}`,
      detail,
      preview: preview.join("\n"),
    };
  });
}

export interface PickerSkill {
  name: string;
  description: string;
  body: string;
  allowed_tools?: string[];
  source: string;
}

export function skillItems(skills: PickerSkill[]): PickerItem[] {
  return skills.map((skill) => {
    let detail = skill.description;
    if ((skill.allowed_tools ?? []).length > 0) {
      detail += ` · tools: ${(skill.allowed_tools ?? []).join(", ")}`;
    }
    const preview = [skill.name, "", skill.description];
    if ((skill.allowed_tools ?? []).length > 0) {
      preview.push(`allowed tools: ${(skill.allowed_tools ?? []).join(", ")}`);
    }
    preview.push(`source: ${skill.source}`, "", skill.body);
    return {
      value: skill.name,
      label: skill.name,
      detail,
      preview: preview.join("\n"),
    };
  });
}

export interface PickerTimelineRow {
  seq: number;
  ts: number;
  text?: string;
  images?: unknown[];
}

export function timelineItems(
  events: PickerTimelineRow[],
  options: { seqPrefix?: boolean } = {},
): PickerItem[] {
  return [...events]
    .reverse()
    .filter((event) => event.seq >= 0)
    .map((event) => {
      const text = (event.text ?? "").trim();
      let preview: string;
      if (!text) {
        const count = event.images?.length ?? 0;
        preview = count === 0 ? "[image 1]" : Array.from({ length: count }, (_, i) => `[image ${i + 1}]`).join(" ");
      } else {
        preview = [...text].slice(0, 4000).join("");
      }
      const first = preview.split("\n")[0] ?? "[image 1]";
      const prefix = options.seqPrefix ? `e${event.seq}  ` : "";
      return {
        value: String(event.seq),
        label: `${prefix}${timelineTimestamp(event.ts)}  ${truncate(first, 64)}`,
        detail: preview,
        preview,
      };
    });
}

export function timelineEventsFromTranscript(events: SessionEvent[] | undefined): PickerTimelineRow[] {
  return (events ?? [])
    .filter((event) => event.kind === "user_message")
    .map((event) => {
      const payload = event.payload as Record<string, any>;
      return {
        seq: event.seq,
        ts: event.ts,
        text: typeof payload?.text === "string" ? payload.text : "",
        images: Array.isArray(payload?.images) ? payload.images : [],
      };
    });
}

export interface PickerSession {
  id: string;
  name: string;
  cwd: string;
  status: string;
  updated_at: number;
  project_id?: string | null;
  parent_id?: string | null;
  role?: string;
  archived?: boolean;
  model?: string | null;
  mode?: string;
  interrupt?: string;
  worktree?: string | null;
  origin?: string;
  agent?: string | null;
}

export interface PickerProject {
  id: string;
  name: string;
  root: string;
  coordinator_id?: string | null;
}

export interface PickerProjectCounts {
  project_id: string;
  sessions?: number;
  running: number;
  queued: number;
  attention: number;
}

export function sessionIsAgent(session: PickerSession): boolean {
  return session.origin === "agent";
}

export function sessionProjectRoot(session: PickerSession, projects: PickerProject[]): string {
  if (session.project_id) {
    const project = projects.find((item) => item.id === session.project_id);
    if (project?.root) return project.root;
  }
  return session.cwd;
}

export function sessionStatusSymbol(status: string): string {
  switch (status) {
    case "running":
      return "●";
    case "awaiting_approval":
      return "⚠";
    case "awaiting_input":
      return "◐";
    case "error":
      return "✗";
    case "paused":
      return "◌";
    default:
      return "○";
  }
}

export interface SessionRowOptions {
  sessions: PickerSession[];
  projects: PickerProject[];
  workspaceSessions?: string[];
  marks?: Set<string>;
  scope?: string | null;
  query?: string;
  focusedId?: string | null;
}

export function sessionRows(options: SessionRowOptions): { items: PickerItem[]; rowSessions: PickerSession[]; scores: number[] } {
  const visible = options.sessions.filter((session) => !sessionIsAgent(session));
  const inScope = (session: PickerSession) =>
    !options.scope || sessionProjectRoot(session, options.projects) === options.scope;
  const { query, showScores } = pickerQueryParts("sessions", options.query ?? "");
  let rowSessions: PickerSession[];
  let scores: number[];
  if (!query) {
    rowSessions = visible.filter(inScope);
    if (options.scope) {
      rowSessions = [...rowSessions].sort((a, b) => {
        const ac = a.role === "coordinator" ? 1 : 0;
        const bc = b.role === "coordinator" ? 1 : 0;
        return (
          bc - ac ||
          b.updated_at - a.updated_at ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
        );
      });
    }
    scores = rowSessions.map(() => 0);
  } else {
    const hits: Array<{ score: number; session: PickerSession }> = [];
    for (const session of visible) {
      if (!inScope(session)) continue;
      const haystack = `${session.name} ${session.id} ${session.cwd}`.toLowerCase();
      const score = fuzzyScore(query, haystack);
      if (score !== null) hits.push({ score, session });
    }
    hits.sort((a, b) => b.score - a.score || visible.indexOf(a.session) - visible.indexOf(b.session));
    rowSessions = hits.map((hit) => hit.session);
    scores = hits.map((hit) => hit.score);
  }
  const openList = [...(options.workspaceSessions ?? [])];
  const items = rowSessions.map((session, index) => {
    const pane = openList.indexOf(session.id);
    const number = pane >= 0 ? `${pane + 1} ` : "· ";
    const mark = options.marks?.has(session.id) ? "✓ " : "";
    // Web transcripts do not carry a per-pane unread flag yet.
    const status = session.status;
    const symbol = sessionStatusSymbol(status);
    const origin = session.role === "coordinator" ? "◆" : session.worktree ? "⑂" : "";
    const name = truncate(session.name, 28).padEnd(28, " ");
    const score = showScores ? `  #{scores[index]}` : "";
    const label = `${mark}${number}${symbol} ${name}${origin.padEnd(1, " ")}  ${shortId(session.id)}  ${session.cwd}${score}`;
    return {
      value: session.id,
      label,
    };
  });
  return { items, rowSessions, scores };
}

export function sessionPreview(
  session: PickerSession,
  preview?: { text?: string | null; error?: string | null; loading?: boolean },
): string {
  const lines = [
    session.name,
    "",
    `id          ${session.id}`,
    `status      ${session.status}`,
    `cwd         ${session.cwd}`,
    `mode        ${session.mode ?? "build"}`,
  ];
  if (session.worktree) lines.push(`worktree    ${session.worktree}`);
  lines.push(`model       ${session.model ?? "(daemon default)"}`);
  if (preview?.error) {
    lines.push("", `conversation preview: ${preview.error}`);
  } else if (preview?.loading) {
    lines.push("", "loading conversation…");
  }
  return lines.join("\n");
}

export function projectGroups(
  sessions: PickerSession[],
  projects: PickerProject[],
): Array<{ cwd: string; sessions: PickerSession[]; latest: number }> {
  const groups = new Map<string, PickerSession[]>();
  for (const session of sessions) {
    if (sessionIsAgent(session)) continue;
    const root = sessionProjectRoot(session, projects);
    const list = groups.get(root) ?? [];
    list.push(session);
    groups.set(root, list);
  }
  const result = [...groups.entries()].map(([cwd, list]) => {
    const sorted = [...list].sort(
      (a, b) => b.updated_at - a.updated_at || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
    return { cwd, sessions: sorted, latest: sorted[0]?.updated_at ?? 0 };
  });
  result.sort((a, b) => b.latest - a.latest || a.cwd.localeCompare(b.cwd));
  return result;
}

export function projectItems(
  sessions: PickerSession[],
  projects: PickerProject[],
  counts: PickerProjectCounts[],
): PickerItem[] {
  return projectGroups(sessions, projects).map((group) => {
    const count = group.sessions.length;
    const project = projects.find((item) => item.root === group.cwd);
    const stat = project ? counts.find((item) => item.project_id === project.id) : undefined;
    let detail = `${count} session${count === 1 ? "" : "s"} · ${relativeAge(group.latest)}`;
    if (stat) {
      if (stat.running > 0) detail += ` · ${stat.running} running`;
      if (stat.queued > 0) detail += ` · ${stat.queued} queued`;
      if (stat.attention > 0) detail += ` · ⚠${stat.attention}`;
    }
    const preview = [group.cwd, "", `${count} session${count === 1 ? "" : "s"}`];
    if (stat) {
      const total = stat.running + stat.queued;
      preview.push(
        `${total} task${total === 1 ? "" : "s"} · ${stat.running} running · ${stat.queued} queued · ${stat.attention} waiting on you`,
      );
    }
    preview.push("");
    for (const session of group.sessions) {
      const role = session.role === "coordinator" ? "coordinator" : "session";
      preview.push(
        `${sessionStatusSymbol(session.status)}  ${session.name}  ${shortId(session.id)}  ${relativeAge(session.updated_at)}  ${role}`,
      );
    }
    return {
      value: group.cwd,
      label: group.cwd,
      detail,
      preview: preview.join("\n"),
    };
  });
}

export function coordinatorItems(
  projects: PickerProject[],
  sessions: PickerSession[],
  boards: Record<string, { tasks: PickerTask[] } | undefined>,
): PickerItem[] {
  return [...projects]
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
    .map((project) => {
      const state = project.coordinator_id
        ? (() => {
            const session = sessions.find((item) => item.id === project.coordinator_id);
            return session
              ? `${shortId(project.coordinator_id)} · ${session.status}`
              : `${shortId(project.coordinator_id)} · not listed`;
          })()
        : "no coordinator yet · Enter creates one";
      const board = boards[project.id];
      const detail =
        board && board.tasks.length > 0 ? `${state} · ${board.tasks.length} task(s)` : state;
      const lines = [project.name, project.root, ""];
      if (project.coordinator_id) {
        const session = sessions.find((item) => item.id === project.coordinator_id);
        const status = session?.status ?? "not listed";
        lines.push(`coordinator  ${shortId(project.coordinator_id)} (${status})`);
      } else {
        lines.push("coordinator  none yet", "Enter        create one and open it");
      }
      if (board) {
        const count = (stateName: string) =>
          board.tasks.filter((task) => task.state === stateName).length;
        lines.push(
          `tasks        ${board.tasks.length} · ${count("queued")} queued · ${count("running")} running · ${count("done")} done · ${count("failed")} failed · ${count("cancelled")} cancelled`,
        );
        const latest = [...board.tasks].sort((a, b) => {
          const ac = (a as PickerTask & { created_at?: number }).created_at ?? 0;
          const bc = (b as PickerTask & { created_at?: number }).created_at ?? 0;
          return bc - ac;
        })[0];
        lines.push(
          latest ? `latest       ${latest.title} [${latest.state}]` : "latest       (no tasks yet)",
        );
      } else {
        lines.push("tasks        (loading…)");
      }
      return {
        value: project.id,
        label: project.name,
        detail,
        preview: lines.join("\n"),
      };
    });
}

export interface PickerSubagentEvent {
  kind?: string;
  seq?: number;
  payload?: Record<string, any>;
  [key: string]: unknown;
}

export interface PickerSubagent {
  id: string;
  name: string;
  callId?: string;
  status: string;
  ok?: boolean;
  startedAt: number;
  completedAt?: number;
  result?: string;
  error?: string;
  events?: PickerSubagentEvent[];
  reasoning?: string;
  text?: string;
}

export function subagentStatusLabel(agent: PickerSubagent): "running" | "done" | "failed" {
  if (agent.status === "failed") return "failed";
  if (agent.status === "running") return "running";
  if (agent.status === "completed") return agent.ok === false ? "failed" : "done";
  return agent.status === "done" ? "done" : "running";
}

export function sortedSubagents(subagents: Record<string, PickerSubagent>): PickerSubagent[] {
  return Object.values(subagents).sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      (a.callId ?? "").localeCompare(b.callId ?? "") ||
      a.id.localeCompare(b.id),
  );
}

function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function subagentActivityLines(event: PickerSubagentEvent): string[] {
  const payload = event.payload ?? {};
  const kind = String(event.kind ?? payload.kind ?? "");
  switch (kind) {
    case "user_message":
    case "user": {
      const text = firstLine(String(payload.text ?? ""));
      return text ? [`▶ ${text}`] : [];
    }
    case "assistant_message":
    case "assistant": {
      const lines: string[] = [];
      const reasoning = firstLine(String(payload.reasoning ?? ""));
      if (reasoning) lines.push(`▸ ${reasoning}`);
      const text = firstLine(String(payload.text ?? ""));
      if (text) lines.push(`✎ ${text}`);
      return lines;
    }
    case "tool_call": {
      const tool = String(payload.tool ?? payload.name ?? "tool");
      const args = payload.arguments ?? payload.args ?? {};
      const summary =
        typeof args === "object" && args
          ? String(
              (args as Record<string, any>).cmd ??
                (args as Record<string, any>).command ??
                (args as Record<string, any>).path ??
                "",
            )
          : String(args ?? "");
      const line = firstLine(summary);
      return [line ? `▶ ${tool}: ${line}` : `▶ ${tool}`];
    }
    case "tool_result": {
      const ok = payload.ok !== false && !payload.denied;
      const marker = ok ? "✓" : "✗";
      const tool = String(payload.tool ?? "tool");
      const output = firstLine(String(payload.output ?? ""));
      return [output ? `${marker} ${tool}: ${output}` : `${marker} ${tool}`];
    }
    case "approval_required":
    case "approval": {
      return [`⚠ approval: ${firstLine(String(payload.summary ?? ""))}`];
    }
    case "input_required": {
      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      if (questions.length === 0) return [];
      const first = firstLine(String(questions[0]?.question ?? ""));
      const extra = questions.length > 1 ? ` (+${questions.length - 1} more)` : "";
      return [`? ${first}${extra}`];
    }
    default: {
      const text = firstLine(String(payload.text ?? payload.summary ?? payload.message ?? ""));
      return text ? [text] : [];
    }
  }
}

export function subagentLastActivity(agent: PickerSubagent): string | undefined {
  const events = agent.events ?? [];
  for (let i = events.length - 1; i >= 0; i--) {
    const lines = subagentActivityLines(events[i]);
    if (lines.length > 0) return lines[lines.length - 1];
  }
  return undefined;
}

export function subagentRows(
  subagents: Record<string, PickerSubagent>,
  query: string,
  width = 80,
): { items: PickerItem[]; agents: PickerSubagent[]; scores: number[] } {
  const agents = sortedSubagents(subagents);
  const { query: needle } = pickerQueryParts("subagent-activity", query);
  let rows = agents.map((_, index) => index);
  const scores = agents.map(() => 0);
  if (needle) {
    const hits: Array<{ score: number; index: number }> = [];
    agents.forEach((agent, index) => {
      const status = subagentStatusLabel(agent);
      const haystack = `${agent.name} ${status} ${agent.callId ?? ""} ${agent.id}`.toLowerCase();
      const score = fuzzyScore(needle, haystack);
      if (score !== null) hits.push({ score, index });
    });
    hits.sort((a, b) => b.score - a.score || a.index - b.index);
    rows = hits.map((hit) => hit.index);
    hits.forEach((hit) => {
      scores[hit.index] = hit.score;
    });
  }
  const nameWidth = Math.max(width - 14, 8);
  const items = rows.map((index) => {
    const agent = agents[index];
    const status = subagentStatusLabel(agent);
    const dot = status === "running" ? "●" : status === "failed" ? "✗" : "○";
    let detail = subagentLastActivity(agent) ?? "";
    if (!detail) {
      if (status === "running") {
        if ((agent.text ?? "").trim()) detail = "answering…";
        else if (!(agent.reasoning ?? "").trim()) detail = "waiting for agent…";
        else detail = "thinking…";
      } else {
        detail = "no activity";
      }
    }
    return {
      value: agent.id,
      label: `${dot} ${truncate(agent.name, nameWidth).padEnd(nameWidth, " ")}  ${status.padEnd(7, " ")} ${truncate(detail, 60)}`,
      detail: truncate(detail, 60),
      preview: subagentPreview(agent, status),
    };
  });
  return { items, agents: rows.map((index) => agents[index]), scores };
}

export function subagentPreview(agent: PickerSubagent, status?: string): string {
  const state = status ?? subagentStatusLabel(agent);
  const events = agent.events ?? [];
  const lines = [
    agent.name,
    "",
    `status      ${state}`,
    `call        ${agent.callId ?? ""}`,
    `events      ${events.length}`,
    "",
    "── live activity ──",
  ];
  const MAX_EVENTS = 300;
  const MAX_BYTES = 64 * 1024;
  const start = Math.max(0, events.length - MAX_EVENTS);
  if (start > 0) lines.push(`… ${start} older event(s)`);
  for (const event of events.slice(start)) {
    lines.push(...subagentActivityLines(event));
  }
  if ((agent.reasoning ?? "").trim()) {
    lines.push("", "▸ Thinking…");
    lines.push(...(agent.reasoning ?? "").split("\n"));
  }
  if ((agent.text ?? "").trim()) {
    lines.push("", "✎ Answer…");
    lines.push(...(agent.text ?? "").split("\n"));
  }
  if ((agent.error ?? "").trim()) {
    lines.push("", `! ${agent.error}`);
  }
  if (events.length === 0 && (agent.result ?? "").trim()) {
    lines.push("", agent.result ?? "");
  }
  let bytes = lines.reduce((total, line) => total + line.length + 1, 0);
  let cut = 0;
  while (bytes > MAX_BYTES && cut < lines.length) {
    bytes -= lines[cut].length + 1;
    cut += 1;
  }
  if (cut > 0) lines.splice(0, cut);
  return lines.join("\n");
}

export const DIFF_HUNK_PREFIX = "<hunk>";
export const DIFF_HUNK_STAGED_PREFIX = "<hunk-staged>";
export const DIFF_HUNK_SEPARATOR = "\u0001";

export function diffHunkRow(value: string): { path: string; staged: boolean } | null {
  let rest: string;
  let staged: boolean;
  if (value.startsWith(DIFF_HUNK_STAGED_PREFIX)) {
    rest = value.slice(DIFF_HUNK_STAGED_PREFIX.length);
    staged = true;
  } else if (value.startsWith(DIFF_HUNK_PREFIX)) {
    rest = value.slice(DIFF_HUNK_PREFIX.length);
    staged = false;
  } else {
    return null;
  }
  const separator = rest.lastIndexOf(DIFF_HUNK_SEPARATOR);
  if (separator < 0) return null;
  return { path: rest.slice(0, separator), staged };
}

function diffPathLine(line: string, prefix: string, strip: string): string | null {
  if (!line.startsWith(prefix)) return null;
  let rest = line.slice(prefix.length).trim();
  if (rest.startsWith('"') && rest.endsWith('"')) rest = rest.slice(1, -1);
  if (!rest.startsWith(strip)) return null;
  const path = rest.slice(strip.length);
  return path && path !== "dev/null" ? path : null;
}

function diffHeaderPath(rest: string): string | null {
  if (rest.startsWith('"')) {
    const end = rest.indexOf('"', 1);
    if (end < 0) return null;
    const after = rest.slice(end + 1).trim();
    if (!after.startsWith('"')) return null;
    const quoteEnd = after.indexOf('"', 1);
    let path = quoteEnd >= 0 ? after.slice(1, quoteEnd) : after.slice(1);
    if (path.startsWith("b/")) path = path.slice(2);
    return path;
  }
  const marker = " b/";
  const index = rest.lastIndexOf(marker);
  return index >= 0 ? rest.slice(index + marker.length) : null;
}

function diffSectionPath(section: string[], header: string): string {
  for (const line of section) {
    const path = diffPathLine(line, "+++ ", "b/");
    if (path) return path;
  }
  for (const line of section) {
    const path = diffPathLine(line, "--- ", "a/");
    if (path) return path;
  }
  if (header.startsWith("diff --git ")) {
    const path = diffHeaderPath(header.slice("diff --git ".length));
    if (path) return path;
  }
  return "unknown";
}

function diffHunkRows(section: string[], path: string, staged: boolean): PickerItem[] {
  const first = section.findIndex((line) => line.startsWith("@@"));
  if (first < 0) return [];
  const header = section.slice(0, first);
  const starts: number[] = [];
  section.forEach((line, index) => {
    if (index >= first && line.startsWith("@@")) starts.push(index);
  });
  const prefix = staged ? DIFF_HUNK_STAGED_PREFIX : DIFF_HUNK_PREFIX;
  return starts.map((start, number) => {
    const end = starts[number + 1] ?? section.length;
    const body = section.slice(start, end);
    const added = body.filter((line) => line.startsWith("+")).length;
    const removed = body.filter((line) => line.startsWith("-")).length;
    const patch = [...header, ...body].map((line) => `${line}\n`).join("");
    return {
      value: `${prefix}${path}${DIFF_HUNK_SEPARATOR}${number + 1}`,
      label: `    hunk ${number + 1}  ${body[0] ?? ""}`,
      detail: `+${added} -${removed}`,
      preview: patch,
    };
  });
}

export function diffItems(diff: string, notes: string[], staged: boolean): PickerItem[] {
  const items: PickerItem[] = [];
  let section: string[] = [];
  const push = () => {
    if (section.length === 0) return;
    const header = section[0] ?? "";
    const path = diffSectionPath(section, header);
    const added = section.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
    const removed = section.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
    const binary = section.some((line) => line.startsWith("Binary files "));
    const detail = binary && added === 0 && removed === 0 ? "binary" : `+${added} -${removed}`;
    items.push({ value: path, label: path, detail, preview: section.join("\n") });
    items.push(...diffHunkRows(section, path, staged));
  };
  const lines = diff ? diff.split("\n") : [];
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ") && section.length > 0) {
      push();
      section = [];
    }
    section.push(line);
  }
  push();
  if (notes.length > 0) {
    items.push({
      value: "<notes>",
      label: "diff notes",
      detail: `${notes.length} note(s)`,
      preview: notes.join("\n"),
    });
  }
  if (items.length === 0) {
    items.push({
      value: "<none>",
      label: "no changes",
      detail: "working tree clean",
      preview: "(no changes in the working tree)",
    });
  }
  return items;
}

export function pickedHunkPatch(
  items: PickerItem[],
  marks: string[],
): { unstage: boolean; patch: string } | null {
  let direction: boolean | null = null;
  let patch = "";
  for (const mark of marks) {
    const row = diffHunkRow(mark);
    if (!row) return null;
    if (direction !== null && direction !== row.staged) return null;
    direction = row.staged;
    const item = items.find((entry) => entry.value === mark);
    if (!item?.preview) return null;
    patch += item.preview;
    if (!patch.endsWith("\n")) patch += "\n";
  }
  if (direction === null || !patch) return null;
  return { unstage: direction, patch };
}

const GIT_HELP_ROWS: Array<[string, string]> = [
  ["files", "Space stage/unstage · o open · O view diff · u unstage · x discard · d menu · c commit · A amend · s stash · a toggle all · e edit · v range · -/= fold · green = staged"],
  ["worktrees", "Space/Enter move this session · N new session · o open · y copy · n new · d remove · p prune"],
  ["submodules", "Enter previews the submodule"],
  ["branches", "Space/Enter checkout · r rebase · F force · c by name · f ff · u upstream · R rename · M merge · n new · d delete · T tag"],
  ["remote branches", "Space checks it out · c copies its name · F fetches"],
  ["tags", "Space checks it out · Enter previews · P pushes · c copies its name · d deletes"],
  ["commits", "Space checkout · C copy · V paste · s/f squash/fixup · r/R reword · g reset · i rebase · e edit · c fixup msg · d drop · p pick · A amend · T tag · t revert"],
  ["reflog", "C copies a hash · V cherry-picks it · T tag"],
  ["stash", "Space apply · g pop · d drop"],
  ["j k", "down / up"],
  ["Ctrl-e/y", "half a page down / up"],
  ["Ctrl-f/b", "a page down / up · . , too"],
  ["< >", "first / last row · Home End too"],
  ["h l", "band above / below"],
  ["1 2 3 4 5", "focus a band"],
  ["] [", "next / previous panel in the band"],
  ["Tab", "fold a directory"],
  ["- =", "fold / unfold everything (files)"],
  ["/", "filter the working tree: one tree, a staged path reads green and an unstaged one plain"],
  ["R", "rescan · rename a branch · reword a commit in $EDITOR"],
  ["Enter", "on a file: a line cursor over its diff · on a branch: check it out · elsewhere: open the text"],
  ["o", "open the full text"],
  ["in the line cursor j k", "move a line · g G first / last"],
  ["in the line cursor h l", "previous / next hunk"],
  ["in the line cursor a", "select the whole hunk"],
  ["in the line cursor Space s", "stage · u unstage the line or the v range"],
  ["in the line cursor Esc q", "back to the file list"],
  ["Space", "select: stage (files) · check out a branch, commit or tag · apply a stash"],
  ["u", "unstage · upstream menu (branches)"],
  ["x", "discard the selection, after confirming"],
  ["d", "discard menu (files) · drop a commit · delete a branch, tag or stash row"],
  ["a", "stage everything, or unstage it all again"],
  ["D", "reset menu: nuke the tree, discard either half, or soft / mixed / hard reset"],
  ["v", "range select (files)"],
  ["c", "commit (files) · copy a ref name · checkout by name (branches) · fixup message (commits)"],
  ["C", "commit with the editor (files) · copy a commit"],
  ["V", "paste a copied commit (commits, reflog)"],
  ["r", "reword a commit · rebase onto a branch · refetch (files)"],
  ["M n", "merge / create a branch"],
  ["T", "tag the branch or commit under the cursor"],
  ["t", "revert a commit with a new commit (commits)"],
  ["s f", "squash / fixup a commit into the one below it"],
  ["p", "cherry-pick the commit · prune missing worktrees · pull --ff-only"],
  ["A", "amend the top commit with the staged changes"],
  ["g", "reset menu: mixed / soft / hard (commits)"],
  ["i", "interactive rebase from the commit · ignore the file (files)"],
  ["e", "stop the rebase on the commit · open the file in $EDITOR"],
  ["f", "fetch (files) · fast-forward a branch (branches)"],
  ["F", "fetch · force checkout (branches)"],
  ["P", "push the tag under the cursor (tags) · else the branch"],
  ["N", "move the row to a new branch · open the worktree in a new session"],
  ["+", "half screen: give the panes the bottom half"],
  ["W", "split the diff into old and new columns"],
  ["w", "commit the index without running the hooks"],
  ["S", "stash options (files) · squash the commit and everything above it"],
  ["H L", "scroll the diff sideways"],
  ["z Ctrl-z", "undo / redo the last write by moving HEAD back"],
  ["Ctrl-g", "toggle the window, from here or the session"],
  ["Esc q i", "back to the session · no leader chords in here"],
];

export function gitHelpItems(panel: string): PickerItem[] {
  const label = panel || "files";
  const hint = GIT_HELP_ROWS.find(([key]) => key === label)?.[1] ?? GIT_HELP_ROWS[0][1];
  const rows: Array<[string, string]> = [[label, hint], ...GIT_HELP_ROWS.slice(9)];
  return rows.map(([key, what]) => ({
    value: key,
    label: key,
    detail: what,
    preview: `${key}\n\n${what}`,
  }));
}

export function diffPreviewTail(preview: string, keep = 24): string {
  const lines = preview.split("\n");
  if (lines.length <= keep) return preview;
  // TUI overlay_draw: keep the pane height but reserve its last row for the
  // hidden-line marker, which counts every line it replaces.
  const shown = Math.max(keep - 1, 0);
  const hidden = lines.length - shown;
  return `${lines.slice(0, shown).join("\n")}\n… ${hidden} more line(s) · Enter opens the full diff`;
}

export function previewTail(preview: string, maxLines = 24): string {
  const lines = preview.split("\n");
  return lines.length <= maxLines ? preview : lines.slice(lines.length - maxLines).join("\n");
}

export function previewHead(preview: string, maxLines = 24): string {
  const lines = preview.split("\n");
  return lines.length <= maxLines ? preview : lines.slice(0, maxLines).join("\n");
}

export function defaultCommandCatalog(
  custom: Parameters<typeof mergeCommandCatalog>[0],
  plugin: Parameters<typeof mergeCommandCatalog>[1],
  includeWeb = false,
  extra: readonly CommandDef[] = [],
): CommandDef[] {
  return mergeCommandCatalog(custom, plugin, { includeWeb, extra });
}