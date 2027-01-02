import type { CustomCommand, PluginCommandInfo } from "../../clients/ts/src/index.ts";

export interface CommandDef {
  id: string;
  name: string;
  args: string;
  label: string;
  hint: string;
  description: string;
  slash: string;
  keys: string;
  needsArg: boolean;
  web?: boolean;
  /** TUI-compatible metadata. */
  template?: string;
  agent?: string | null;
  model?: string | null;
  action?: boolean;
  source?: "builtin" | "custom" | "plugin" | "web";
  plugin?: string;
  aliases?: string[];
}

export const CODE_REVIEW_TEMPLATE = `Review the current changes for correctness, regressions and missing tests.

Start by running \`git diff HEAD --no-color --no-ext-diff\` (and \`git status --short\`). Read the surrounding code when the diff alone is not enough. Do not modify files.

Only flag issues introduced or worsened by this change; pre-existing problems are out of scope unless the diff exposes them. Report findings grouped by severity (blocking, important, nit). For each finding give \`path:line\`, what is wrong, why it matters, and a concrete fix. If you find nothing, say so explicitly and list what you checked plus residual risks. Focus on: $ARGUMENTS`;

export const SECURITY_REVIEW_TEMPLATE = `Perform a security review of the current changes.

Start with \`git diff HEAD --no-color --no-ext-diff\` and \`git status --short\`. Trace untrusted input to sensitive sinks, and check for command injection, path traversal, unsafe deserialization, secret leakage, weak file permissions, SSRF, and authorization gaps. Also look at new dependencies and network calls. Do not modify files.

Report findings grouped by severity (critical, high, medium, low) with \`path:line\`, the attack path, impact, and a concrete remediation. If a suspected issue is not exploitable, say why. Focus on: $ARGUMENTS`;

export const SIMPLIFY_TEMPLATE = `Simplify the code I just changed without changing behaviour.

Run \`git diff HEAD --no-color --no-ext-diff\` first. Look for duplicated logic, unnecessary indirection, dead code, over-general abstractions, and error handling that is more complex than the failure deserves. Prefer deleting code over adding it. Keep the public API and observable behaviour unchanged.

Make the edits, then run the relevant formatter, build and tests. Report what you removed or merged and the exact commands you ran. Scope hint: $ARGUMENTS`;

export const VERIFY_TEMPLATE = `Verify the current change end to end.

1. Inspect the diff with \`git diff HEAD --no-color --no-ext-diff\`.
2. Identify the affected crates/modules and the narrowest meaningful checks.
3. Run the formatter check, build/clippy and the relevant tests. Add a focused test if the change has no coverage and the behaviour is testable.
4. If the project has a runnable app or CLI, exercise the changed path and capture the output.
5. Report each command with its result. Do not claim success without evidence; state explicitly what could not be verified and why.

Scope hint: $ARGUMENTS`;

interface BuiltinInput {
  name: string;
  args?: string;
  description: string;
  label: string;
  keys?: string;
  template?: string;
}

function builtin(input: BuiltinInput): CommandDef {
  const args = input.args ?? "";
  const needsArg = args.includes("<") || args === "[query]";
  return {
    id: input.name,
    name: input.name,
    args,
    label: input.label,
    hint: input.description,
    description: input.description,
    slash: input.name,
    keys: input.keys ?? "",
    needsArg,
    source: "builtin",
    template: input.template,
    agent: null,
    model: null,
    action: false,
  };
}

