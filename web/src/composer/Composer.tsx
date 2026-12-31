import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import type { Session, SessionMode } from "../../../clients/ts/src/index.ts";
import { flushDraftKeepalive } from "../api/web";
import { parseSlashInCatalog, type CommandDef } from "../commands";
import { useCommandRunner } from "../commandRunner";
import { actionHint, commandKeyHint, resolveKeymap } from "../keymap";
import {
  shallowEqual,
  useRuntimeActions,
  useRuntimeSelector,
  useRuntimeStateGetter,
} from "../state/runtime";
import { TranscriptIcon } from "../transcript/icons";

interface Attachment {
  id: number;
  name: string;
  preview: string;
  blob?: string;
  path?: string;
  mime?: string;
  bytes?: number;
  status: "uploading" | "ready" | "error";
  error?: string;
}

interface PickerItem {
  value: string;
  label: string;
  detail?: string;
  preview?: string;
}

const MODES: SessionMode[] = ["chat", "plan", "build", "auto", "full"];
const MAX_TEXTAREA_HEIGHT = 220;

/**
 * Short label for a model id, used on composer chips. Strips the provider prefix
 * and a provider name repeated at the start of the tail:
 * "deepseek/deepseek-v4.1" -> "v4.1", "openai/gpt-5" -> "gpt-5", "local" -> "local".
 */
function shortModelName(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.lastIndexOf("/");
  if (slash < 0) return trimmed;
  const provider = trimmed.slice(0, slash).split("/").pop() ?? "";
  const tail = trimmed.slice(slash + 1);
  const prefix = provider ? `${provider}-` : "";
  const short = prefix && tail.startsWith(prefix) ? tail.slice(prefix.length) : tail;
  return short || tail || trimmed;
}

