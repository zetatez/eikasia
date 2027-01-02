import type { PluginInfo } from "../../../clients/ts/src/index.ts";
export type { PluginInfo };

/**
 * Declarative, append-only Web UI extension points submitted by plugins.
 *
 * Plugins never ship JavaScript, React, HTML or URLs: they describe what to
 * show with a small typed record and the host renders it with host components.
 * Every entry has a stable namespaced id (`plugin/<plugin>/<id>`), invalid or
 * duplicate entries are dropped, and contributions of a disabled, stopped or
 * failed plugin are removed.
 */
export interface PluginCommandContribution {
  kind: "command";
  /** Namespaced id: `plugin/<plugin>/<id>`. */
  id: string;
  plugin: string;
  name: string;
  description: string;
  args: string;
  /** Prompt template, or the runtime action name handled by `plugin.command.run`. */
  prompt?: string;
  action?: string;
  /** Ascending tie-breaker inside a plugin. */
  order: number;
}

export interface PluginToolCardField {
  /** Host-owned label text. */
  label: string;
  /** Dotted path into the tool result payload. */
  path: string;
}

export interface PluginToolCardContribution {
  kind: "tool-card";
  /** Namespaced id: `plugin/<plugin>/<id>`. */
  id: string;
  plugin: string;
  /** Full tool name as emitted by the host (`plugin__<plugin>__<tool>`). */
  tool: string;
  title: string;
  fields: PluginToolCardField[];
  order: number;
}

export type PluginUiContribution =
  | PluginCommandContribution
  | PluginToolCardContribution;

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TOOL_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT = 512;
const MAX_FIELDS = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : fallback;
}

function validId(value: string): boolean {
  return KEY_RE.test(value);
}

function validTool(value: string): boolean {
  return TOOL_RE.test(value);
}

function validPath(value: string): boolean {
  return value.length > 0 && value.split(".").every((part) => PATH_SEGMENT_RE.test(part));
}

function orderOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Locale-independent string order, so sorting is identical on every host. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Plugin is usable for contributions when enabled and not failed/stopped. */
export function pluginContributesUi(plugin: PluginInfo): boolean {
  return plugin.enabled === true && plugin.state !== "failed" && plugin.state !== "stopped";
}

export interface NormalizedContributions {
  items: PluginUiContribution[];
  /** Namespaced ids that were dropped (invalid, duplicate, disabled plugin). */
  dropped: string[];
}

function parseEntry(plugin: string, raw: unknown): PluginUiContribution | null {
  if (!isRecord(raw)) return null;
  const localId = text(raw.id);
  if (!validId(localId)) return null;
  const id = `plugin/${plugin}/${localId}`;
  if (!validId(plugin)) return null;
  const order = orderOf(raw.order);

  if (raw.kind === "command") {
    const name = text(raw.name);
    const prompt = text(raw.prompt);
    const action = text(raw.action);
    // Exactly one of prompt and action, and a non-empty command name.
    if (!validId(name) || Boolean(prompt) === Boolean(action)) return null;
    return {
      kind: "command",
      id,
      plugin,
      name,
      description: text(raw.description),
      args: text(raw.args),
      prompt: prompt || undefined,
      action: action || undefined,
      order,
    };
  }

  if (raw.kind === "tool-card") {
    const tool = text(raw.tool);
    // A card may only decorate a tool that belongs to the contributing plugin.
    if (!validTool(tool) || !tool.startsWith(`plugin__${plugin}__`)) return null;
    if (!Array.isArray(raw.fields)) return null;
    const fields: PluginToolCardField[] = [];
    for (const candidate of raw.fields.slice(0, MAX_FIELDS)) {
      if (!isRecord(candidate)) continue;
      const label = text(candidate.label);
      const path = text(candidate.path);
      if (!label || !validPath(path)) continue;
      fields.push({ label, path });
    }
    if (fields.length === 0) return null;
    return {
      kind: "tool-card",
      id,
      plugin,
      tool,
      title: text(raw.title, "Plugin result"),
      fields,
      order,
    };
  }
  return null;
}

/**
 * Validate the contributions of every plugin, in deterministic order:
 * plugin name, then order, then namespaced id. The first entry wins when a
 * command name or tool-card tool target is claimed twice; later ones and
 * invalid records are reported in `dropped` and never reach the host UI.
 */
