import { useCallback, useSyncExternalStore } from "react";

/**
 * Live token buffers, kept outside the main app reducer so a streaming frame
 * only re-renders the components that subscribe to this session's buffer
 * instead of every `useRuntime()` consumer in the tree.
 */
export interface LiveStreaming {
  text: string;
  reasoning: string;
}

const EMPTY: LiveStreaming = { text: "", reasoning: "" };
const streams = new Map<string, LiveStreaming>();
const listeners = new Map<string, Set<() => void>>();

function emit(sessionId: string): void {
  const set = listeners.get(sessionId);
  if (!set) return;
  for (const listener of set) listener();
}

function subscribe(sessionId: string, listener: () => void): () => void {
  let set = listeners.get(sessionId);
  if (!set) {
    set = new Set();
    listeners.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) listeners.delete(sessionId);
  };
}

export function getStreaming(sessionId: string): LiveStreaming {
  return streams.get(sessionId) ?? EMPTY;
}

export function appendStreaming(
  sessionId: string,
  delta: string | undefined,
  reasoning: string | undefined,
): void {
  if (!delta && !reasoning) return;
  const previous = streams.get(sessionId) ?? EMPTY;
  streams.set(sessionId, {
    text: delta ? previous.text + delta : previous.text,
    reasoning: reasoning ? previous.reasoning + reasoning : previous.reasoning,
  });
  emit(sessionId);
}

export function resetStreaming(sessionId: string): void {
  if (!streams.has(sessionId)) return;
  streams.delete(sessionId);
  emit(sessionId);
}

export function resetAllStreaming(): void {
  const ids = [...streams.keys()];
  streams.clear();
  for (const id of ids) emit(id);
}

export function useStreaming(sessionId: string): LiveStreaming {
  const subscribeSession = useCallback(
    (listener: () => void) => subscribe(sessionId, listener),
    [sessionId],
  );
  return useSyncExternalStore(
    subscribeSession,
    () => getStreaming(sessionId),
    () => EMPTY,
  );
}
