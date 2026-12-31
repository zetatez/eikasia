import { useCallback, useEffect, useState } from "react";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { fetchWebConfig } from "../api/web";
import type { BrowseResult, BrowseEntry } from "../api/web";
import type { Session } from "../../../clients/ts/src/index.ts";
import { TranscriptIcon } from "../transcript/icons";
import { ErrorNote, useActiveSession } from "./common";

type Purpose = "new" | "cd" | "project";
type Crumb = { label: string; path: string };

function crumbsFor(path: string): Crumb[] {
  const parts = path.split("/").filter(Boolean);
  const crumbs: Crumb[] = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function placeLabel(label: string): string {
  if (label === "Home") return "Home";
  if (label === "Root") return "Root";
  if (label === "Current") return "Current folder";
  return label;
}

export function BrowsePanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({ activeCwd: s.activeCwd, sessions: s.sessions }),
    shallowEqual,
  );
  const { rpc, dispatch, closePanel, openSession, createSession, toast, notifyError, refreshSessions } = useRuntimeActions();
  const active = useActiveSession();
  const purpose = (typeof context.purpose === "string" ? context.purpose : "new") as Purpose;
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
  const [activeIndex, setActiveIndex] = useState(0);
  const loadingOrBusy = busy !== null || loading;

  const entries: BrowseEntry[] = data?.entries ?? [];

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
          setActiveIndex(0);
        })
        .catch((err) => {
          if (alive) {
            setError(err instanceof Error ? err.message : String(err));
            setData(null);
          }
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
    purpose === "cd" ? "Change thread directory" : purpose === "project" ? "Open project" : "New thread";

  const navigate = useCallback((next: string) => {
    setPath(next);
    setError(null);
  }, []);

  const clampedActive = entries.length === 0 ? -1 : Math.min(Math.max(0, activeIndex), entries.length - 1);
  const selectable = entries
    .map((entry, index) => (entry.kind === "dir" ? index : -1))
    .filter((index) => index >= 0);
  const activeRow =
    clampedActive >= 0 && entries[clampedActive]?.kind === "dir"
      ? clampedActive
      : selectable[0] ?? -1;

  const submitPath = () => {
    const next = pathInput.trim();
    if (!next) {
      // Empty input returns to the current workspace directory.
      navigate(state.activeCwd || path);
      return;
    }
    navigate(next);
  };

  const choose = async () => {
    if (!data?.path || busy || loading) return;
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
        } else {
          setError("Could not create thread. Check the server connection and try again.");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "browse action");
    } finally {
      setBusy(null);
    }
  };

  const moveActive = (delta: number) => {
    if (selectable.length === 0) return;
    const position = selectable.indexOf(activeRow);
    const next =
      position < 0
        ? delta > 0
          ? 0
          : selectable.length - 1
        : Math.min(selectable.length - 1, Math.max(0, position + delta));
    setActiveIndex(selectable[next]);
  };

  const enterRow = (entry: BrowseEntry, index: number) => {
    if (entry.kind === "dir") {
      setActiveIndex(index);
      navigate(entry.path);
    }
  };

  const onListKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (loadingOrBusy) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      if (selectable.length) setActiveIndex(selectable[0]);
    } else if (event.key === "End") {
      event.preventDefault();
      if (selectable.length) setActiveIndex(selectable[selectable.length - 1]);
    } else if (event.key === "PageDown") {
      event.preventDefault();
      moveActive(10);
    } else if (event.key === "PageUp") {
      event.preventDefault();
      moveActive(-10);
    } else if (event.key === "Enter") {
      if (clampedActive >= 0 && entries[clampedActive]?.kind === "dir") {
        event.preventDefault();
        enterRow(entries[clampedActive], clampedActive);
      }
    }
  };

  const primaryLabel =
    busy === "choose"
      ? "Working…"
      : purpose === "cd"
        ? "Use this folder"
        : purpose === "project"
          ? "Open project here"
          : "Create thread";

  const footer = (
    <div className="browse-footer">
      {purpose === "new" ? (
        <>
          {maxImages !== null ? (
            <p className="browse-hint muted small">
              Threads start in the selected folder; prompts can attach up to {maxImages} images.
            </p>
          ) : null}
          <label className="browse-name-field">
            <span className="browse-field-label">Thread name</span>
            <input
              placeholder="Optional — auto-named from the first prompt"
              value={name}
              disabled={busy !== null}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void choose();
                }
              }}
            />
          </label>
        </>
      ) : null}
      <div className="row wrap gap-sm browse-footer-buttons">
        <button type="button" className="ghost" onClick={closePanel} disabled={busy !== null}>
          Cancel
        </button>
        <button type="button" className="primary browse-create" disabled={!data?.path || loadingOrBusy} onClick={() => void choose()}>
          {primaryLabel}
        </button>
      </div>
    </div>
  );

  const crumbs = crumbsFor(path);

  return (
    <Panel
      title={title}
      subtitle={
        purpose === "new"
          ? "Choose the folder this thread starts in"
          : purpose === "cd"
            ? "Choose a new working directory for this thread"
            : "Choose an existing folder to open as a project"
      }
      size="normal"
      className="browse-dialog"
      onClose={closePanel}
      footer={footer}
    >
      <nav className="browse-nav" aria-label="Current location">
        <div className="browse-path">
          <span className="browse-path-icon" aria-hidden="true"><TranscriptIcon name="folder" size={14} /></span>
          <span className="browse-crumbs">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <span key={crumb.path} className="browse-crumb-wrap">
                  {last ? (
                    <span className="browse-crumb current" aria-current="page" title={crumb.path}>{crumb.label}</span>
                  ) : (
                    <button type="button" className="browse-crumb" title={crumb.path} onClick={() => navigate(crumb.path)}>
                      {crumb.label}
                    </button>
                  )}
                  {!last ? <span className="browse-sep" aria-hidden="true">/</span> : null}
                </span>
              );
            })}
          </span>
        </div>
        <div className="browse-nav-actions">
          <button
            type="button"
            className="ghost browse-up"
            disabled={!data?.parent || loadingOrBusy}
            onClick={() => data?.parent && navigate(data.parent)}
            title="Parent folder"
          >
            <span aria-hidden="true">↑</span> Up
          </button>
        </div>
      </nav>
      <form
        className="browse-go-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) submitPath();
        }}
      >
        <input
          className="grow-input mono browse-path-input"
          aria-label="Current path"
          value={pathInput}
          disabled={busy !== null}
          onChange={(event) => setPathInput(event.target.value)}
          placeholder="/absolute/path"
        />
        <button type="submit" className="ghost" disabled={loadingOrBusy}>
          Go
        </button>
      </form>
      {data?.places && data.places.length > 0 ? (
        <div className="chip-list browse-places" aria-label="Shortcuts">
          {data.places
            .filter((place) => !(place.label === "Current" && place.path === data.path))
            .map((place) => (
              <button
                key={`${place.label}-${place.path}`}
                type="button"
                className="chip clickable browse-place"
                title={place.path}
                disabled={loadingOrBusy}
                onClick={() => navigate(place.path)}
              >
                {placeLabel(place.label)}
              </button>
            ))}
          {state.activeCwd && state.activeCwd !== data?.path ? (
            <button
              type="button"
              className="chip clickable browse-place browse-workspace"
              title={state.activeCwd}
              disabled={loadingOrBusy}
              onClick={() => navigate(state.activeCwd)}
            >
              Workspace
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="browse-filter">
        <input
          className="search-input"
          aria-label="Filter entries"
          placeholder="Filter entries…"
          value={query}
          disabled={busy !== null}
          onChange={(event) => setQuery(event.target.value)}
        />
        <label className="browse-switch">
          <input
            type="checkbox"
            role="switch"
            checked={showHidden}
            disabled={busy !== null}
            onChange={(event) => setShowHidden(event.target.checked)}
          />
          <span>Show hidden</span>
        </label>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <LoadingRow label="Reading directory…" /> : null}
      {loading && data ? <div className="browse-loading-inline" role="status" aria-live="polite">Updating…</div> : null}
      {data ? (
        <div className="browse-selected" role="group" aria-label="Selected folder">
          <span className="browse-selected-icon" aria-hidden="true">
            <TranscriptIcon name="check" size={15} />
          </span>
          <span className="browse-selected-copy">
            <span className="browse-selected-label">Selected folder</span>
            <code className="browse-selected-path" title={data.path}>{data.path}</code>
          </span>
          <span className="badge badge-accent browse-selected-badge">
            {purpose === "new" ? "Thread starts here" : purpose === "cd" ? "Working directory" : "Project root"}
          </span>
        </div>
      ) : null}
      {data && entries.length === 0 ? (
        <EmptyState
          title="Empty folder"
          body={query ? "No entries match the filter." : "No visible entries here. Turn on Show hidden to see dotfiles."}
        />
      ) : null}
      <div
        className="browse-list"
        role="listbox"
        aria-label="Directory contents"
        tabIndex={0}
        data-autofocus
        aria-activedescendant={activeRow >= 0 ? `browse-row-${activeRow}` : undefined}
        onKeyDown={onListKeyDown}
      >
        {entries.map((entry, index) => {
          const active = index === activeRow;
          return (
            <button
              key={entry.path}
              id={`browse-row-${index}`}
              type="button"
              role="option"
              aria-selected={active}
              className={`browse-row ${entry.kind === "dir" ? "dir" : "file"}${active ? " active" : ""}`}
              onClick={() => enterRow(entry, index)}
              disabled={loadingOrBusy || entry.kind !== "dir"}
              tabIndex={-1}
              title={entry.kind === "dir" ? `Open ${entry.path}` : `${entry.path} (not a folder)`}
            >
              <span className="browse-icon" aria-hidden="true">
                <TranscriptIcon name={entry.kind === "dir" ? "folder" : "file"} size={15} />
              </span>
              <span className="browse-name">{entry.name}</span>
              {entry.git ? <span className="badge badge-neutral">git</span> : null}
              {entry.kind === "dir" ? (
                <span className="browse-enter-hint" aria-hidden="true">
                  <TranscriptIcon name="chevron-right" size={14} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {data?.truncated ? <p className="notice notice-warn">Directory listing was truncated; use the path field to narrow it.</p> : null}
    </Panel>
  );
}