/** TUI built-ins in menu order, matching crates/eikasia-tui builtin_commands(). */
export const BUILTIN_COMMANDS: CommandDef[] = [
  builtin({ name: "help", args: "[query]", description: "search the key and command reference", label: "Help" }),
  builtin({ name: "new", description: "create an empty session and open it in a new pane", label: "New thread" }),
  builtin({ name: "new-worktree", args: "[name]", description: "move this session into a new git worktree", label: "New worktree" }),
  builtin({ name: "ready", description: "queue this worktree for rebase, tests and merge", label: "Ready for integration" }),
  builtin({ name: "integrate", description: "show this session's integration state", label: "Integration state" }),
  builtin({ name: "fzf", description: "browse and insert workspace files", label: "Find files" }),
  builtin({ name: "grep", args: "[query]", description: "search file contents and insert @path:line", label: "Search contents" }),
  builtin({ name: "processes", description: "list and inspect background processes", label: "Processes" }),
  builtin({ name: "voice", args: "[on|off|file PATH]", description: "dictate with the microphone, or transcribe an audio file", label: "Voice dictation" }),
  builtin({ name: "approvals", description: "open the approval inbox", label: "Approval inbox" }),
  builtin({ name: "project", description: "open the project board and its coordinator", label: "Project coordinator" }),
  builtin({ name: "tasks", description: "routed tasks of this project · r route · x cancel", label: "Tasks" }),
  builtin({ name: "abort", description: "abort the focused session's running turn", label: "Abort turn" }),
  builtin({ name: "clear", description: "delete this session's history, context and memory", label: "Clear context" }),
  builtin({ name: "compact", description: "summarize the history to free context", label: "Compact context" }),
  builtin({ name: "btw", args: "<question>", description: "ask a one-off question without touching history", label: "By the way" }),
  builtin({ name: "side", args: "[session-id|off]", description: "peek at a sub-agent transcript without leaving this session", label: "Peek at sub-agent" }),
  builtin({ name: "copy", args: "[all]", description: "copy the last answer, or the whole transcript, to the clipboard", label: "Copy answer" }),
  builtin({ name: "cd", args: "[path]", description: "change the session cwd, with directory completion", label: "Change directory" }),
  builtin({ name: "init", description: "draft an AGENTS.md for this workspace", label: "Draft AGENTS.md" }),
  builtin({ name: "sessions", description: "focus an open session or open it in a new pane", label: "Threads" }),
  builtin({ name: "projects", description: "browse sessions by working directory, newest first", label: "Projects" }),
  builtin({ name: "model", args: "[id]", description: "search providers/models and switch this session", label: "Model" }),
  builtin({ name: "model-plan", args: "[id]", description: "choose the model used by this session's Plan-mode turns", label: "Plan model" }),
  builtin({ name: "agents", args: "[name]", description: "choose the session's primary agent", label: "Agent" }),
  builtin({ name: "subagents", args: "[n|limit]", description: "monitor live sub-agents or set the max parallel spawn_agent calls", label: "Subagents" }),
  builtin({ name: "mcp", description: "browse MCP servers; Space toggles the highlighted one on or off", label: "MCP servers" }),
  builtin({ name: "plugins", args: "[name|logs|doctor|start|stop|restart|enable|disable|uninstall|set|open|action|act|pick]", description: "inspect plugins, logs/doctor, lifecycle, settings and UI panels", label: "Plugins" }),
  builtin({ name: "reload", description: "re-read the daemon config files", label: "Reload config" }),
  builtin({ name: "config", description: "open the config in $EDITOR, in a window of this terminal", label: "Config file" }),
  builtin({ name: "math", args: "[on|off|reload|status]", description: "show or change display-math image rendering", label: "Math rendering" }),
  builtin({ name: "timeline", description: "search this session's user input history and jump", label: "Timeline" }),
  builtin({ name: "archive", description: "hide this session from the picker", label: "Archive thread" }),
  builtin({ name: "delete", description: "delete the focused session immediately", label: "Delete thread" }),
  builtin({ name: "rewind", args: "[n|chat|files]", description: "roll back to an earlier checkpoint (conversation, files or both)", label: "Rewind checkpoint" }),
  builtin({ name: "revert", args: "[n|e<seq>]", description: "remove one request, roll back only its file changes and put the text back in the prompt", label: "Revert request" }),
  builtin({ name: "redo", description: "restore the most recently rewound turn and its files", label: "Redo undo" }),
  builtin({ name: "context", args: "[all]", description: "show the context token ledger and budget", label: "Context" }),
  builtin({ name: "stats", description: "plot context pressure, cache reuse, tool latency and patch size", label: "Stats & doctor" }),
  builtin({ name: "effort", args: "[level]", description: "set reasoning effort from this model's variants; empty opens a picker", label: "Reasoning effort" }),
  builtin({ name: "interrupt", args: "[always|focused|never]", description: "choose when approval and question cards may interrupt you", label: "Interrupt policy" }),
  builtin({ name: "rename", args: "<name>", description: "rename this session", label: "Rename thread" }),
  builtin({ name: "diff", args: "[staged]", description: "browse changed files with per-file diff previews", label: "Workspace diff" }),
  builtin({ name: "doctor", description: "show daemon and config diagnostics", label: "Doctor report" }),
  builtin({ name: "share", args: "[stop]", description: "create a web link where guests can read and continue this session", label: "Share link" }),
  builtin({ name: "goal", args: "[text|done|reopen|clear]", description: "set a goal that persists across turns", label: "Goal" }),
  builtin({ name: "loop", args: "[interval prompt|stop]", description: "repeat a prompt on an interval while the session is idle", label: "Loop prompt" }),
  builtin({ name: "schedule", args: "[when prompt|stop [id]]", description: "run a prompt once at +duration or HH:MM", label: "One-shot schedule" }),
  builtin({ name: "code-review", args: "[focus]", description: "review the current diff for correctness and tests", label: "Code review", template: CODE_REVIEW_TEMPLATE }),
  builtin({ name: "security-review", args: "[focus]", description: "audit the current diff for security issues", label: "Security review", template: SECURITY_REVIEW_TEMPLATE }),
  builtin({ name: "simplify", args: "[scope]", description: "simplify the changed code without changing behaviour", label: "Simplify changes", template: SIMPLIFY_TEMPLATE }),
  builtin({ name: "verify", args: "[scope]", description: "verify the change with builds, tests and a live check", label: "Verify change", template: VERIFY_TEMPLATE }),
  builtin({ name: "skills", args: "[name] [args]", description: "browse skills; Enter inserts @name instead of the body", label: "Skills" }),
  builtin({ name: "todos", description: "browse the model's task list", label: "Todos" }),
  builtin({ name: "image", args: "[path|clear]", description: "search images to attach, or attach a path directly", label: "Attach images" }),
  builtin({ name: "colorscheme", description: "choose a colorscheme with live preview", label: "Colorscheme" }),
  builtin({ name: "editor", args: "[vim|plain]", description: "switch the prompt editor: Vim modal, or plain with arrow keys and Ctrl chords", label: "Prompt editor" }),
  builtin({ name: "perm", args: "[chat|plan|build|auto|full]", description: "choose the session permission mode in a search picker", label: "Mode" }),
  builtin({ name: "fork", args: "[name]", description: "fork this session; empty opens a picker to fork before a user message", label: "Fork thread" }),
  builtin({ name: "branch", args: "[name]", description: "fork this session and switch this pane to the new branch", label: "Branch thread" }),
  builtin({ name: "exit", description: "save the draft and quit eikasia", label: "Exit" }),
  builtin({ name: "q", description: "save the draft and quit eikasia", label: "Quit" }),
  builtin({ name: "close", description: "save the draft and close this session (quits on the last pane)", label: "Close pane" }),
];

