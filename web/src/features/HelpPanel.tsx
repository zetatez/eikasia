import { useMemo, useState } from "react";
import { Panel } from "../components/Panel";
import { COMMANDS, filteredCommands } from "../commands";
import { LAYOUT_LABELS } from "../layout/layoutNames";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";

export function HelpPanel({ context = {} }: { context?: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ config: s.config }),
    shallowEqual,
  );
  const { closePanel } = useRuntimeActions();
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
          On macOS use Cmd where Ctrl is shown. Shortcuts do not fire while typing in the composer or with a panel open (except F1). Leader chords start with Space and show a transient hint; Esc cancels.
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Keys</th><th>Action</th></tr>
            </thead>
            <tbody>
              <tr><td className="mono small">Ctrl+P / :</td><td>Command palette</td></tr>
              <tr><td className="mono small">Ctrl+N</td><td>New thread</td></tr>
              <tr><td className="mono small">Ctrl+B</td><td>Focus or toggle sidebar</td></tr>
              <tr><td className="mono small">i</td><td>Focus composer</td></tr>
              <tr><td className="mono small">&lt; / &gt;</td><td>Previous / next pane</td></tr>
              <tr><td className="mono small">Alt+1…9</td><td>Focus pane by index</td></tr>
              <tr><td className="mono small">Alt+← / →</td><td>Rotate pane order</td></tr>
              <tr><td className="mono small">Ctrl+/</td><td>Model picker</td></tr>
              <tr><td className="mono small">Ctrl+.</td><td>Abort focused turn</td></tr>
              <tr><td className="mono small">Ctrl+I</td><td>Thread details</td></tr>
              <tr><td className="mono small">Ctrl+F</td><td>Search transcript</td></tr>
              <tr><td className="mono small">Ctrl+`</td><td>Terminal panel</td></tr>
              <tr><td className="mono small">Ctrl+,</td><td>Settings</td></tr>
              <tr><td className="mono small">F1 / ?</td><td>Help and shortcuts</td></tr>
              <tr><td className="mono small">Esc</td><td>Close panel or cancel leader</td></tr>
            </tbody>
          </table>
        </div>
        <h4>Space leader chords</h4>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Chord</th><th>Action</th></tr>
            </thead>
            <tbody>
              <tr><td className="mono small">Space n</td><td>New thread</td></tr>
              <tr><td className="mono small">Space o</td><td>Threads picker</td></tr>
              <tr><td className="mono small">Space f / s</td><td>Find files / search contents</td></tr>
              <tr><td className="mono small">Space a / b / h / w</td><td>Approvals, processes, timeline, stats</td></tr>
              <tr><td className="mono small">Space c / p</td><td>Colorscheme / project coordinator</td></tr>
              <tr><td className="mono small">Space W</td><td>New worktree</td></tr>
              <tr><td className="mono small">Space g</td><td>Workspace diff</td></tr>
              <tr><td className="mono small">Space v / t / r / d / l</td><td>Layout rows, tabby, fibonacci, hacker, or cycle</td></tr>
              <tr><td className="mono small">Space x / T / ,</td><td>Abort turn, terminal, settings</td></tr>
              <tr><td className="mono small">Space ?</td><td>This help</td></tr>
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
        <h3>Top bar and workspace</h3>
        <ul className="small">
          <li>Click the thread title for thread details and the workspace name to switch projects.</li>
          <li>The top bar keeps only the sidebar toggle, titles, a layout cycle button, Commands and the ⋯ menu; secondary actions live in ⋯ or the command palette.</li>
          <li>The layout button cycles enabled TUI layouts; multi-pane rotation is in ⋯ or <kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd>.</li>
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
