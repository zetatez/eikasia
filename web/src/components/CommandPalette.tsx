import { useEffect, useMemo, useRef, useState } from "react";
import { filteredCommands } from "../commands";
import { useCommandRunner } from "../commandRunner";
import { useRuntime } from "../state/runtime";

export function CommandPalette() {
  const { state, dispatch, closePanel } = useRuntime();
  const { runCommand, activeSession } = useCommandRunner();
  const open = state.ui.paletteOpen;
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const commands = useMemo(() => filteredCommands(query), [query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>(".palette-item.active");
    active?.scrollIntoView({ block: "nearest" });
  }, [index, open]);

  if (!open) return null;

  const close = () => dispatch({ type: "ui/patch", patch: { paletteOpen: false } });

  const execute = (commandId: string) => {
    close();
    // If a modal panel is open behind the palette, close it before switching.
    if (state.ui.panel && state.ui.panel !== commandId) closePanel();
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
      setIndex((value) => (commands.length ? (value + 1) % commands.length : 0));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((value) => (commands.length ? (value - 1 + commands.length) % commands.length : 0));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const command = commands[Math.min(index, Math.max(0, commands.length - 1))];
      if (command) execute(command.id);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
    }
  };

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <span aria-hidden="true">⌘</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type a command, slash name or hint…"
            aria-label="Search commands"
            aria-controls="palette-list"
            aria-activedescendant={commands[index] ? `palette-${commands[index].id}` : undefined}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-context muted small">
          {activeSession ? (
            <>Runs against <strong>{activeSession.name}</strong></>
          ) : (
            <>No focused thread — commands that need one will say so</>
          )}
          <span className="palette-count">{commands.length} commands</span>
        </div>
        <div className="palette-list" id="palette-list" ref={listRef} role="listbox">
          {commands.length === 0 ? (
            <p className="palette-empty muted">No commands match “{query}”.</p>
          ) : null}
          {commands.map((command, itemIndex) => (
            <button
              key={command.id}
              id={`palette-${command.id}`}
              type="button"
              role="option"
              aria-selected={itemIndex === index}
              className={`palette-item ${itemIndex === index ? "active" : ""}`}
              onMouseEnter={() => setIndex(itemIndex)}
              onClick={() => execute(command.id)}
            >
              <span className="palette-item-main">
                <strong>{command.label}</strong>
                <span className="muted small">{command.hint}</span>
              </span>
              <span className="palette-item-meta">
                {command.web ? <span className="badge badge-neutral">web</span> : null}
                <code className="mono small">/{command.slash}</code>
                {command.keys ? <kbd>{command.keys}</kbd> : null}
              </span>
            </button>
          ))}
        </div>
        <footer className="palette-footer muted tiny">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>Enter</kbd> run</span>
          <span><kbd>Esc</kbd> close</span>
          <span>Commands needing text also work as slash input in the composer.</span>
        </footer>
      </div>
    </div>
  );
}