/** Web-only entry points kept out of the TUI-compatible command menu. */
export const WEB_COMMANDS: CommandDef[] = [
  { id: "open", name: "open", args: "", label: "Open project", hint: "browse folders and start a thread there", description: "browse folders and start a thread there", slash: "open", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "git", name: "git", args: "", label: "Git", hint: "lazygit-style status, diff, stage, commit and branches", description: "lazygit-style status, diff, stage, commit and branches", slash: "git", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "terminal", name: "terminal", args: "", label: "Terminal panel", hint: "interactive shell in this thread's workspace", description: "interactive shell in this thread's workspace", slash: "terminal", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "details", name: "details", args: "", label: "Thread details", hint: "workspace, worktree, todos, goal and timeline", description: "workspace, worktree, todos, goal and timeline", slash: "details", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "search", name: "search", args: "", label: "Search transcript", hint: "filter the conversation by text", description: "filter the conversation by text", slash: "search", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "export", name: "export", args: "", label: "Export thread", hint: "self-contained JSON for thread import", description: "self-contained JSON for thread import", slash: "export", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "import-session", name: "import", args: "", label: "Import thread", hint: "import a thread export JSON", description: "import a thread export JSON", slash: "import", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "worktree", name: "worktree", args: "", label: "Worktree", hint: "create or remove a git worktree for this thread", description: "create or remove a git worktree for this thread", slash: "worktree", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "integrations", name: "integrations", args: "", label: "Integrations", hint: "ready/merge queue and worktree integration", description: "ready/merge queue and worktree integration", slash: "integrations", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "schedules", name: "schedules", args: "", label: "Schedules", hint: "looping and one-shot prompts", description: "looping and one-shot prompts", slash: "schedules", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "shares", name: "shares", args: "", label: "Shares", hint: "manage guest read-only share links", description: "manage guest read-only share links", slash: "shares", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "settings", name: "settings", args: "", label: "Settings", hint: "theme, text size and keys", description: "theme, text size and keys", slash: "settings", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "theme", name: "theme", args: "", label: "Toggle theme", hint: "dark · light", description: "dark · light", slash: "theme", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "text-larger", name: "larger", args: "", label: "Conversation text larger", hint: "increase transcript font size", description: "increase transcript font size", slash: "larger", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "text-smaller", name: "smaller", args: "", label: "Conversation text smaller", hint: "decrease transcript font size", description: "decrease transcript font size", slash: "smaller", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "cycle-layout", name: "layout", args: "[name]", label: "Cycle layout", hint: "step through enabled TUI layouts", description: "step through enabled TUI layouts", slash: "layout", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "toggle-rail", name: "sidebar", args: "", label: "Toggle sidebar", hint: "show or hide the thread sidebar", description: "show or hide the thread sidebar", slash: "sidebar", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "palette", name: "palette", args: "", label: "Command palette", hint: "run any command without a shortcut", description: "run any command without a shortcut", slash: "palette", keys: "", needsArg: false, web: true, source: "web", action: false },
  { id: "pairing", name: "pair", args: "", label: "Pairing", hint: "pairing codes and client tokens", description: "pairing codes and client tokens", slash: "pair", keys: "", needsArg: false, web: true, source: "web", action: false },
];

