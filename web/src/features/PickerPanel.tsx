import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Event as SessionEvent } from "../../../clients/ts/src/index.ts";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { expandTemplate } from "../commands";
import { useRuntime } from "../state/runtime";
import { ErrorNote, formatTime } from "./common";

interface PickerItem {
  value: string;
  label: string;
  detail?: string;
  preview?: string;
}

type PickerMode =
  | "data"
  | "timeline"
  | "rewind"
  | "rewind-scope"
  | "revert"
  | "revert-confirm"
  | "fork"
  | "plugin";

interface TimelineRow {
  seq: number;
  ts: number;
  preview?: string;
}

const DATA_TITLES: Record<string, string> = {
  files: "Find files",
  grep: "Search workspace",
  images: "Attach images",
  worktrees: "Worktrees",
  branches: "Branches",
  git: "Git worktrees and branches",
  skills: "Skills",
  commands: "Commands",
};

function resolveMode(context: Record<string, unknown>): PickerMode {
  const mode = typeof context.mode === "string" ? context.mode : "";
  if (mode === "timeline" || mode === "rewind" || mode === "revert" || mode === "fork" || mode === "plugin") {
    return mode;
  }
  return "data";
}

function userItems(events: SessionEvent[]): PickerItem[] {
  const items: PickerItem[] = [];
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.kind !== "user_message") continue;
    const p = event.payload as Record<string, any>;
    const text = typeof p.text === "string" ? p.text.trim() : "";
    const images = Array.isArray(p.images) ? p.images.length : 0;
    const preview =
      text ||
      (images > 0
        ? Array.from({ length: images }, (_, i) => `[image ${i + 1}]`).join(" ")
        : "[image 1]");
    const first = preview.split("\n")[0] ?? "[image 1]";
    items.push({
      value: String(event.seq),
      label: `${formatTime(event.ts)}  ${first.length > 64 ? first.slice(0, 64) + "…" : first}`,
      detail: `e${event.seq}`,
      preview,
    });
  }
  return items;
}

