import { useEffect, useRef, type ReactNode } from "react";
import { TranscriptIcon } from "../transcript/icons";

export interface PanelProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  size?: "normal" | "wide" | "narrow";
  footer?: ReactNode;
  /** Extra class on the dialog section, e.g. to scope panel-specific styling. */
  className?: string;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hasAttribute("hidden") &&
      !element.closest("[hidden]") &&
      !element.closest("[inert]"),
  );
}

// Stacked dialogs share the same background siblings, so reference-count the
// inert attribute instead of blindly removing it when the top dialog closes.
const inertCounts = new WeakMap<Element, number>();

function acquireInert(element: Element) {
  const count = inertCounts.get(element) ?? 0;
  inertCounts.set(element, count + 1);
  if (count === 0) element.setAttribute("inert", "");
}

function releaseInert(element: Element) {
  const count = (inertCounts.get(element) ?? 1) - 1;
  if (count <= 0) {
    inertCounts.delete(element);
    element.removeAttribute("inert");
  } else {
    inertCounts.set(element, count);
  }
}

export function Panel({ title, subtitle, onClose, children, size = "normal", footer, className }: PanelProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous =
      document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement)
        ? document.activeElement
        : null;
    const backdrop = dialog.closest(".modal-backdrop");
    const backdropParent = backdrop?.parentElement ?? null;
    const inertTargets =
      backdrop && backdropParent
        ? Array.from(backdropParent.children).filter(
            (child) =>
              child !== backdrop &&
              !["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(child.tagName),
          )
        : [];
    for (const target of inertTargets) acquireInert(target);
    const initial =
      dialog.querySelector<HTMLElement>("[data-autofocus]") ??
      (() => {
        const body = dialog.querySelector<HTMLElement>(".modal-body");
        return body ? focusableWithin(body)[0] ?? null : null;
      })() ??
      focusableWithin(dialog)[0] ??
      dialog;
    initial.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableWithin(dialog);
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = active === dialog || !active || !dialog.contains(active);
      if (event.shiftKey) {
        if (active === first || outside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || outside) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => {
      dialog.removeEventListener("keydown", onKeyDown);
      for (const target of inertTargets) releaseInert(target);
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section
        ref={dialogRef}
        className={`modal panel-${size}${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p className="muted small">{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close panel">
            <TranscriptIcon name="x" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-footer">{footer}</footer> : null}
      </section>
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      {body ? <p className="muted">{body}</p> : null}
      {action}
    </div>
  );
}

export function LoadingRow({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading-row" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" /> {label}
    </div>
  );
}
