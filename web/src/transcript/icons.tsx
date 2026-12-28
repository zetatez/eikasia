import { memo, type ReactNode } from "react";

const PATHS = {
  "chevron-right": "M9 6l6 6-6 6",
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6L6 18",
  play: "M8 5.5v13l11-6.5z",
  square: "M6 6h12v12H6z",
  shield: "M12 3l7 3v5c0 4.5-2.9 8.1-7 10-4.1-1.9-7-5.5-7-10V6z",
  ban: "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M6.3 6.3l11.4 11.4",
  alert: "M12 4l9 16H3z M12 10v4 M12 17h.01",
  question: "M9.5 9a2.5 2.5 0 1 1 4 2c-.9.65-1.5 1.1-1.5 2.2 M12 17h.01",
  circle: "M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10",
  stack: "M4 7l8-4 8 4-8 4z M4 12l8 4 8-4 M4 17l8 4 8-4",
  erase: "M4 15l7-7 6 6-5 5H6z M10 20h10",
  pin: "M9 4h6l-1 5 3 2v2H7v-2l3-2z M12 13v7",
  swap: "M4 8h13l-3-3 M20 16H7l3 3",
  undo: "M9 7L4 12l5 5 M4 12h9a6 6 0 0 1 6 6",
} as const;

export type TranscriptIconName = keyof typeof PATHS;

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
    >
      <path d={PATHS[name]} />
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
