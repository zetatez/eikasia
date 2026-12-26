import { useEffect } from "react";
import { useRuntime } from "../state/runtime";
import type { Toast } from "../state/store";

function ToastRow({ toast }: { toast: Toast }) {
  const { dispatch } = useRuntime();
  useEffect(() => {
    const timer = setTimeout(() => {
      dispatch({ type: "toast/dismiss", id: toast.id });
    }, toast.kind === "error" ? 8000 : 4500);
    return () => clearTimeout(timer);
  }, [dispatch, toast.id, toast.kind]);
  const icon =
    toast.kind === "error" ? "✕" : toast.kind === "success" ? "✓" : toast.kind === "warning" ? "!" : "i";
  return (
    <div className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
      <span className="toast-icon" aria-hidden="true">{icon}</span>
      <span className="toast-message">{toast.message}</span>
      <button
        type="button"
        className="icon-button tiny"
        aria-label="Dismiss notification"
        onClick={() => dispatch({ type: "toast/dismiss", id: toast.id })}
      >
        ✕
      </button>
    </div>
  );
}

export function ToastHost() {
  const { state } = useRuntime();
  if (state.toasts.length === 0) return null;
  return (
    <div className="toast-host" aria-live="polite">
      {state.toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
