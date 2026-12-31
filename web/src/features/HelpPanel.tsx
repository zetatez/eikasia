import { useMemo, useState } from "react";
import { Panel } from "../components/Panel";
import { COMMANDS, filteredCommands } from "../commands";
import {
  actionLabel,
  bindingLabel,
  commandKeyHint,
  formatChord,
  resolveKeymap,
  type Keymap,
} from "../keymap";
import { LAYOUT_LABELS } from "../layout/layoutNames";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";

interface BindingRow {
  action: string;
  keys: string;
  scope: string;
}

/** Group bindings by action so multiple keys (or scopes) share one row. */
function bindingRows(keymap: Keymap, leader: boolean): BindingRow[] {
  const rows = new Map<
    string,
    { action: string; keys: string[]; scopes: string[] }
  >();
  for (const binding of keymap.bindings) {
    if (binding.leader !== leader) continue;
    let row = rows.get(binding.action);
    if (!row) {
      row = { action: binding.action, keys: [], scopes: [] };
      rows.set(binding.action, row);
    }
    const label = bindingLabel(keymap, binding);
    if (!row.keys.includes(label)) row.keys.push(label);
    const scope = binding.scope === "global" ? "Global" : "Normal";
    if (!row.scopes.includes(scope)) row.scopes.push(scope);
  }
  return [...rows.values()].map((row) => ({
    action: row.action,
    keys: row.keys.join(" / "),
    scope: row.scopes.join(" / "),
  }));
}

export function HelpPanel({ context = {} }: { context?: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ config: s.config }),
    shallowEqual,
  );
  const { closePanel } = useRuntimeActions();
  const keymap = useMemo(() => resolveKeymap(state.config), [state.config]);
  const plainRows = useMemo(() => bindingRows(keymap, false), [keymap]);
  const leaderRows = useMemo(() => bindingRows(keymap, true), [keymap]);
  const leaderLabel = formatChord(keymap.leader);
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
          Bindings come from the shared <code>[keys]</code> config and match the TUI. On macOS use Cmd where Ctrl is shown. Global shortcuts work even while typing; normal and leader chords are suppressed in inputs and while a panel or palette is open. Leader chords start with {leaderLabel} and show a transient hint; Esc cancels.
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Keys</th><th>Scope</th><th>Action</th></tr>
            </thead>
            <tbody>
              {plainRows.map((row) => (
                <tr key={row.action}>
                  <td className="mono small">{row.keys}</td>
                  <td className="small muted">{row.scope}</td>
                  <td>{actionLabel(row.action)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h4>{leaderLabel} leader chords</h4>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Chord</th><th>Action</th></tr>
            </thead>
            <tbody>
              {leaderRows.map((row) => (
                <tr key={row.action}>
                  <td className="mono small">{row.keys}</td>
                  <td>{actionLabel(row.action)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h4>Web keys</h4>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Key</th><th>Action</th></tr>
            </thead>
            <tbody>
              <tr><td className="mono small">:</td><td>Command palette</td></tr>
              <tr><td className="mono small">i</td><td>Focus composer</td></tr>
              <tr><td className="mono small">?</td><td>Help and shortcuts</td></tr>
              <tr><td className="mono small">Esc</td><td>Close panel, palette or leader</td></tr>
            </tbody>
          </table>
        </div>
        <h4>Commands</h4>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Keys</th><th>Command</th><th>Slash</th><th>What it does</th></tr>
            </thead>
            <tbody>
              {commands.map((command) => (
                <tr key={command.id}>
                  <td className="mono small">{commandKeyHint(keymap, command.name) || command.keys || "—"}</td>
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
        <h3>Top bar and workspace</h3>
        <ul className="small">
          <li>Click the thread title for thread details and the workspace name to switch projects.</li>
          <li>The top bar keeps only the sidebar toggle, titles, a layout cycle button, Commands and the ⋯ menu; secondary actions live in ⋯ or the command palette.</li>
          <li>The layout button cycles enabled TUI layouts; multi-pane rotation is in ⋯ or the palette.</li>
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
          The terminal panel opens an interactive shell in the thread workspace over a PTY-backed WebSocket; closing the panel ends the shell. Public HTML in Markdown is rendered as text, never executed.
        </p>
      </section>
    </Panel>
  );
}
