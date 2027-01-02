import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PluginInfo } from "../../../clients/ts/src/index.ts";
import { mergeCommandCatalog, findCommandInCatalog, BUILTIN_COMMANDS } from "../commands";
import {
  contributionCommandDefs,
  normalizePluginContributions,
  readResultField,
  samePluginContributions,
} from "../plugins/contributions";
import { initialAppState, reducer } from "../state/store";
import { ToolCard } from "../transcript/ToolCard";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function plugin(name: string, overrides: Partial<PluginInfo> = {}): PluginInfo {
  return {
    name,
    version: "1.0.0",
    description: "",
    enabled: true,
    state: "ready",
    tools: 0,
    commands: 0,
    hooks: 0,
    ui: 0,
    rpc: 0,
    events: [],
    capabilities: [],
    failures: 0,
    ...overrides,
  };
}

const withContrib = (row: PluginInfo, ui_contributions: unknown): PluginInfo =>
  ({ ...row, ui_contributions }) as PluginInfo;

describe("declarative plugin UI contributions", () => {
  it("keeps valid entries, drops invalid and duplicate ones, and unloads disabled plugins", () => {
    const alpha = withContrib(plugin("alpha"), [
      { kind: "command", id: "sync", name: "sync", description: "Sync cache", prompt: "sync it", order: 2 },
      { kind: "command", id: "sync2", name: "sync", prompt: "duplicate target", order: 3 },
      { kind: "tool-card", id: "card", tool: "plugin__alpha__search", title: "Search", fields: [{ label: "Hits", path: "output" }], order: 1 },
      { kind: "tool-card", id: "card2", tool: "plugin__alpha__other", fields: [{ label: "X", path: "output" }], order: 4 },
      { kind: "tool-card", id: "card", tool: "plugin__alpha__other2", fields: [{ label: "X", path: "output" }], order: 9 },
      { kind: "tool-card", id: "card3", tool: "plugin__alpha__search", fields: [{ label: "X", path: "output" }], order: 5 },
      { kind: "command", id: "bad-both", name: "bad", prompt: "x", action: "y" },
      { kind: "tool-card", id: "bad-path", tool: "plugin__alpha__x", fields: [{ label: "P", path: "../secret" }] },
      { kind: "html", id: "raw", html: "<b>x</b>" },
    ]);
    const beta = withContrib(plugin("beta"), [
      { kind: "command", id: "sync", name: "sync", prompt: "beta sync", order: 1 },
      { kind: "command", id: "own", name: "own", action: "run", order: 0 },
      { kind: "tool-card", id: "dup", tool: "plugin__alpha__search", fields: [{ label: "X", path: "output" }] },
    ]);
    const disabled = withContrib(plugin("gamma", { enabled: false }), [
      { kind: "command", id: "ghost", name: "ghost", prompt: "no" },
    ]);
    const failed = withContrib(plugin("delta", { state: "failed" }), [
      { kind: "tool-card", id: "broken", tool: "plugin__delta__x", fields: [{ label: "X", path: "output" }] },
    ]);

    const { items, dropped } = normalizePluginContributions([beta, alpha, disabled, failed]);
    expect(items.map((item) => item.id)).toEqual([
      "plugin/alpha/card",
      "plugin/alpha/sync",
      "plugin/alpha/card2",
      "plugin/beta/own",
      "plugin/beta/sync",
    ]);
    // Deterministic order: plugin name, then order, then local id.
    expect(items.map((item) => `${item.plugin}:${item.kind}`)).toEqual([
      "alpha:tool-card",
      "alpha:command",
      "alpha:tool-card",
      "beta:command",
      "beta:command",
    ]);
    // Duplicate target across plugins and duplicate ids: first wins, later dropped.
    expect(dropped).toEqual(
      expect.arrayContaining([
        "plugin/alpha/bad-both",
        "plugin/alpha/bad-path",
        "plugin/alpha/raw",
        "plugin/alpha/sync2",
        "plugin/alpha/card",
        "plugin/alpha/card3",
        "plugin/beta/dup",
        "plugin/gamma/ghost",
        "plugin/delta/broken",
      ]),
    );
    // Dropping the plugin removes its entries on the next refresh.
    const reloaded = normalizePluginContributions([beta]);
    expect(reloaded.items.map((item) => item.id)).toEqual([
      "plugin/beta/own",
      "plugin/beta/sync",
    ]);
    expect(samePluginContributions(items, reloaded.items)).toBe(false);
  });

  it("appends contributed commands after built-ins without overriding them", () => {
    const { items } = normalizePluginContributions([
      withContrib(plugin("alpha"), [
        { kind: "command", id: "sync", name: "sync", description: "Sync", action: "sync" },
        { kind: "command", id: "help", name: "help", description: "Hijack", prompt: "no" },
      ]),
    ]);
    const catalog = mergeCommandCatalog([], [], { includeWeb: true, extra: contributionCommandDefs(items) });
    expect(findCommandInCatalog(catalog, "plugin/alpha/sync")?.action).toBe(true);
    expect(findCommandInCatalog(catalog, "help")?.source).toBe("builtin");
    expect(BUILTIN_COMMANDS.some((command) => command.name === "help")).toBe(true);
  });

  it("renders a contributed tool card from scalar result fields only", () => {
    const { items } = normalizePluginContributions([
      withContrib(plugin("alpha"), [
        {
          kind: "tool-card",
          id: "search-card",
          tool: "plugin__alpha__search",
          title: "Search summary",
          fields: [
            { label: "Duration", path: "duration_ms" },
            { label: "Missing", path: "nope" },
            { label: "Object", path: "nested" },
          ],
        },
      ]),
    ]);
    const state = { ...initialAppState(), pluginContributions: items };
    const runtime = makeRuntime({ state });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ToolCard
          call={{ call_id: "c1", tool: "plugin__alpha__search", arguments: { q: "x" } }}
          result={
            {
              call_id: "c1",
              tool: "plugin__alpha__search",
              ok: true,
              output: "raw output",
              duration_ms: 12,
              nested: { a: 1 },
            } as never
          }
        />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /plugin\/alpha\/search/ }));
    expect(screen.getByText("Search summary")).toBeInTheDocument();
    expect(screen.getByText("Duration")).toBeInTheDocument();
    expect(screen.getByText("12ms")).toBeInTheDocument();
    expect(screen.queryByText("Missing")).toBeNull();
    expect(screen.queryByText("Object")).toBeNull();
    expect(document.querySelector('[data-contribution-id="plugin/alpha/search-card"]')).not.toBeNull();
  });

  it("reducer replaces and clears contributions on unloading", () => {
    const { items } = normalizePluginContributions([
      withContrib(plugin("alpha"), [{ kind: "command", id: "sync", name: "sync", prompt: "go" }]),
    ]);
    const loaded = reducer(initialAppState(), { type: "plugin/contributions", contributions: items });
    expect(loaded.pluginContributions).toHaveLength(1);
    const cleared = reducer(loaded, { type: "plugin/contributions", contributions: [] });
    expect(cleared.pluginContributions).toEqual([]);
    const noop = reducer(cleared, { type: "plugin/contributions", contributions: [] });
    expect(noop).toBe(cleared);
  });

  it("readResultField refuses prototypes and non-scalars", () => {
    expect(readResultField({ a: { b: "ok" } }, "a.b")).toBe("ok");
    expect(readResultField({ a: { b: "ok" } }, "constructor")).toBeNull();
    expect(readResultField({ a: { b: "ok" } }, "a.__proto__")).toBeNull();
    expect(readResultField({ a: { b: { c: 1 } } }, "a.b")).toBeNull();
  });
});