export function PickerPanel({ context }: { context: Record<string, unknown> }) {
  const { state, rpc, dispatch, closePanel, reloadTranscript, refreshSessions, openSession, sendPrompt, toast, notifyError } =
    useRuntime();
  const activeSessionId = state.workspaces[state.activeCwd]?.focused ?? null;
  const sessionId =
    (typeof context.sessionId === "string" ? context.sessionId : null) ?? activeSessionId;
  const session = state.sessions.find((item) => item.id === sessionId) ?? null;
  const transcript = sessionId ? state.transcripts[sessionId] : undefined;
  const initialMode = resolveMode(context);
  const [mode, setMode] = useState<PickerMode>(initialMode);
  const dataKind = typeof context.kind === "string" ? context.kind : "files";
  const [query, setQuery] = useState(typeof context.query === "string" ? context.query : "");
  const [items, setItems] = useState<PickerItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [pendingSeq, setPendingSeq] = useState<number | null>(null);
  const [pluginQuery, setPluginQuery] = useState(typeof context.query === "string" ? context.query : "");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const pluginProvider = context.plugin as string | undefined;
  const pluginId = context.id as string | undefined;
  const rewindPreview = typeof context.previewSeq === "number" ? context.previewSeq : pendingSeq;

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  // Load daemon-backed rows.
  useEffect(() => {
    if (mode !== "data" || !sessionId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      rpc<{ items: PickerItem[] }>("picker.query", {
        kind: dataKind,
        session_id: sessionId,
        query: query.trim() || undefined,
        limit: 200,
      })
        .then((result) => {
          if (!alive) return;
          setItems(result.items ?? []);
          setSelected(0);
        })
        .catch((err) => {
          if (!alive) return;
          setError(err instanceof Error ? err.message : String(err));
          setItems([]);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, dataKind === "grep" ? 160 : 90);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [dataKind, mode, query, rpc, sessionId]);

  // User-input derived pickers: timeline, rewind, revert and fork.
  useEffect(() => {
    if (
      mode !== "timeline" &&
      mode !== "rewind" &&
      mode !== "revert" &&
      mode !== "fork"
    ) {
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const fromTranscript = userItems(transcript?.events ?? []);
    setItems(fromTranscript);
    setSelected(0);
    const since = mode === "timeline" ? Date.now() - 3 * 24 * 60 * 60 * 1000 : 0;
    rpc<{ events: SessionEvent[] }>("session.input_history", {
      session_id: sessionId,
      since,
      limit: 500,
    })
      .then((result) => {
        if (!alive) return;
        const served = userItems(result.events ?? []);
        if (served.length > 0 || fromTranscript.length === 0) {
          setItems(mode === "fork" ? [{ value: "@all", label: "@all", detail: "Fork the whole conversation" }, ...served] : served);
        } else if (mode === "fork") {
          setItems([{ value: "@all", label: "@all", detail: "Fork the whole conversation" }, ...fromTranscript]);
        }
      })
      .catch(() => {
        if (!alive) return;
        if (mode === "fork") {
          setItems([{ value: "@all", label: "@all", detail: "Fork the whole conversation" }, ...fromTranscript]);
        } else {
          setItems(fromTranscript);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [mode, rpc, sessionId, transcript?.events]);

  // Plugin-backed picker provider.
  useEffect(() => {
    if (mode !== "plugin" || !pluginProvider || !pluginId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      rpc<{ items: Array<{ id: string; title: string; subtitle?: string }> }>("plugin.ui.pick", {
        plugin: pluginProvider,
        id: pluginId,
        query: pluginQuery.trim(),
      })
        .then((result) => {
          if (!alive) return;
          setItems(
            (result.items ?? []).map((item) => ({
              value: item.id,
              label: item.title || item.id,
              detail: item.subtitle,
            })),
          );
          setSelected(0);
        })
        .catch((err) => {
          if (!alive) return;
          setError(err instanceof Error ? err.message : String(err));
          setItems([]);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 140);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [mode, pluginId, pluginProvider, pluginQuery, rpc]);

  const filtered = useMemo(() => {
    // Daemon providers and plugin providers already filtered; local sets only
    // need filtering for user-input derived pickers.
    if (mode === "data" || mode === "plugin" || mode === "rewind-scope" || mode === "revert-confirm") {
      return items;
    }
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      `${item.label} ${item.detail ?? ""} ${item.preview ?? ""}`.toLowerCase().includes(needle),
    );
  }, [items, mode, query]);

  const current = filtered[Math.min(selected, Math.max(0, filtered.length - 1))] ?? null;

  // Lazy preview for files and rewind checkpoints.
  useEffect(() => {
    if (!current || !sessionId) {
      setPreview(null);
      return;
    }
    if (mode === "data" && dataKind === "files") {
      let alive = true;
      rpc<{ text: string }>("picker.preview", {
        kind: "files",
        session_id: sessionId,
        value: current.value,
      })
        .then((result) => {
          if (alive) setPreview(result.text ?? "");
        })
        .catch(() => {
          if (alive) setPreview(null);
        });
      return () => {
        alive = false;
      };
    }
    if (mode === "rewind" || mode === "rewind-scope") {
      const seq = mode === "rewind-scope" ? rewindPreview : Number(current.value);
      if (!seq) {
        setPreview(null);
        return;
      }
      let alive = true;
      rpc<{ text: string }>("picker.preview", {
        kind: "rewind",
        session_id: sessionId,
        value: String(seq),
      })
        .then((result) => {
          if (alive) setPreview(result.text ?? "");
        })
        .catch(() => {
          if (alive) setPreview(null);
        });
      return () => {
        alive = false;
      };
    }
    setPreview(current.preview ?? null);
  }, [current, dataKind, mode, rewindPreview, rpc, sessionId]);

  const record = useCallback(
    (kind: string, value: string) => {
      if (!sessionId) return;
      void rpc("picker.record", { session_id: sessionId, kind, value }).catch(() => undefined);
    },
    [rpc, sessionId],
  );

  const runRewind = useCallback(
    async (seq: number, scope: string) => {
      if (!sessionId) return;
      setBusy(true);
      try {
        const result = await rpc<{
          at_seq: number;
          scope: string;
          changed: number;
          files_restored: number;
          files_removed: number;
          warnings?: string[];
        }>("session.rewind_to", { session_id: sessionId, at_seq: seq, scope });
        toast(
          "success",
          `Rewound to e${result.at_seq} (${result.scope}) · ${result.changed} events` +
            (result.files_restored || result.files_removed
              ? ` · ${result.files_restored} restored, ${result.files_removed} removed`
              : ""),
        );
        for (const warning of result.warnings ?? []) toast("warning", warning);
        await reloadTranscript(sessionId);
        await refreshSessions();
        closePanel();
      } catch (err) {
        notifyError(err, "rewind");
      } finally {
        setBusy(false);
      }
    },
    [closePanel, notifyError, refreshSessions, reloadTranscript, rpc, sessionId, toast],
  );

  const runRevert = useCallback(
    async (seq: number) => {
      if (!sessionId) return;
      setBusy(true);
      try {
        const result = await rpc<{
          at_seq: number;
          message: string;
          already_gone?: boolean;
          events_removed?: number;
          files_reverted?: number;
          files_skipped?: number;
          warnings?: string[];
        }>("session.revert", { session_id: sessionId, at_seq: seq, allow_commit_window: false });
        if (result.message) {
          dispatch({ type: "composer/insert", sessionId, text: result.message, replace: true });
        }
        toast(
          "success",
          result.already_gone
            ? `e${result.at_seq} was already removed`
            : `Reverted e${result.at_seq} · ${result.events_removed ?? 0} events removed` +
                ` · ${result.files_reverted ?? 0} files reverted`,
        );
        for (const warning of result.warnings ?? []) toast("warning", warning);
        await reloadTranscript(sessionId);
        await refreshSessions();
        closePanel();
      } catch (err) {
        notifyError(err, "revert");
      } finally {
        setBusy(false);
      }
    },
    [closePanel, dispatch, notifyError, refreshSessions, reloadTranscript, rpc, sessionId, toast],
  );

  const forkAt = useCallback(
    async (atSeq: number | null, branch: boolean) => {
      if (!sessionId) return;
      setBusy(true);
      try {
        const result = await rpc<{ session: import("../../../clients/ts/src/index.ts").Session }>("session.fork", {
          session_id: sessionId,
          at_seq: atSeq,
          worktree: false,
        });
        const created = result.session;
        dispatch({ type: "session/upsert", session: created });
        await refreshSessions();
        await openSession(created.id, { focus: true });
        toast("success", `Forked into ${created.name}`);
        closePanel();
        return created;
      } catch (err) {
        notifyError(err, branch ? "branch" : "fork");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [closePanel, dispatch, notifyError, openSession, refreshSessions, rpc, sessionId, toast],
  );

  const choose = useCallback(
    async (item: PickerItem) => {
      if (!sessionId) return;
      switch (mode) {
        case "data": {
          if (dataKind === "commands") {
            const expanded = expandTemplate(item.preview ?? item.value, query.trim());
            await sendPrompt(sessionId, expanded);
            closePanel();
            return;
          }
          if (dataKind === "images") {
            dispatch({ type: "composer/insert", sessionId, text: `@${item.value} `, images: [item.value] });
            closePanel();
            return;
          }
          if (dataKind === "skills") {
            const parts = query.trim().split(/\s+/);
            const extra = parts.slice(1).join(" ").trim();
            dispatch({ type: "composer/insert", sessionId, text: `@${item.value}${extra ? ` ${extra}` : ""}` });
            record("skills", item.value);
            closePanel();
            return;
          }
          const insertKind = dataKind === "grep" ? "grep" : dataKind === "git" ? "git" : dataKind;
          dispatch({ type: "composer/insert", sessionId, text: `@${item.value} ` });
          record(insertKind, item.value);
          closePanel();
          return;
        }
        case "timeline": {
          closePanel();
          setTimeout(() => document.getElementById(`event-${item.value}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
          return;
        }
        case "rewind": {
          const seq = Number(item.value);
          if (!Number.isFinite(seq)) return;
          setPendingSeq(seq);
          setMode("rewind-scope");
          setItems([
            { value: "both", label: "Conversation and files", detail: "Roll back chat history and workspace files" },
            { value: "chat", label: "Conversation only", detail: "Roll back chat history, keep files" },
            { value: "files", label: "Files only", detail: "Restore workspace files, keep chat history" },
          ]);
          setSelected(0);
          return;
        }
        case "rewind-scope":
          if (pendingSeq !== null) await runRewind(pendingSeq, item.value);
          return;
        case "revert": {
          const seq = Number(item.value);
          if (!Number.isFinite(seq)) return;
          setPendingSeq(seq);
          setMode("revert-confirm");
          setItems([
            { value: "revert", label: `Revert e${seq}`, detail: "Remove this request and roll back only its file changes" },
            { value: "cancel", label: "Cancel", detail: "Keep the conversation unchanged" },
          ]);
          setSelected(0);
          return;
        }
        case "revert-confirm":
          if (pendingSeq !== null && item.value === "revert") await runRevert(pendingSeq);
          else closePanel();
          return;
        case "fork":
          await forkAt(item.value === "@all" ? null : Number(item.value), false);
          return;
        case "plugin": {
          setBusy(true);
          try {
            const result = await rpc<{ ok?: boolean; prompt?: string; body?: string; error?: string }>(
              "plugin.ui.action",
              {
                plugin: pluginProvider,
                id: pluginId,
                action: "picked",
                values: { item: item.value },
              },
            );
            if (result.error) toast("error", result.error);
            if (result.prompt) {
              dispatch({ type: "composer/insert", sessionId, text: result.prompt });
            }
            if (result.body && !result.prompt) toast("info", result.body);
            closePanel();
          } catch (err) {
            notifyError(err, "plugin picker");
          } finally {
            setBusy(false);
          }
          return;
        }
      }
    },
    [
      closePanel,
      dataKind,
      dispatch,
      forkAt,
      mode,
      notifyError,
      pendingSeq,
      pluginId,
      pluginProvider,
      query,
      record,
      rpc,
      runRevert,
      runRewind,
      sendPrompt,
      sessionId,
      toast,
    ],
  );

  const title = useMemo(() => {
    switch (mode) {
      case "data":
        return DATA_TITLES[dataKind] ?? "Picker";
      case "timeline":
        return "Timeline";
      case "rewind":
        return "Rewind checkpoint";
      case "rewind-scope":
        return `Rewind to e${pendingSeq ?? "?"} — scope`;
      case "revert":
        return "Revert user message";
      case "revert-confirm":
        return `Revert e${pendingSeq ?? "?"}?`;
      case "fork":
        return "Fork from checkpoint";
      case "plugin":
        return typeof context.title === "string" ? context.title : "Plugin picker";
    }
  }, [context.title, dataKind, mode, pendingSeq]);

  if (!sessionId) {
    return (
      <Panel title={title} onClose={closePanel}>
        <EmptyState title="No active thread" body="Focus a thread to use this picker." />
      </Panel>
    );
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected((index) => (filtered.length ? (index + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((index) => (filtered.length ? (index - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current && !busy) void choose(current);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (mode === "rewind-scope") setMode("rewind");
      else if (mode === "revert-confirm") setMode("revert");
      else closePanel();
    }
  };

  return (
    <Panel title={title} subtitle={session ? session.name : undefined} size="wide" onClose={closePanel}>
      <div className="picker-shell">
        <div className="picker-list-pane">
          {mode !== "rewind-scope" && mode !== "revert-confirm" ? (
            <input
              ref={inputRef}
              className="search-input full"
              placeholder={
                mode === "data" && dataKind === "grep"
                  ? "Search file contents…"
                  : mode === "plugin"
                    ? "Filter…"
                    : mode === "data"
                      ? "Filter…"
                      : "Search history…"
              }
              value={mode === "plugin" ? pluginQuery : query}
              onChange={(event) => {
                if (mode === "plugin") setPluginQuery(event.target.value);
                else setQuery(event.target.value);
              }}
              onKeyDown={onKeyDown}
            />
          ) : null}
          <ErrorNote message={error} />
          {loading && items.length === 0 ? <LoadingRow /> : null}
          {!loading && filtered.length === 0 ? (
            <EmptyState
              title="No matches"
              body={
                mode === "data" && dataKind === "grep"
                  ? "Type a search pattern to scan workspace files."
                  : "Try a different filter."
              }
            />
          ) : null}
          <div className="picker-rows" role="listbox" aria-label={title}>
            {filtered.map((item, index) => (
              <button
                key={`${item.value}-${index}`}
                type="button"
                role="option"
                aria-selected={index === selected}
                className={`choice picker-row ${index === selected ? "selected" : ""}`}
                onMouseEnter={() => setSelected(index)}
                onClick={() => {
                  if (!busy) void choose(item);
                }}
              >
                <span className="picker-row-label">{item.label}</span>
                {item.detail ? <span className="muted tiny picker-row-detail">{item.detail}</span> : null}
              </button>
            ))}
          </div>
          {mode === "data" && dataKind === "skills" && query.trim() ? (
            <p className="muted small">Arguments: {query.trim().split(/\s+/).slice(1).join(" ") || "(none)"}</p>
          ) : null}
        </div>
        <div className="picker-preview-pane">
          {preview ? (
            <pre className="picker-preview">{preview}</pre>
          ) : (
            <p className="muted small">Select a row to preview it.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}
