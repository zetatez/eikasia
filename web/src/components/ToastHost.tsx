import { useEffect } from "react";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import type { Toast } from "../state/store";
import { TranscriptIcon } from "../transcript/icons";

function ToastRow({ toast }: { toast: Toast }) {
  const { dispatch } = useRuntimeActions();
  useEffect(() => {
    const timer = setTimeout(() => {
      dispatch({ type: "toast/dismiss", id: toast.id });
    }, toast.kind === "error" ? 8000 : 4500);
    return () => clearTimeout(timer);
  }, [dispatch, toast.id, toast.kind]);
  // TUI glyph semantics: failed ✗, ok ●, warning ⚠, note/info.
  const icon =
    toast.kind === "error"
      ? "x"
      : toast.kind === "success"
        ? "dot"
        : toast.kind === "warning"
          ? "alert"
          : "info";
  return (
    <div className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
      <span className="toast-icon" aria-hidden="true">
        <TranscriptIcon name={icon} size={13} />
      </span>
      <span className="toast-message">{toast.message}</span>
      <button
        type="button"
        className="icon-button tiny"
        aria-label="Dismiss notification"
        onClick={() => dispatch({ type: "toast/dismiss", id: toast.id })}
      >
        <TranscriptIcon name="x" size={12} />
      </button>
    </div>
  );
}

export function ToastHost() {
  const toasts = useRuntimeSelector((state) => state.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toast-host" aria-live="polite">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