/** Static export used by help and fallback lookups. */
export const COMMANDS: CommandDef[] = [...BUILTIN_COMMANDS, ...WEB_COMMANDS];

export const TUI_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["quit", "q"],
  ["undo", "rewind"],
  ["files", "fzf"],
  ["status", "stats"],
];

/** Old slash spellings map to their canonical command. */
export function commandAlias(name: string): string | null {
  const lower = name.toLowerCase();
  const match = TUI_ALIASES.find(([alias]) => alias === lower);
  return match ? match[1] : null;
}

function customToDef(command: CustomCommand): CommandDef {
  return {
    id: command.name,
    name: command.name,
    args: "",
    label: command.name,
    hint: command.description,
    description: command.description,
    slash: command.name,
    keys: "",
    needsArg: false,
    source: "custom",
    template: command.template,
    agent: command.agent ?? null,
    model: command.model ?? null,
    action: false,
  };
}

function pluginToDef(command: PluginCommandInfo): CommandDef {
  return {
    id: command.name,
    name: command.name,
    args: command.args,
    label: command.name,
    hint: command.description,
    description: command.description,
    slash: command.name,
    keys: "",
    needsArg: Boolean(command.args),
    source: "plugin",
    plugin: command.plugin,
    template: command.action ? undefined : command.prompt,
    agent: null,
    model: null,
    action: command.action,
  };
}

/**
 * Merge built-ins with custom commands and plugin commands using the TUI
 * precedence rules: custom replaces a same-name built-in, and plugin commands
 * only append when the name is still free.
 */
export function mergeCommandCatalog(
  custom: readonly CustomCommand[] = [],
  plugin: readonly PluginCommandInfo[] = [],
  options: { includeWeb?: boolean; extra?: readonly CommandDef[] } = {},
): CommandDef[] {
  const commands = BUILTIN_COMMANDS.map((command) => ({ ...command }));
  for (const item of custom) {
    const spec = customToDef(item);
    const index = commands.findIndex((entry) => entry.name === spec.name);
    if (index >= 0) commands[index] = spec;
    else commands.push(spec);
  }
  for (const item of plugin) {
    const spec = pluginToDef(item);
    if (!commands.some((entry) => entry.name === spec.name)) commands.push(spec);
  }
  for (const spec of options.extra ?? []) {
    if (!commands.some((entry) => entry.name === spec.name)) commands.push(spec);
  }
  if (options.includeWeb) commands.push(...WEB_COMMANDS.map((command) => ({ ...command })));
  return commands;
}

export function findCommandInCatalog(
  catalog: readonly CommandDef[],
  name: string,
): CommandDef | null {
  const typed = name.trim();
  if (!typed) return null;
  const exact = catalog.find((command) => command.name === typed);
  if (exact) return exact;
  const canonical = commandAlias(typed);
  if (canonical) {
    const target = catalog.find((command) => command.name === canonical);
    if (target) return target;
  }
  // Web-only names are accepted as a fallback, never as aliases.
  const web = WEB_COMMANDS.find((command) => command.name === typed.toLowerCase());
  return web ?? null;
}

