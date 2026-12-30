import { useEffect, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { fetchWebConfig } from "../api/web";
import type { BrowseResult } from "../api/web";
import type { Session } from "../../../clients/ts/src/index.ts";
import { TranscriptIcon } from "../transcript/icons";
import { ErrorNote, useActiveSession } from "./common";

export function BrowsePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, openSession, createSession, toast, notifyError, refreshSessions } = useRuntimeActions();
  const active = useActiveSession();
  const purpose = typeof context.purpose === "string" ? context.purpose : "new";
  const activeSessionId = typeof context.sessionId === "string" ? context.sessionId : active.sessionId;
  const activeSession = state.sessions.find((item) => item.id === activeSessionId) ?? active.session;
  const initialPath =
    (typeof context.path === "string" ? context.path : null) ??
    (purpose === "cd" || purpose === "project" ? activeSession?.cwd ?? null : null) ??
    state.activeCwd ??
    "";
  const [path, setPath] = useState(initialPath);
  const [pathInput, setPathInput] = useState(initialPath);
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [data, setData] = useState<BrowseResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [maxImages, setMaxImages] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      rpc<BrowseResult>("fs.browse", {
        path: path.trim() || undefined,
        show_hidden: showHidden,
        query: query.trim() || undefined,
      })
        .then((result) => {
          if (!alive) return;
          setData(result);
          setPath(result.path);
          setPathInput(result.path);
        })
        .catch((err) => {
          if (alive) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, query ? 120 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [path, showHidden, query, rpc]);

  useEffect(() => {
    if (purpose === "new") {
      fetchWebConfig()
        .then((config) => setMaxImages(config.images.max_prompt_images))
        .catch(() => undefined);
    }
  }, [purpose]);

  const title =
    purpose === "cd"
      ? "Change thread directory"
      : purpose === "project"
        ? "Open project"
        : progressTitle(purpose);

  const navigate = (next: string) => {
    setPath(next);
    setError(null);
  };

  const choose = async () => {
    if (!data?.path || busy) return;
    setBusy("choose");
    setError(null);
    try {
      if (purpose === "cd") {
        if (!activeSessionId) throw new Error("No active thread");
        const result = await rpc<{ session: Session }>("session.cd", {
          session_id: activeSessionId,
          path: data.path,
        });
        dispatch({ type: "session/upsert", session: result.session });
        await refreshSessions();
        toast("success", `Working directory set to ${result.session.cwd}`);
        closePanel();
      } else if (purpose === "project") {
        const result = await rpc<{ session: Session }>("project.open", { cwd: data.path });
        dispatch({ type: "session/upsert", session: result.session });
        await refreshSessions();
        await openSession(result.session.id);
        toast("success", `Opened project at ${data.path}`);
        closePanel();
      } else {
        const session = await createSession({
          cwd: data.path,
          name: name.trim() || undefined,
        });
        if (session) {
          toast("success", `Started ${session.name}`);
          closePanel();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "browse action");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title={title}
      subtitle={data?.path ?? "Server filesystem browser"}
      size="wide"
      onClose={closePanel}
      footer={
        <div className="row wrap gap-sm">
          {purpose === "new" ? (
            <input
              className="grow-input"
              placeholder="Thread name (optional · auto-named from first prompt)"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          ) : null}
          <button type="button" className="primary" disabled={!data?.path || busy !== null} onClick={() => void choose()}>
            {busy === "choose"
              ? "Working…"
              : purpose === "cd"
                ? `Use ${data?.path ?? "this folder"}`
                : purpose === "project"
                  ? "Open project here"
                  : `New thread in ${data?.path ?? "this folder"}`}
          </button>
        </div>
      }
    >
      <form
        className="row gap-sm wrap"
        onSubmit={(event) => {
          event.preventDefault();
          if (pathInput.trim()) navigate(pathInput.trim());
        }}
      >
        <button type="button" className="ghost" disabled={!data?.parent} onClick={() => data?.parent && navigate(data.parent)} title="Parent folder">
          ↑ Up
        </button>
        <input
          className="grow-input mono"
          aria-label="Current path"
          value={pathInput}
          onChange={(event) => setPathInput(event.target.value)}
          placeholder="/absolute/path"
        />
        <button type="submit" className="ghost">
          Go
        </button>
      </form>
      <div className="toolbar wrap">
        <input
          className="search-input"
          placeholder="Filter visible entries…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <label className="checkbox-row">
          <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
          <span>Show hidden</span>
        </label>
      </div>
      {data?.places && data.places.length > 0 ? (
        <div className="chip-list">
          {data.places.map((place) => (
            <button key={`${place.label}-${place.path}`} type="button" className="chip clickable" title={place.path} onClick={() => navigate(place.path)}>
              {place.label}
            </button>
          ))}
        </div>
      ) : null}
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow label="Reading directory…" /> : null}
      {data && data.entries.length === 0 ? (
        <EmptyState title="Empty folder" body={query ? "No entries match the filter." : "No visible entries here."} />
      ) : null}
      <div className="browse-list">
        {(data?.entries ?? []).map((entry) => (
          <button
            key={entry.path}
            type="button"
            className={`browse-row ${entry.kind === "dir" ? "dir" : "file"}`}
            onClick={() => entry.kind === "dir" && navigate(entry.path)}
            disabled={entry.kind !== "dir"}
            title={entry.kind === "dir" ? `Open ${entry.path}` : entry.path}
          >
            <span className="browse-icon" aria-hidden="true">
              <TranscriptIcon name={entry.kind === "dir" ? "chevron-right" : "file"} size={13} />
            </span>
            <span className="browse-name">{entry.name}</span>
            {entry.git ? <span className="badge badge-neutral">git</span> : null}
          </button>
        ))}
      </div>
      {data?.truncated ? <p className="notice notice-warn">Directory listing was truncated; use the path field to narrow it.</p> : null}
      {maxImages !== null ? <p className="muted small">New thread starts in this folder; prompts can attach up to {maxImages} images.</p> : null}
    </Panel>
  );
}

function progressTitle(purpose: string): string {
  if (purpose === "new") return "New thread";
  return "Folder browser";
}
