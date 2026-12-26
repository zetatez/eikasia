import type { ReactNode } from "react";

/** Lightweight title wrapper: avoids extra tooltip chrome while keeping labels accessible. */
export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="tooltip-wrap" title={label}>
      {children}
    </span>
  );
}