export function parseSlashInCatalog(
  catalog: readonly CommandDef[],
  text: string,
): { command: CommandDef; argument: string; typed: string; prefix: "/" | ":" } | null {
  const rest = text.trimStart();
  const prefix = rest.startsWith("/") ? "/" : rest.startsWith(":") ? ":" : null;
  if (!prefix) return null;
  const body = rest.slice(1);
  const match = body.match(/^(\S*)\s*([\s\S]*)$/);
  if (!match) return null;
  const typed = match[1];
  if (!typed) return null;
  const argument = match[2].trim();
  const command = findCommandInCatalog(catalog, typed);
  return command ? { command, argument, typed, prefix } : null;
}

export function parseSlash(
  text: string,
): { command: CommandDef; argument: string; prefix: "/" | ":" } | null {
  const parsed = parseSlashInCatalog(COMMANDS, text);
  return parsed
    ? { command: parsed.command, argument: parsed.argument, prefix: parsed.prefix }
    : null;
}

export function commandLabel(command: Pick<CommandDef, "name" | "args">, prefix = "/"): string {
  return command.args ? `${prefix}${command.name} ${command.args}` : `${prefix}${command.name}`;
}

export const COMMAND_HEADER_MARK = "\u0001";
export const isCommandHeader = (value: string): boolean => value.startsWith(COMMAND_HEADER_MARK);

export type CommandCategory =
  | "common"
  | "files & search"
  | "conversation"
  | "sessions"
  | "tools"
  | "review"
  | "settings"
  | "custom";

const CATEGORY_ORDER: CommandCategory[] = [
  "common",
  "files & search",
  "conversation",
  "sessions",
  "tools",
  "review",
  "settings",
  "custom",
];

export function commandCategory(name: string): CommandCategory {
  switch (name) {
    case "help":
    case "fzf":
    case "grep":
    case "sessions":
    case "abort":
    case "perm":
      return "common";
    case "diff":
    case "image":
      return "files & search";
    case "btw":
    case "clear":
    case "compact":
    case "context":
    case "stats":
    case "goal":
    case "init":
    case "loop":
    case "redo":
    case "rewind":
    case "revert":
    case "schedule":
    case "timeline":
    case "side":
    case "copy":
      return "conversation";
    case "new":
    case "new-worktree":
    case "ready":
    case "integrate":
    case "cd":
    case "projects":
    case "rename":
    case "archive":
    case "delete":
    case "fork":
    case "branch":
    case "close":
    case "exit":
    case "q":
      return "sessions";
    case "processes":
    case "approvals":
    case "agents":
    case "mcp":
    case "plugins":
    case "skills":
    case "subagents":
    case "todos":
    case "voice":
    case "tasks":
    case "project":
      return "tools";
    case "code-review":
    case "security-review":
    case "simplify":
    case "verify":
      return "review";
    case "effort":
    case "colorscheme":
    case "config":
    case "doctor":
    case "math":
    case "model":
    case "model-plan":
    case "reload":
    case "share":
    case "interrupt":
    case "editor":
      return "settings";
    default:
      return "custom";
  }
}

export interface CommandPickerRow {
  value: string;
  label: string;
  detail: string;
  preview: string;
  header: boolean;
}

/** Rows for the TUI-compatible commands picker: stable category sort + headers. */
export function commandPickerItems(catalog: readonly CommandDef[]): CommandPickerRow[] {
  const indexed = catalog.map((command, index) => ({ command, index }));
  indexed.sort((a, b) => {
    const left = CATEGORY_ORDER.indexOf(commandCategory(a.command.name));
    const right = CATEGORY_ORDER.indexOf(commandCategory(b.command.name));
    if (left !== right) return left - right;
    return a.index - b.index;
  });
  const rows: CommandPickerRow[] = [];
  let current: CommandCategory | null = null;
  for (const { command } of indexed) {
    const category = commandCategory(command.name);
    if (current !== category) {
      rows.push({
        value: `${COMMAND_HEADER_MARK}${category}`,
        label: category,
        detail: "",
        preview: "",
        header: true,
      });
      current = category;
    }
    const label = commandLabel(command, "/");
    rows.push({
      value: command.name,
      label,
      detail: command.description,
      preview: `${label}\n\n${command.description}`,
      header: false,
    });
  }
  return rows;
}

export function filteredCommands(query: string, catalog: readonly CommandDef[] = COMMANDS): CommandDef[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...catalog];
  return catalog.filter(
    (command) =>
      command.label.toLowerCase().includes(needle) ||
      command.slash.toLowerCase().includes(needle) ||
      command.hint.toLowerCase().includes(needle) ||
      command.name.toLowerCase().includes(needle),
  );
}