export function normalizePluginContributions(
  plugins: readonly PluginInfo[],
): NormalizedContributions {
  const dropped: string[] = [];
  const parsed: Array<{ plugin: string; localId: string; entry: PluginUiContribution }> = [];
  for (const plugin of plugins) {
    const rawList = (plugin as PluginInfo & { ui_contributions?: unknown }).ui_contributions;
    if (rawList === undefined) continue;
    if (!Array.isArray(rawList)) {
      dropped.push(`plugin/${plugin.name}/<invalid-list>`);
      continue;
    }
    for (const raw of rawList) {
      const localId = isRecord(raw) ? text(raw.id) : "";
      if (!pluginContributesUi(plugin)) {
        dropped.push(localId ? `plugin/${plugin.name}/${localId}` : `plugin/${plugin.name}/<invalid>`);
        continue;
      }
      const entry = parseEntry(plugin.name, raw);
      if (!entry) {
        dropped.push(localId ? `plugin/${plugin.name}/${localId}` : `plugin/${plugin.name}/<invalid>`);
        continue;
      }
      parsed.push({ plugin: plugin.name, localId, entry });
    }
  }
  parsed.sort((a, b) => {
    const byPlugin = cmp(a.plugin, b.plugin);
    if (byPlugin) return byPlugin;
    if (a.entry.order !== b.entry.order) return a.entry.order - b.entry.order;
    const byId = cmp(a.localId, b.localId);
    if (byId) return byId;
    return cmp(a.entry.kind, b.entry.kind);
  });
  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  const items: PluginUiContribution[] = [];
  for (const { entry } of parsed) {
    if (seenIds.has(entry.id)) {
      dropped.push(entry.id);
      continue;
    }
    const target =
      entry.kind === "command"
        ? `command:${entry.plugin}/${entry.name}`
        : `tool:${entry.tool}`;
    if (seenTargets.has(target)) {
      dropped.push(entry.id);
      continue;
    }
    seenIds.add(entry.id);
    seenTargets.add(target);
    items.push(entry);
  }
  return { items, dropped };
}

/** Read a safe scalar at a dotted path; non-scalars are never rendered. */
export function readResultField(value: unknown, path: string): string | null {
  let cursor: unknown = value;
  for (const part of path.split(".")) {
    if (!isRecord(cursor) || !Object.prototype.hasOwnProperty.call(cursor, part)) return null;
    if (part === "__proto__" || part === "constructor" || part === "prototype") return null;
    cursor = cursor[part];
  }
  if (typeof cursor === "string") return cursor.slice(0, 4096);
  if (typeof cursor === "number" || typeof cursor === "boolean") return String(cursor);
  return null;
}

/** Command contributions appended after built-ins, custom and plugin commands. */
export function contributionCommandDefs(items: readonly PluginUiContribution[]) {
  return items
    .filter((item): item is PluginCommandContribution => item.kind === "command")
    .map((item) => {
      const exposed = `plugin/${item.plugin}/${item.name}`;
      return {
        id: item.id,
        name: exposed,
        args: item.args,
        label: exposed,
        hint: item.description,
        description: item.description,
        slash: exposed,
        keys: "",
        needsArg: Boolean(item.args),
        source: "plugin" as const,
        plugin: item.plugin,
        template: item.action ? undefined : item.prompt,
        agent: null,
        model: null,
        action: Boolean(item.action),
      };
    });
}

export function toolCardContributions(
  items: readonly PluginUiContribution[],
): PluginToolCardContribution[] {
  return items
    .filter((item): item is PluginToolCardContribution => item.kind === "tool-card")
    .slice()
    .sort((a, b) => a.order - b.order || cmp(a.id, b.id));
}

/** First healthy tool-card contribution targeting one exposed tool name. */
export function findToolCardContribution(
  items: readonly PluginUiContribution[],
  tool: string,
): PluginToolCardContribution | null {
  for (const item of items) {
    if (item.kind === "tool-card" && item.tool === tool) return item;
  }
  return null;
}

function sameFields(
  a: readonly PluginToolCardField[],
  b: readonly PluginToolCardField[],
): boolean {
  return (
    a.length === b.length &&
    a.every((field, index) => field.label === b[index].label && field.path === b[index].path)
  );
}

export function samePluginContributions(
  a: readonly PluginUiContribution[],
  b: readonly PluginUiContribution[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    if (
      item.kind !== other.kind ||
      item.id !== other.id ||
      item.plugin !== other.plugin ||
      item.order !== other.order
    ) {
      return false;
    }
    if (item.kind === "command" && other.kind === "command") {
      return (
        item.name === other.name &&
        item.description === other.description &&
        item.args === other.args &&
        item.prompt === other.prompt &&
        item.action === other.action
      );
    }
    if (item.kind === "tool-card" && other.kind === "tool-card") {
      return (
        item.tool === other.tool &&
        item.title === other.title &&
        sameFields(item.fields, other.fields)
      );
    }
    return false;
  });
}
