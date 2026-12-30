import { useSyncExternalStore } from "react";
import { Panel } from "./Panel";

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmRequest extends ConfirmOptions {
  id: number;
  resolve: (value: boolean) => void;
}

let sequence = 0;
let pending: ConfirmRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ConfirmRequest | null {
  return pending;
}

function settle(value: boolean): void {
  const request = pending;
  if (!request) return;
  pending = null;
  emit();
  request.resolve(value);
}

export function hasPendingConfirm(): boolean {
  return pending !== null;
}

/** Cancels the currently open confirmation, if any. */
export function dismissConfirm(): boolean {
  if (!pending) return false;
  settle(false);
  return true;
}

/** Promise-based confirmation dialog; replaces blocking window.confirm(). */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // A second request supersedes an unanswered one instead of wedging the UI.
    if (pending) pending.resolve(false);
    sequence += 1;
    pending = { ...options, id: sequence, resolve };
    emit();
  });
}

export function ConfirmHost() {
  const request = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (!request) return null;
  return (
    <Panel
      key={request.id}
      title={request.title ?? "Confirm"}
      size="narrow"
      onClose={() => settle(false)}
      footer={
        <div className="row gap-sm">
          <button
            type="button"
            className="ghost"
            data-autofocus
            onClick={() => settle(false)}
          >
            {request.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            className={request.danger === false ? "primary" : "danger"}
            onClick={() => settle(true)}
          >
            {request.confirmLabel ?? "Confirm"}
          </button>
        </div>
      }
    >
      <p>{request.message}</p>
    </Panel>
  );
}
