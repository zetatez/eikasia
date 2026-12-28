import { memo, type ReactNode } from "react";

/**
 * Icon vocabulary aligned with the TUI glyph table
 * (`crates/eikasia-tui/src/tui/glyphs.rs`):
 *   ok ● (dot), failed/denied ✗ (x), warning ⚠ (alert), running ◐ (half),
 *   idle □ (circle), pointer ▸ (chevron-right), thinking ▸ (chevron-right),
 *   note ◇, revert ↩ (undo), copy ⧉.
 * Shapes stay 24-viewBox line strokes; the TUI picks between Unicode and ASCII
 * runes, while the web always draws SVG. `dot`/`half` carry a filled core like
 * the TUI's filled status markers.
 */
const ICONS = {
  "chevron-right": <path d="M9 6l6 6-6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  play: <path d="M8 5.5v13l11-6.5z" />,
  square: <path d="M6 6h12v12H6z" />,
  // TUI `ok` ●: a filled status marker rather than a checkmark.
  dot: <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />,
  // TUI `running` ◐: right half filled, left half outlined.
  half: (
    <>
      <circle cx="12" cy="12" r="6" />
      <path d="M12 6a6 6 0 0 1 0 12z" fill="currentColor" stroke="none" />
    </>
  ),
  shield: <path d="M12 3l7 3v5c0 4.5-2.9 8.1-7 10-4.1-1.9-7-5.5-7-10V6z" />,
  ban: <path d="M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M6.3 6.3l11.4 11.4" />,
  alert: <path d="M12 4l9 16H3z M12 10v4 M12 17h.01" />,
  question: <path d="M9.5 9a2.5 2.5 0 1 1 4 2c-.9.65-1.5 1.1-1.5 2.2 M12 17h.01" />,
  // TUI `idle` □: hollow marker for "not started yet".
  circle: <path d="M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10" />,
  // TUI `note` ◇: foldable note/commentary marker.
  note: <path d="M12 4l7 8-7 8-7-8z" />,
  stack: <path d="M4 7l8-4 8 4-8 4z M4 12l8 4 8-4 M4 17l8 4 8-4" />,
  erase: <path d="M4 15l7-7 6 6-5 5H6z M10 20h10" />,
  pin: <path d="M9 4h6l-1 5 3 2v2H7v-2l3-2z M12 13v7" />,
  swap: <path d="M4 8h13l-3-3 M20 16H7l3 3" />,
  undo: <path d="M9 7L4 12l5 5 M4 12h9a6 6 0 0 1 6 6" />,
  // TUI `list_agents` ☰: menu / sidebar toggle.
  menu: <path d="M4 7h16 M4 12h16 M4 17h16" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 11v5 M12 8h.01" />
    </>
  ),
  "rotate-left": <path d="M4 9a8 8 0 1 1 2 6 M4 4v5h5" />,
  "rotate-right": <path d="M20 9a8 8 0 1 0-2 6 M20 4v5h-5" />,
  // TUI spinner frames (`glyphs.rs`): an open arc that rotates while running.
  spinner: <path d="M12 4a8 8 0 1 1-8 8" />,
  // TUI `view_image` ▣: pane / overlay marker.
  pane: <path d="M4 5h16v14H4z M10 5v14" />,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  file: <path d="M6 3h8l4 4v14H6z M14 3v4h4" />,
  // TUI `copy` ⧉: markdown code copy button.
  copy: <path d="M8 8h11v11H8z M5 5h11v3 M5 5v11h3" />,
  // TUI `apply_patch` ✎: edit action.
  edit: <path d="M4 20l4-1 11-11-3-3L5 16z M14 5l3 3" />,
} as const;

export type TranscriptIconName = keyof typeof ICONS;

/** Lightweight 24-viewBox line icon matching the sidebar rail icons. */
export const TranscriptIcon = memo(function TranscriptIcon({
  name,
  size = 13,
  className,
}: {
  name: TranscriptIconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={`transcript-icon${className ? ` ${className}` : ""}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={name}
    >
      {ICONS[name]}
    </svg>
  );
});

/** Shared summary content: rotating SVG chevron plus optional status icon. */
export function SummaryContent({
  icon,
  children,
}: {
  icon?: TranscriptIconName;
  children: ReactNode;
}) {
  return (
    <>
      <TranscriptIcon name="chevron-right" className="summary-chevron" />
      {icon ? <TranscriptIcon name={icon} className="summary-icon" /> : null}
      <span className="summary-label">{children}</span>
    </>
  );
}