function closeDetails(target: EventTarget | null) {
  const element = target instanceof Element ? target.closest("details") : null;
  element?.removeAttribute("open");
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function Composer({ session }: { session: Session }) {
  const {
    dispatch,
    rpc,
    sendPrompt,
    cancelTurn,
    recallQueued,
    uploadImage,
    notifyError,
    toast,
    openPanel,
  } = useRuntimeActions();
  const { streamingTurnId, config, maxImages, maxImageBytes, composerSignal, queued } =
    useRuntimeSelector(
      (state) => ({
        streamingTurnId: state.transcripts[session.id]?.streaming.turnId ?? null,
        config: state.config,
        maxImages: state.config?.images.max_prompt_images ?? 4,
        maxImageBytes: state.config?.images.max_image_bytes ?? 8 * 1024 * 1024,
        composerSignal: state.composerSignal,
        queued: state.transcripts[session.id]?.queued ?? [],
      }),
      shallowEqual,
    );
  const getState = useRuntimeStateGetter();
  const keymap = useMemo(() => resolveKeymap(config), [config]);
  const abortHint = actionHint(keymap, "abort");
  const { catalog, runSlash } = useCommandRunner();
  const sessionId = session.id;

  const [text, setText] = useState(() => getState().drafts[sessionId] ?? "");
  const [draftSyncVersion, setDraftSyncVersion] = useState(0);
  const textRef = useRef(text);
  textRef.current = text;
  const lastSessionRef = useRef(sessionId);
  const draftsRef = useRef<Map<string, string>>(new Map());
  const draftCacheRef = useRef<Map<string, string>>(new Map());
  const historyCacheRef = useRef<Map<string, string[]>>(new Map());
  const pendingDraftRef = useRef<{ sessionId: string; text: string } | null>(null);
  const serverDraftRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewsRef = useRef<Set<string>>(new Set());
  const nextAttachmentId = useRef(1);
  const [images, setImages] = useState<Attachment[]>([]);
  const imagesRef = useRef<Attachment[]>([]);
  const imagesBySessionRef = useRef<Map<string, Attachment[]>>(new Map());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionItems, setMentionItems] = useState<PickerItem[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);
  const historyDraftRef = useRef("");
  const seenSignalRef = useRef(0);
  const lastEscapeRef = useRef(0);


  const flushPendingDraft = useCallback((onlySession?: string, keepalive = false) => {
    let pending = pendingDraftRef.current;
    // The debounced effect only arms `pendingDraftRef` after `draft.get`
    // resolves; if the user typed before that (or unmounted), fall back to the
    // current local text so the keystrokes still reach the server.
    if (!pending && dirtyRef.current) {
      pending = { sessionId: lastSessionRef.current, text: textRef.current };
    }
    if (!pending) return;
    if (onlySession !== undefined && pending.sessionId !== onlySession) return;
    pendingDraftRef.current = null;
    draftCacheRef.current.set(pending.sessionId, pending.text);
    if (keepalive) {
      flushDraftKeepalive(pending.sessionId, pending.text);
    } else {
      void rpcRef.current("draft.set", { session_id: pending.sessionId, text: pending.text }).catch(
        () => undefined,
      );
    }
  }, []);

  const updateText = useCallback(
    (value: string) => {
      dirtyRef.current = true;
      historyIndexRef.current = -1;
      draftsRef.current.set(sessionId, value);
      draftCacheRef.current.set(sessionId, value);
      setText(value);
      textRef.current = value;
      dispatch({ type: "draft/set", sessionId, text: value });
    },
    [dispatch, sessionId],
  );

  // Attachments are remembered per session so switching panes never sends one
  // thread's images with another thread's prompt.
  const setImagesFor = useCallback(
    (target: string, updater: (previous: Attachment[]) => Attachment[]) => {
      const previous =
        imagesBySessionRef.current.get(target) ??
        (target === lastSessionRef.current ? imagesRef.current : []);
      const next = updater(previous);
      imagesBySessionRef.current.set(target, next);
      if (lastSessionRef.current === target) {
        imagesRef.current = next;
        setImages(next);
      }
    },
    [],
  );
  const updateImages = useCallback(
    (updater: (previous: Attachment[]) => Attachment[]) => setImagesFor(sessionId, updater),
    [sessionId, setImagesFor],
  );

  // Load the shared draft when the focused session changes, then keep it
  // persisted with a short debounce on the server's draft store.
  useLayoutEffect(() => {
    const switched = lastSessionRef.current !== sessionId;
    if (switched) {
      const previousId = lastSessionRef.current;
      draftsRef.current.set(previousId, textRef.current);
      imagesBySessionRef.current.set(previousId, imagesRef.current);
      flushPendingDraft(previousId);
      lastSessionRef.current = sessionId;
      serverDraftRef.current = draftCacheRef.current.get(sessionId) ?? null;
      dirtyRef.current = false;
      setError(null);
      const savedImages = imagesBySessionRef.current.get(sessionId) ?? [];
      imagesRef.current = savedImages;
      setImages(savedImages);
      const local = draftsRef.current.get(sessionId) ?? getState().drafts[sessionId] ?? "";
      setText(local);
      textRef.current = local;
    }
    if (serverDraftRef.current !== null) return;
    let alive = true;
    rpc<{ text: string }>("draft.get", { session_id: sessionId })
      .then((result) => {
        if (!alive) return;
        const serverText = result.text ?? "";
        const localDraft = draftsRef.current.get(sessionId);
        const hasLocalEdits =
          dirtyRef.current ||
          pendingDraftRef.current?.sessionId === sessionId ||
          (localDraft !== undefined && localDraft !== "");
        serverDraftRef.current = serverText;
        if (!hasLocalEdits) {
          draftCacheRef.current.set(sessionId, serverText);
          if (lastSessionRef.current === sessionId) {
            draftsRef.current.set(sessionId, serverText);
            setText(serverText);
            textRef.current = serverText;
            dispatch({ type: "draft/set", sessionId, text: serverText });
          }
        }
        // Re-run the debounced sync effect now that the baseline is known: a
        // draft typed while draft.get was in flight must still be persisted.
        setDraftSyncVersion((version) => version + 1);
      })
      .catch(() => {
        // Draft history is optional; a failure must not block typing.
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (serverDraftRef.current === null) return;
    if (serverDraftRef.current === text) {
      if (pendingDraftRef.current?.sessionId === sessionId) pendingDraftRef.current = null;
      return;
    }
    draftCacheRef.current.set(sessionId, text);
    pendingDraftRef.current = { sessionId, text };
    const timer = setTimeout(() => {
      const pending = pendingDraftRef.current;
      if (!pending || pending.sessionId !== sessionId || pending.text !== text) return;
      if (serverDraftRef.current === text) {
        pendingDraftRef.current = null;
        return;
      }
      void rpc<{ text: string }>("draft.set", { session_id: sessionId, text })
        .then((result) => {
          const synced = result.text ?? text;
          if (pendingDraftRef.current?.sessionId === sessionId && pendingDraftRef.current.text === text) {
            pendingDraftRef.current = null;
          }
          if (lastSessionRef.current === sessionId && textRef.current === text) {
            draftCacheRef.current.set(sessionId, synced);
            serverDraftRef.current = synced;
          } else if (draftCacheRef.current.get(sessionId) === text) {
            // Same text (possibly after a session switch) can take server
            // normalisation, but never overwrite a newer local draft.
            draftCacheRef.current.set(sessionId, synced);
          }
        })
        .catch(() => undefined);
    }, 500);
    return () => clearTimeout(timer);
  }, [rpc, sessionId, text, draftSyncVersion]);

  // Flush the debounced draft when the composer unmounts (pane closed/session
  // removed) or the page is hidden/unloaded, so the last keystrokes are not lost.
  useEffect(() => {
    const flush = () => flushPendingDraft(undefined, true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushPendingDraft(undefined, true);
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flushPendingDraft();
    };
  }, [flushPendingDraft]);

  // Commands and panels insert text or workspace image paths through this
  // one-shot signal; the draft itself already lives in the store.
  useEffect(() => {
    const signal = composerSignal;
    if (!signal || signal.sessionId !== sessionId || signal.nonce === seenSignalRef.current) {
      return;
    }
    seenSignalRef.current = signal.nonce;
    const next = getState().drafts[sessionId] ?? "";
    dirtyRef.current = true;
    draftsRef.current.set(sessionId, next);
    setText(next);
    textRef.current = next;
    if (signal.clearImages) {
      updateImages((previous) => {
        for (const item of previous) {
          if (item.preview) {
            URL.revokeObjectURL(item.preview);
            previewsRef.current.delete(item.preview);
          }
        }
        return [];
      });
    }
    if (signal.images && signal.images.length > 0) {
      updateImages((previous) => {
        const room = Math.max(0, maxImages - previous.length);
        const added: Attachment[] = signal.images!
          .filter((path) => !previous.some((item) => item.path === path))
          .slice(0, room)
          .map((path) => ({
            id: nextAttachmentId.current++,
            name: path.split("/").pop() || path,
            preview: "",
            path,
            status: "ready" as const,
          }));
        if (signal.images!.length > room) {
          setError(`At most ${maxImages} images can be attached to one prompt.`);
        }
        return [...previous, ...added];
      });
    }
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(next.length, next.length);
      }
    });
  }, [getState, maxImages, sessionId, composerSignal, updateImages]);

  // Prompt history powers ArrowUp / ArrowDown navigation like the TUI editor.
  useEffect(() => {
    historyIndexRef.current = -1;
    historyDraftRef.current = "";
    const cached = historyCacheRef.current.get(sessionId);
    if (cached) {
      historyRef.current = cached;
      return;
    }
    historyRef.current = [];
    let alive = true;
    rpc<{ events: Array<{ payload?: { text?: string } }> }>("session.input_history", {
      session_id: sessionId,
      since: 0,
      limit: 500,
    })
      .then((result) => {
        if (!alive) return;
        const list = (result.events ?? [])
          .map((event) => event.payload?.text ?? "")
          .filter((value) => value.trim().length > 0);
        historyCacheRef.current.set(sessionId, list);
        historyRef.current = list;
      })
      .catch(() => {
        // History is a convenience; a failed query leaves navigation empty.
      });
    return () => {
      alive = false;
    };
  }, [rpc, sessionId]);

  const mentionMatch = images.length === 0 ? text.match(/(?:^|\s)@([^\s@]*)$/) : null;
  const mentionQuery = mentionMatch ? mentionMatch[1] : null;

  useEffect(() => {
    if (mentionQuery === null) {
      setMentionItems([]);
      setMentionLoading(false);
      return;
    }
    let alive = true;
    setMentionLoading(true);
    const timer = setTimeout(() => {
      rpc<{ items: PickerItem[] }>("picker.query", {
        kind: "files",
        session_id: sessionId,
        query: mentionQuery,
        limit: 12,
      })
        .then((result) => {
          if (!alive) return;
          setMentionItems(result.items ?? []);
          setMentionIndex(0);
        })
        .catch(() => {
          if (alive) setMentionItems([]);
        })
        .finally(() => {
          if (alive) setMentionLoading(false);
        });
    }, 90);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [mentionQuery, rpc, sessionId]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionQuery]);

  useEffect(() => {
    const previews = previewsRef.current;
    return () => {
      for (const url of previews) URL.revokeObjectURL(url);
      previews.clear();
    };
  }, []);

  // TUI-like `i` shortcut from Workbench: focus the prompt editor.
  useEffect(() => {
    const focus = () => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      const end = element.value.length;
      element.setSelectionRange(end, end);
    };
    window.addEventListener("eikasia:focus-composer", focus);
    return () => window.removeEventListener("eikasia:focus-composer", focus);
  }, []);

  // Grow the textarea up to a sensible cap.
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  }, [text]);

  useEffect(() => {
    setSlashIndex(0);
    setSlashDismissed(false);
    lastEscapeRef.current = 0;
  }, [text]);

  useEffect(() => {
    lastEscapeRef.current = 0;
  }, [sessionId]);

  const commandMatch = text.match(/^\s*([/:])([^\s]*)/);
  const slashPrefix = commandMatch && images.length === 0 ? (commandMatch[1] as "/" | ":") : null;
  const slashQuery =
    commandMatch && slashPrefix && !/\s/.test(text) ? commandMatch[2] : null;
  const matchingSuggestions = useMemo<CommandDef[]>(() => {
    if (slashQuery === null) return [];
    const needle = slashQuery.toLowerCase();
    const matches = (command: CommandDef) =>
      (needle
        ? command.name.toLowerCase().startsWith(needle) ||
          command.slash.toLowerCase().startsWith(needle) ||
          command.id.toLowerCase().startsWith(needle) ||
          command.label.toLowerCase().includes(needle)
        : true);
    const found = catalog.filter(matches).slice(0, 12);
    if (!needle) return found;
    // An alias in the TUI menu resolves to its canonical command; show the
    // canonical row once instead of a duplicate.
    return found;
  }, [catalog, slashQuery]);
  const suggestions = slashDismissed ? [] : matchingSuggestions;

  const pickSuggestion = (command: CommandDef) => {
    const value = `${slashPrefix ?? "/"}${command.name} `;
    updateText(value);
    setSlashIndex(0);
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(value.length, value.length);
      }
    });
  };

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    const imageFiles = files.filter((file) => file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name));
    if (imageFiles.length === 0) {
      setError("Only image attachments are supported.");
      return;
    }
    const room = Math.max(0, maxImages - images.length);
    if (room === 0) {
      setError(`At most ${maxImages} images can be attached to one prompt.`);
      return;
    }
    if (imageFiles.length > room) {
      setError(`Only ${room} more image${room === 1 ? "" : "s"} can be attached.`);
    }
    const accepted = imageFiles.slice(0, room);
    const prepared: Array<{ file: File; entry: Attachment }> = [];
    const targetSession = sessionId;
    for (const file of accepted) {
      if (file.size > maxImageBytes) {
        setError(`${file.name || "image"} is ${formatSize(file.size)}; the limit is ${formatSize(maxImageBytes)}.`);
        continue;
      }
      const preview = URL.createObjectURL(file);
      previewsRef.current.add(preview);
      const entry: Attachment = {
        id: nextAttachmentId.current++,
        name: file.name || `paste-${Date.now()}.png`,
        preview,
        status: "uploading",
      };
      prepared.push({ file, entry });
    }
    if (prepared.length === 0) return;
    setImagesFor(targetSession, (previous) => [...previous, ...prepared.map((item) => item.entry)]);
    await Promise.all(
      prepared.map(async ({ file, entry }) => {
        try {
          const uploaded = await uploadImage(file, entry.name);
          setImagesFor(targetSession, (previous) =>
            previous.map((item) =>
              item.id === entry.id
                ? {
                    ...item,
                    blob: uploaded.blob,
                    mime: uploaded.mime,
                    bytes: uploaded.bytes,
                    name: uploaded.name || item.name,
                    status: "ready",
                  }
                : item,
            ),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setImagesFor(targetSession, (previous) =>
            previous.map((item) =>
              item.id === entry.id ? { ...item, status: "error", error: message } : item,
            ),
          );
          setError(`${entry.name}: ${message}`);
        }
      }),
    );
  };

  const removeImage = (id: number) => {
    updateImages((previous) => {
      const target = previous.find((item) => item.id === id);
      if (target && target.preview) {
        URL.revokeObjectURL(target.preview);
        previewsRef.current.delete(target.preview);
      }
      return previous.filter((item) => item.id !== id);
    });
  };

  const clearSessionImages = (target: string) => {
    setImagesFor(target, (previous) => {
      for (const item of previous) {
        if (item.preview) {
          URL.revokeObjectURL(item.preview);
          previewsRef.current.delete(item.preview);
        }
      }
      return [];
    });
  };

  const clearSessionPrompt = (target: string) => {
    draftsRef.current.set(target, "");
    draftCacheRef.current.set(target, "");
    if (pendingDraftRef.current?.sessionId === target) pendingDraftRef.current = null;
    dispatch({ type: "draft/set", sessionId: target, text: "" });
    void rpc("draft.set", { session_id: target, text: "" }).catch(() => undefined);
    // A send that resolves after the user focused another pane must clear the
    // originating session's draft without wiping the pane now on screen.
    if (lastSessionRef.current !== target) return;
    dirtyRef.current = true;
    setText("");
    textRef.current = "";
    serverDraftRef.current = "";
    setError(null);
  };

  const clearComposer = (target: string) => {
    clearSessionPrompt(target);
    clearSessionImages(target);
  };

  const running = session.status === "running" || Boolean(streamingTurnId);

  const submit = async () => {
    if (sending) return;
    const value = textRef.current;
    const trimmed = value.trim();
    const uploading = images.some((item) => item.status === "uploading");
    if (uploading) {
      setError("Wait for image uploads to finish.");
      return;
    }
    const ready = images.filter((item) => item.status === "ready" && (item.blob || item.path));
    const failed = images.filter((item) => item.status === "error");
    if (failed.length > 0) {
      setError("Remove failed image uploads before sending.");
      return;
    }
    if (!trimmed && ready.length === 0) return;
    if (trimmed && ready.length === 0 && /^[\/:]/.test(trimmed)) {
      const parsed = parseSlashInCatalog(catalog, trimmed);
      setSending(true);
      try {
        if (parsed) {
          // TUI prompt commands clear the draft before dispatch; /init then
          // installs its own prompt. Attachments stay untouched.
          clearSessionPrompt(sessionId);
        }
        await runSlash(trimmed);
      } finally {
        setSending(false);
      }
      return;
    }
    setSending(true);
    setError(null);
    try {
      const result = await sendPrompt(
        sessionId,
        trimmed,
        ready.map((item) => (item.path ? item.path : `blob:${item.blob}`)),
      );
      if (result.queued) toast("info", "Prompt queued behind the running turn");
      if (trimmed) {
        const history = historyCacheRef.current.get(sessionId) ?? historyRef.current;
        const nextHistory = [trimmed, ...history].slice(0, 500);
        historyCacheRef.current.set(sessionId, nextHistory);
        if (lastSessionRef.current === sessionId) historyRef.current = nextHistory;
      }
      clearComposer(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "send prompt");
    } finally {
      setSending(false);
    }
  };

  const pickMention = (item: PickerItem) => {
    const current = textRef.current;
    const match = current.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return;
    const start = match.index ?? 0;
    const prefix = current.slice(0, start);
    const separator = prefix && !/\s$/.test(prefix) ? " " : "";
    const value = `${prefix}${separator}@${item.value} `;
    updateText(value);
    setMentionItems([]);
    void rpc("picker.record", { session_id: sessionId, kind: "files", value: item.value }).catch(
      () => undefined,
    );
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(value.length, value.length);
      }
    });
  };

  const useHistory = (direction: -1 | 1) => {
    const history = historyRef.current;
    if (history.length === 0) return false;
    let index = historyIndexRef.current;
    if (direction === -1) {
      if (index === -1) {
        historyDraftRef.current = textRef.current;
        index = 0;
      } else if (index < history.length - 1) {
        index += 1;
      } else {
        return true;
      }
    } else {
      if (index === -1) return false;
      index -= 1;
    }
    historyIndexRef.current = index;
    const value = index < 0 ? historyDraftRef.current : history[index];
    dirtyRef.current = true;
    draftsRef.current.set(sessionId, value);
    draftCacheRef.current.set(sessionId, value);
    setText(value);
    textRef.current = value;
    dispatch({ type: "draft/set", sessionId, text: value });
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(value.length, value.length);
      }
    });
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      // An IME consumes Escape to cancel its candidate window; it must neither
      // recall a queued prompt nor count as the first Escape of a pair.
      if (event.key === "Escape") lastEscapeRef.current = 0;
      return;
    }
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        pickSuggestion(suggestions[Math.min(slashIndex, suggestions.length - 1)]);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
        const active = suggestions[Math.min(slashIndex, suggestions.length - 1)];
        if (active && (slashQuery ?? "").toLowerCase() !== active.name.toLowerCase()) {
          event.preventDefault();
          pickSuggestion(active);
          return;
        }
      }
    }
    if (mentionItems.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((index) => (index + 1) % mentionItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((index) => (index - 1 + mentionItems.length) % mentionItems.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey)) {
        event.preventDefault();
        pickMention(mentionItems[Math.min(mentionIndex, mentionItems.length - 1)]);
        return;
      }
    }
    const textarea = event.currentTarget;
    if (
      event.key === "ArrowUp" &&
      mentionQuery === null &&
      suggestions.length === 0 &&
      (textarea.selectionStart === 0 || textRef.current.length === 0)
    ) {
      if (useHistory(-1)) event.preventDefault();
      return;
    }
    if (
      event.key === "ArrowDown" &&
      historyIndexRef.current !== -1 &&
      (textarea.selectionStart === textRef.current.length || textRef.current.length === 0)
    ) {
      if (useHistory(1)) event.preventDefault();
      return;
    }
    if (event.key === "Escape" && mentionItems.length > 0) {
      event.preventDefault();
      setMentionItems([]);
      lastEscapeRef.current = 0;
      return;
    }
    if (event.key === "Escape") {
      // The slash menu owns Escape while it is open.
      if (suggestions.length > 0) {
        event.preventDefault();
        setSlashDismissed(true);
        lastEscapeRef.current = 0;
        return;
      }
      if (queued.length === 0) {
        lastEscapeRef.current = 0;
        return;
      }
      const now = Date.now();
      if (lastEscapeRef.current && now - lastEscapeRef.current <= 500) {
        event.preventDefault();
        lastEscapeRef.current = 0;
        void recallQueued(sessionId);
        return;
      }
      event.preventDefault();
      lastEscapeRef.current = now;
      return;
    }
    if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files: File[] = [];
    for (const item of Array.from(event.clipboardData.items ?? [])) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      void addFiles(files);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    void addFiles(Array.from(event.dataTransfer.files ?? []));
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void addFiles(files);
  };

  const setMode = async (mode: SessionMode) => {
    if (mode === session.mode || modeBusy) return;
    setModeBusy(true);
    setError(null);
    try {
      const result = await rpc<{ session: Session }>("session.mode", {
        session_id: sessionId,
        mode,
      });
      dispatch({ type: "session/upsert", session: result.session });
      toast("success", `Mode: ${result.session.mode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "set mode");
    } finally {
      setModeBusy(false);
    }
  };

  const abort = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await cancelTurn(sessionId);
    } finally {
      setCancelling(false);
    }
  };

  const uploading = images.some((item) => item.status === "uploading");
  const canSend = !sending && !uploading && (text.trim().length > 0 || images.some((item) => item.status === "ready"));
  // Defaults are quiet: only non-default overrides surface as compact chips.
  const planModel = session.plan_model ?? null;
  const agent = session.agent ?? null;
  const model = session.model ?? null;
  const mode = session.mode ?? "build";
  const interrupt = session.interrupt ?? "always";
  const worktree = session.worktree ?? null;

  return (
    <div
      className={`composer ${dragOver ? "drag-over" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      {dragOver ? <div className="drop-overlay">Drop images to attach</div> : null}
      {suggestions.length > 0 ? (
        <div className="slash-menu" role="listbox" aria-label="Slash command suggestions">
          {suggestions.map((command, index) => {
            const keyHint = commandKeyHint(keymap, command.name) || command.keys;
            return (
              <button
                key={command.id}
                type="button"
                role="option"
                aria-selected={index === slashIndex}
                className={`slash-item ${index === slashIndex ? "active" : ""}`}
                onMouseEnter={() => setSlashIndex(index)}
                onClick={() => pickSuggestion(command)}
              >
                <span className="slash-name mono">{slashPrefix ?? "/"}{command.name}</span>
                <span className="slash-label">{command.label}</span>
                <span className="slash-hint muted tiny">{command.hint}</span>
                {keyHint ? <kbd>{keyHint}</kbd> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {suggestions.length === 0 && mentionQuery !== null && (mentionItems.length > 0 || mentionLoading) ? (
        <div className="slash-menu mention-menu" role="listbox" aria-label="File mentions">
          {mentionLoading && mentionItems.length === 0 ? (
            <div className="slash-item muted"><span className="spinner tiny" aria-hidden="true" /> Searching files…</div>
          ) : null}
          {mentionItems.map((item, index) => (
            <button
              key={item.value}
              type="button"
              role="option"
              aria-selected={index === mentionIndex}
              className={`slash-item ${index === mentionIndex ? "active" : ""}`}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => pickMention(item)}
            >
              <span className="slash-name mono">@{item.value}</span>
              {item.detail ? <span className="slash-hint muted tiny">{item.detail}</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {images.length > 0 ? (
        <div className="attachment-strip">
          {images.map((item) => (
            <div key={item.id} className={`attachment ${item.status}`}>
              {item.preview ? <img src={item.preview} alt={item.name} /> : <span className="attachment-path mono" aria-hidden="true">@</span>}
              <div className="attachment-meta">
                <span className="attachment-name" title={item.name}>{item.name}</span>
                <span className="tiny muted">
                  {item.status === "uploading" ? "Uploading…" : item.status === "error" ? "Failed" : formatSize(item.bytes ?? 0)}
                </span>
              </div>
              {item.status === "uploading" ? <span className="spinner tiny" aria-hidden="true" /> : null}
              <button
                type="button"
                className="icon-button tiny"
                aria-label={`Remove ${item.name}`}
                onClick={() => removeImage(item.id)}
              >
                <TranscriptIcon name="x" size={12} />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {error ? (
        <div className="composer-error" role="alert">
          <span>{error}</span>
          <button type="button" className="link-button" onClick={() => setError(null)}>Dismiss</button>
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        className="composer-input"
        rows={1}
        value={text}
        placeholder="Message… (/ for commands)"
        aria-label="Message input"
        onChange={(event) => updateText(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />

      <div className="composer-bar">
        <div className="composer-tools">
          <button
            type="button"
            className="icon-button"
            aria-label="Attach images"
            title="Attach images"
            disabled={sending || images.length >= maxImages}
            onClick={() => fileInputRef.current?.click()}
          >
            ＋
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={onFileChange}
          />
          <select
            className="mode-select"
            aria-label="Permission mode"
            value={mode}
            disabled={modeBusy}
            onChange={(event) => void setMode(event.target.value as SessionMode)}
            title="Permission mode"
          >
            {MODES.map((mode) => (
              <option key={mode} value={mode}>{mode}</option>
            ))}
          </select>
          <button
            type="button"
            className="composer-chip mono"
            title={model ? `Model: ${model} (click to choose)` : "Choose model (daemon default)"}
            aria-label={model ? `Model ${model}` : "Choose model"}
            onClick={() => openPanel("picker", { mode: "models", sessionId })}
          >
            <span className="composer-chip-label">model</span>
            <span className="composer-chip-value">
              {model ? shortModelName(model) : "default"}
            </span>
          </button>
          {planModel ? (
            <button
              type="button"
              className="composer-chip"
              title={`Plan-mode model: ${planModel} (click to change)`}
              onClick={() => openPanel("picker", { mode: "plan-models", sessionId })}
            >
              plan: {shortModelName(planModel)}
            </button>
          ) : null}
          {agent ? (
            <button
              type="button"
              className="composer-chip"
              title={`Agent: ${agent} (click to change)`}
              onClick={() => openPanel("picker", { mode: "agents", sessionId })}
            >
              {agent}
            </button>
          ) : null}
          <span className="composer-chip composer-chip-static" title={`Interrupt policy: ${interrupt}`} aria-label={`Interrupt policy ${interrupt}`}>
            <span className="composer-chip-label">interrupt</span>
            <span className="composer-chip-value">{interrupt}</span>
          </span>
          {worktree ? (
            <span className="composer-chip composer-chip-static" title={`Worktree branch: ${worktree}`} aria-label={`Worktree branch ${worktree}`}>
              <span className="composer-chip-label">branch</span>
              <span className="composer-chip-value">{worktree}</span>
            </span>
          ) : null}
          <details className="row-menu composer-more">
            <summary className="icon-button tiny" aria-label="More model options" title="More model options">
              ⋯
            </summary>
            <div className="row-menu-pop" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeDetails(event.currentTarget);
                  openPanel("picker", { mode: "models", sessionId });
                }}
              >
                Model…
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeDetails(event.currentTarget);
                  openPanel("picker", { mode: "plan-models", sessionId });
                }}
              >
                Plan model{planModel ? `: ${shortModelName(planModel)}` : "…"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeDetails(event.currentTarget);
                  openPanel("picker", { mode: "agents", sessionId });
                }}
              >
                Agent{agent ? `: ${agent}` : "…"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeDetails(event.currentTarget);
                  openPanel("picker", { mode: "interrupt", sessionId });
                }}
              >
                Interrupt policy…
              </button>
            </div>
          </details>
        </div>
        <div className="composer-actions">
          {running ? (
            <button
              type="button"
              className="danger abort-button"
              disabled={cancelling}
              onClick={() => void abort()}
              title={abortHint ? `Abort the running turn (${abortHint})` : "Abort the running turn"}
            >
              {cancelling ? "Stopping…" : "Stop"}
            </button>
          ) : null}
          <button
            type="button"
            className="primary send-button"
            disabled={!canSend}
            onClick={() => void submit()}
            title="Send (Enter)"
          >
            {sending ? "Sending…" : uploading ? "Uploading…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