export function findCommand(name: string): CommandDef | null {
  return findCommandInCatalog(COMMANDS, name);
}

/** Expand `$ARGUMENTS` and `$1`..`$9`, matching eikasia_core::expand_command. */
export function expandTemplate(template: string, args: string): string {
  const tokens = tokenizeArguments(args);
  let highest = 0;
  for (let index = 9; index >= 1; index--) {
    if (template.includes(`$${index}`)) {
      highest = index;
      break;
    }
  }
  let out = template.replaceAll("$ARGUMENTS", args);
  const usedArguments = template.includes("$ARGUMENTS");
  if (highest > 0) {
    for (let index = 1; index <= highest; index++) {
      const value =
        index === highest
          ? tokens.slice(index - 1).join(" ")
          : tokens[index - 1] ?? "";
      out = out.replaceAll(`$${index}`, value);
    }
  } else if (!usedArguments && args.trim()) {
    if (!out.endsWith("\n")) out += "\n";
    out += `\n${args}`;
  }
  return out;
}

export function tokenizeArguments(args: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of args) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/** Parse `30s`, `10m`, `2h`, `1h30m`, `1d`, or bare seconds. */
export function parseDuration(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let total = 0;
  let number = 0;
  let digits = false;
  for (const ch of trimmed) {
    if (ch >= "0" && ch <= "9") {
      number = number * 10 + (ch.charCodeAt(0) - 48);
      digits = true;
      continue;
    }
    const scale = ch === "s" ? 1 : ch === "m" ? 60 : ch === "h" ? 3600 : ch === "d" ? 86400 : null;
    if (scale === null || !digits) return null;
    total += number * scale;
    number = 0;
    digits = false;
  }
  if (digits) total += number;
  return total > 0 ? total : null;
}

/** Parse `+30m`, `30m` or `HH:MM` (today, or tomorrow once passed). */
export function parseScheduleAt(text: string, now = new Date()): number | null {
  const trimmed = text.trim();
  if (trimmed.startsWith("+")) {
    const seconds = parseDuration(trimmed.slice(1));
    return seconds === null ? null : now.getTime() + seconds * 1000;
  }
  if (trimmed.includes(":")) {
    const [hourText, minuteText, ...rest] = trimmed.split(":");
    if (rest.length > 0 || !/^\d+$/.test(hourText) || !/^\d+$/.test(minuteText)) return null;
    const hour = Number(hourText);
    const minute = Number(minuteText);
    if (hour > 23 || minute > 59) return null;
    const at = new Date(now);
    at.setHours(hour, minute, 0, 0);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  const seconds = parseDuration(trimmed);
  return seconds === null ? null : now.getTime() + seconds * 1000;
}

function percentDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function normalizeImagePath(raw: string, cwd: string, exists?: (path: string) => boolean): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let path: string;
  let expanded = false;
  if (trimmed.startsWith("file://")) {
    let uri = trimmed.slice("file://".length);
    if (uri.startsWith("localhost")) uri = uri.slice("localhost".length);
    path = percentDecode(uri);
    expanded = true;
  } else if (trimmed.startsWith("~/")) {
    // The browser cannot resolve the daemon user's home directory reliably;
    // keep the expanded-looking path as-is and let the daemon reject it.
    path = trimmed;
    expanded = true;
  } else {
    path = trimmed.startsWith("/") ? trimmed : `${cwd.replace(/\/+$/, "")}/${trimmed}`;
  }
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  if (!["png", "jpg", "jpeg", "gif", "webp"].includes(extension)) return null;
  if (exists && !exists(path)) return null;
  return expanded ? path : trimmed;
}

/** Parse `/image PATH...` command arguments the same way as the TUI. */
export function parseImagePaths(text: string, cwd: string): string[] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!trimmed.includes("\n")) {
    const single = normalizeImagePath(trimmed, cwd);
    if (single) return [single];
  }
  const tokens = tokenizeArguments(trimmed);
  if (tokens.length === 0) return null;
  const paths: string[] = [];
  for (const token of tokens) {
    const normalized = normalizeImagePath(token, cwd);
    if (!normalized) return null;
    paths.push(normalized);
  }
  return paths;
}

export function shellWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      started = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        words.push(current);
        current = "";
        started = false;
      }
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

export const COMMAND_BY_ID: Record<string, CommandDef> = Object.fromEntries(
  COMMANDS.map((command) => [command.id, command]),
);