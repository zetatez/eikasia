import { useMemo, useState } from "react";
import { Panel } from "../components/Panel";
import { COMMANDS, filteredCommands } from "../commands";
import { LAYOUT_LABELS } from "../layout/layoutNames";
import { useRuntime } from "../state/runtime";

export function HelpPanel({ context = {} }: { context?: Record<string, unknown> }) {
  const { closePanel, state } = useRuntime();
  const initialQuery = typeof context.query === "string" ? context.query : "";
  const [query, setQuery] = useState(initialQuery);
  const commands = useMemo(() => filteredCommands(query), [query]);
  const enabled =
    state.config?.layouts.enabled?.length ? state.config.layouts.enabled : Object.keys(LAYOUT_LABELS);

  return (
    <Panel
      title="Help"
      subtitle="Commands, keys, layouts and mouse actions"
      size="wide"
      onClose={closePanel}
      footer={<span className="muted small">{COMMANDS.length} commands available from the command palette or slash input.</span>}
    >
      <input
        className="search-input full"
        placeholder="Filter commands…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <section className="panel-section">
        <h3>Keyboard shortcuts</h3>
        <p className="muted small">
          On macOS use Cmd where Ctrl is shown. Shortcuts do not fire while typing in the composer; Space-prefixed sequences work when the transcript is focused and the composer is empty.
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Keys</th><th>Command</th><th>Slash</th><th>What it does</th></tr>
            </thead>
            <tbody>
              {commands.map((command) => (
                <tr key={command.id}>
                  <td className="mono small">{command.keys || "—"}</td>
                  <td><strong>{command.label}</strong>{command.web ? <span className="badge badge-neutral"> web</span> : null}</td>
                  <td className="mono small">/{command.slash}</td>
                  <td className="small muted">{command.hint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel-section">
        <h3>Pane focus and workspace keys</h3>
        <ul className="small">
          <li><kbd>Alt</kbd>+<kbd>1…9</kbd> or clicking a pane focuses it; the focused pane is saved with the workspace.</li>
          <li><kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd> rotates pane order in the current workspace.</li>
          <li><kbd>Space</kbd> then <kbd>l</kbd> cycles the enabled TUI layouts.</li>
          <li><kbd>Space</kbd> then <kbd>n</kbd> starts a new thread in the focused workspace.</li>
          <li><kbd>Space</kbd> then <kbd>p</kbd> / <kbd>t</kbd> opens the command palette or terminal.</li>
          <li><kbd>Esc</kbd> closes the active panel or palette; <kbd>?</kbd> opens this help when not typing.</li>
          <li>On phones and narrow windows multi-pane layouts temporarily fall back to a single pane with session tabs; the saved layout is never overwritten.</li>
        </ul>
      </section>
      <section className="panel-section">
        <h3>Layouts</h3>
        <p className="muted small">Enabled by server config [layout] enabled; geometry matches the TUI pixel-for-cell math.</p>
        <div className="chip-list">
          {enabled.map((name) => (
            <span key={name} className="chip mono">{LAYOUT_LABELS[name] ?? name}</span>
          ))}
        </div>
      </section>
      <section className="panel-section">
        <h3>Mouse actions</h3>
        <ul className="small">
          <li>Click a tool card or reasoning block to expand and collapse it.</li>
          <li>Use approval cards to approve, deny, always-allow or apply/reject/revise staged patches hunk by hunk.</li>
          <li>Approve/deny question cards by choosing an option or typing a custom answer.</li>
          <li>Drop or paste images onto the composer; each uploads before the prompt is submitted.</li>
          <li>Resize the window to recompute all pane rectangles; on narrow screens tabs replace crammed panes.</li>
        </ul>
      </section>
      <section className="panel-section">
        <h3>Limitations</h3>
        <p className="muted small">
          The terminal panel uses one-shot shell.run commands; it has no interactive PTY, stdin or live streaming. Public HTML in Markdown is rendered as text, never executed.
        </p>
      </section>
    </Panel>
  );
}
