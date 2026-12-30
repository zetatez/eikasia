import { useEffect, useMemo, useRef, useState } from "react";
import { COMMAND_HEADER_MARK, type CommandDef } from "../commands";
import { useCommandRunner } from "../commandRunner";
import { commandKeyHint, resolveKeymap } from "../keymap";
import { Panel } from "./Panel";
import {
  commandItems,
  filteredItemsScored,
  isHeaderItem,
  type PickerItem,
} from "../features/pickerModel";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";

interface PaletteRow {
  item: PickerItem;
  header: boolean;
  command: CommandDef | null;
}

/** Rebuild category headers around the fuzzy-ranked command rows. */
function paletteRows(
  items: PickerItem[],
  byValue: Map<string, CommandDef>,
  query: string,
): PaletteRow[] {
  const row = (item: PickerItem): PaletteRow => ({
    item,
    header: isHeaderItem(item),
    command: isHeaderItem(item) ? null : byValue.get(item.value) ?? null,
  });
  if (!query.trim()) return items.map(row);
  const categoryOf = new Map<string, string>();
  let category = "";
  for (const item of items) {
    if (isHeaderItem(item)) category = item.label;
    else categoryOf.set(item.value, category);
  }
  const { rows } = filteredItemsScored("commands", items, query);
  const out: PaletteRow[] = [];
  let previous = "";
  for (const index of rows) {
    const item = items[index];
    if (!item || isHeaderItem(item)) continue;
    const group = categoryOf.get(item.value) ?? "";
    if (group !== previous) {
      out.push(
        row({
          value: `${COMMAND_HEADER_MARK}${group}`,
          label: group,
          detail: "",
          preview: "",
        }),
      );
      previous = group;
    }
    out.push(row(item));
  }
  return out;
}

export function CommandPalette() {
  const open = useRuntimeSelector((state) => state.ui.paletteOpen);
  if (!open) return null;
  // Mount the command catalog/filter tree only while the palette is open, so
  // the closed palette does not subscribe to session/catalog updates.
  return <OpenCommandPalette />;
}

function OpenCommandPalette() {
  const activePanel = useRuntimeSelector((state) => state.ui.panel);
  const config = useRuntimeSelector((state) => state.config);
  const keymap = useMemo(() => resolveKeymap(config), [config]);
  const { dispatch, closePanel } = useRuntimeActions();
  const { runCommand, activeSession, catalog } = useCommandRunner();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const byValue = useMemo(
    () => new Map(catalog.map((command) => [command.name, command])),
    [catalog],
  );
  const items = useMemo(() => commandItems(catalog), [catalog]);
  const rows = useMemo(() => paletteRows(items, byValue, query), [items, byValue, query]);
  const selectable = useMemo(() => rows.filter((row) => !row.header), [rows]);
  const selected = selectable[Math.min(index, Math.max(0, selectable.length - 1))] ?? null;

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(".palette-item.active");
    active?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const close = () => dispatch({ type: "ui/patch", patch: { paletteOpen: false } });

  const execute = (commandId: string) => {
    close();
    // If a modal panel is open behind the palette, close it before switching.
    if (activePanel && activePanel !== commandId) closePanel();
    void runCommand(commandId);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((value) => (selectable.length ? (value + 1) % selectable.length : 0));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((value) => (selectable.length ? (value - 1 + selectable.length) % selectable.length : 0));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected?.command) execute(selected.command.name);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
    }
  };

  let selectableIndex = -1;
  return (
    <Panel
      title="Command palette"
      subtitle={
        activeSession
          ? `Runs against ${activeSession.name}`
          : "No focused thread — commands that need one will say so"
      }
      size="wide"
      onClose={close}
      footer={
        <span className="muted small">
          {selectable.length} commands · <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> run ·{" "}
          <kbd>Esc</kbd> close
        </span>
      }
    >
      <div className="palette-panel">
        <input
          ref={inputRef}
          data-autofocus
          className="search-input full"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Filter commands…"
          aria-label="Search commands"
          aria-controls="palette-list"
          aria-activedescendant={selected ? `palette-${selected.item.value}` : undefined}
        />
        <div className="palette-list" id="palette-list" ref={listRef} role="listbox">
          {selectable.length === 0 ? (
            <p className="palette-empty muted">No commands match “{query}”.</p>
          ) : null}
          {rows.map((row) => {
            if (row.header) {
              return (
                <div
                  key={row.item.value}
                  className="palette-item palette-header"
                  role="presentation"
                  data-category={row.item.value}
                >
                  <span className="palette-item-main">
                    <strong>{row.item.label}</strong>
                  </span>
                </div>
              );
            }
            selectableIndex += 1;
            const active = row === selected;
            const command = row.command;
            const keyHint = command
              ? commandKeyHint(keymap, command.name) || command.keys
              : "";
            return (
              <button
                key={row.item.value}
                id={`palette-${row.item.value}`}
                type="button"
                role="option"
                aria-selected={active}
                className={`palette-item ${active ? "active" : ""}`}
                onMouseEnter={() => setIndex(selectableIndex)}
                onClick={() => {
                  if (command) execute(command.name);
                }}
              >
                <span className="palette-item-main">
                  <strong>{command?.label ?? row.item.label}</strong>
                  {row.item.detail ? (
                    <span className="muted small">{row.item.detail}</span>
                  ) : null}
                </span>
                <span className="palette-item-meta">
                  {command?.web ? <span className="badge badge-neutral">web</span> : null}
                  <code className="mono small">/{command?.slash ?? row.item.value}</code>
                  {keyHint ? <kbd>{keyHint}</kbd> : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}
