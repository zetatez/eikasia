import { confirmAction } from "../components/confirm";
import { Panel } from "../components/Panel";
import { INHERIT_THEME, themePalettes } from "../theme";
import { DEFAULT_LAYOUTS, LAYOUT_LABELS, layoutLabel, resolveLayout } from "../layout/layoutNames";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";

export function SettingsPanel() {
  const state = useRuntimeSelector(
    (s) => ({ config: s.config, connection: s.connection, probeVersion: s.probeVersion }),
    shallowEqual,
  );
  const { prefs, setTheme, setColorscheme, setFontSize, setDefaultLayout, closePanel, logout, toast } = useRuntimeActions();
  const config = state.config;
  const enabled =
    config?.layouts.enabled && config.layouts.enabled.length > 0
      ? config.layouts.enabled
      : [...DEFAULT_LAYOUTS];
  const serverDefault = config?.layouts.default ?? enabled[0];
  const resolvedDefault = resolveLayout(prefs.defaultLayout, enabled, serverDefault);

  return (
    <Panel
      title="Settings"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap">
          <button
            type="button"
            className="danger"
            onClick={async () => {
              const confirmed = await confirmAction({
                title: "Sign out",
                message: "Sign out of this browser session?",
                confirmLabel: "Sign out",
                danger: true,
              });
              if (confirmed) await logout();
            }}
          >
            Sign out
          </button>
        </div>
      }
    >
      <section className="panel-section">
        <h3>Appearance</h3>
        <div className="field">
          <span>Theme</span>
          <div className="segmented" role="group" aria-label="Theme">
            {(["system", "dark", "light"] as const).map((theme) => (
              <button
                key={theme}
                type="button"
                className={prefs.theme === theme ? "active" : ""}
                aria-pressed={prefs.theme === theme}
                onClick={() => setTheme(theme)}
              >
                {theme === "system" ? "System" : theme === "dark" ? "Dark" : "Light"}
              </button>
            ))}
          </div>
          <span className="muted tiny">Saved in this browser only.</span>
        </div>
        <div className="field">
          <span>Colorscheme</span>
          <select
            value={prefs.colorscheme ?? INHERIT_THEME}
            onChange={(event) =>
              setColorscheme(event.target.value === INHERIT_THEME ? null : event.target.value)
            }
          >
            <option value={INHERIT_THEME}>Inherit (web theme)</option>
            {themePalettes(config).map((palette) => (
              <option key={palette.name} value={palette.name}>
                {palette.name} — {palette.description}
              </option>
            ))}
          </select>
          <span className="muted tiny">Shared palette names from daemon config [theme].</span>
        </div>
        <div className="field">
          <span>Conversation text size — {prefs.fontSize}px</span>
          <div className="row gap-sm wrap align-center">
            <button type="button" className="ghost" onClick={() => setFontSize(prefs.fontSize - 1)} disabled={prefs.fontSize <= 11} aria-label="Decrease text size">A−</button>
            <input
              type="range"
              min={11}
              max={20}
              step={1}
              value={prefs.fontSize}
              onChange={(event) => setFontSize(Number(event.target.value))}
              aria-label="Conversation text size"
            />
            <button type="button" className="ghost" onClick={() => setFontSize(prefs.fontSize + 1)} disabled={prefs.fontSize >= 20} aria-label="Increase text size">A+</button>
          </div>
        </div>
      </section>

      <section className="panel-section">
        <h3>Default layout</h3>
        <label className="field">
          <span>When a workspace has no saved layout</span>
          <select
            value={prefs.defaultLayout ?? ""}
            onChange={(event) => setDefaultLayout(event.target.value || null)}
          >
            <option value="">Follow server default ({layoutLabel(serverDefault)})</option>
            {enabled.map((name) => (
              <option key={name} value={name}>{LAYOUT_LABELS[name] ?? name}</option>
            ))}
          </select>
          <span className="muted tiny">
            Currently resolves to <strong>{layoutLabel(resolvedDefault)}</strong>. Per-workspace layouts are shared with the TUI through workspace.set.
          </span>
        </label>
        {prefs.defaultLayout && !enabled.includes(prefs.defaultLayout) ? (
          <p className="small warn-text">The saved preference is disabled by server config; it will be ignored until re-enabled.</p>
        ) : null}
      </section>

      <section className="panel-section">
        <h3>Daemon</h3>
        <div className="detail-grid">
          <div><span className="muted small">Version</span><span className="mono small">{state.probeVersion || config?.version || "unknown"}</span></div>
          <div><span className="muted small">Connection</span><span className="mono small">{state.connection}</span></div>
          <div><span className="muted small">Layouts enabled</span><span className="mono small wrap-any">{enabled.join(", ")}</span></div>
          <div><span className="muted small">Image limits</span><span className="mono small">{config ? `${config.images.max_prompt_images} images · ${(config.images.max_image_bytes / (1024 * 1024)).toFixed(1)} MB each` : "—"}</span></div>
        </div>
        {config ? (
          <div className="row wrap gap-sm">
            {Object.entries(config.features).map(([name, on]) => (
              <span key={name} className={`chip ${on ? "chip-on" : ""}`}>{name}: {on ? "on" : "off"}</span>
            ))}
          </div>
        ) : null}
        <div className="row gap-sm wrap">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              try { localStorage.removeItem("eikasia.web.prefs.v1"); } catch { /* ignore */ }
              setTheme("system");
              setColorscheme(null);
              setFontSize(14);
              setDefaultLayout(null);
              toast("success", "UI preferences reset");
            }}
          >
            Reset UI preferences
          </button>
        </div>
      </section>
    </Panel>
  );
}
