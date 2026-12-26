import { useMemo, type CSSProperties } from "react";
import { layoutPaneRects, paneDrawOrder, shouldTabbyFallback, type Rect } from "../layout/geometry";
import { useElementSize } from "../layout/hooks";
import { useRuntime } from "../state/runtime";
import type { Session } from "../../../clients/ts/src/index.ts";
import { EmptyState } from "../components/Panel";
import { SessionPane } from "./Pane";
import { TabbyTabs } from "./TabbyTabs";

function rectStyle(rect: Rect): CSSProperties {
  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.w}px`,
    height: `${rect.h}px`,
  };
}

export function PaneGrid({
  sessions,
  focusedId,
  layout,
  onFocus,
  onNew,
  onBrowse,
}: {
  sessions: Session[];
  focusedId: string | null;
  layout: string;
  onFocus: (id: string) => void;
  onNew: () => void;
  onBrowse: () => void;
}) {
  const { state, removePane, focusPane, openSession } = useRuntime();
  const [ref, size] = useElementSize<HTMLDivElement>();
  const count = sessions.length;
  const activeId = focusedId && sessions.some((item) => item.id === focusedId)
    ? focusedId
    : sessions[0]?.id ?? null;
  const activeIndex = Math.max(0, sessions.findIndex((item) => item.id === activeId));

  const rects = useMemo(() => {
    if (size.width === 0 || size.height === 0 || count === 0) return [];
    const minColumnWidth = layout === "columns" ? 300 : undefined;
    return layoutPaneRects(
      layout,
      { x: 0, y: 0, w: size.width, h: size.height },
      count,
      { minColumnWidth },
    );
  }, [count, layout, size.height, size.width]);

  const viewportWidth = size.width > 0
    ? size.width
    : typeof window !== "undefined" && window.innerWidth
      ? window.innerWidth
      : 1440;
  const fallback = count > 0 && shouldTabbyFallback(viewportWidth, rects, count);
  const tabby = layout === "tabby" || fallback;
  const drawOrder = useMemo(() => paneDrawOrder(layout, count, activeIndex), [activeIndex, count, layout]);

  const recent = count === 0
    ? [...state.sessions]
        .filter((session) => !session.archived)
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, 6)
    : [];
  const activeTab = tabby ? sessions.find((item) => item.id === activeId) : null;
  const boundsWidth = Math.max(size.width, ...rects.map((item) => item.x + item.w));
  const boundsHeight = Math.max(size.height, ...rects.map((item) => item.y + item.h));
  const scrollable = layout === "columns" && boundsWidth > size.width;

  return (
    // The measuring root stays mounted across empty/tabby/pane-grid states so
    // resizing from desktop to mobile (and back) keeps updating the fallback.
    <div ref={ref} className="pane-root">
      {count === 0 ? (
        <div className="pane-empty">
          <EmptyState
            title="No threads open in this workspace"
            body="Start a new thread here, open a folder, or reopen a recent conversation."
            action={
              <div className="row gap-sm wrap center">
                <button type="button" className="primary" onClick={onNew}>New thread</button>
                <button type="button" className="ghost" onClick={onBrowse}>Open folder…</button>
              </div>
            }
          />
          {recent.length > 0 ? (
            <div className="recent-list">
              <h3>Recent threads</h3>
              <div className="list">
                {recent.map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    className="list-row recent-row"
                    onClick={() => void openSession(session.id)}
                  >
                    <span>
                      <strong>{session.name}</strong>
                      <span className="muted small block">{session.cwd}</span>
                    </span>
                    <span className="badge badge-neutral">{session.status}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : tabby ? (
        <div className="tabby-layout">
          <TabbyTabs
            sessions={sessions}
            focusedId={activeId}
            onFocus={focusPane}
            onClose={removePane}
            narrowFallback={fallback && layout !== "tabby"}
          />
          {activeTab ? (
            <div className="tabby-body">
              <SessionPane
                session={activeTab}
                focused
                index={activeIndex}
                onFocus={() => undefined}
                compactHeader
              />
            </div>
          ) : null}
        </div>
      ) : (
        <div className={`pane-grid-scroll ${scrollable ? "scroll-x" : ""}`}>
          <div
            className={`pane-stage ${layout === "hacker" ? "hacker" : ""}`}
            style={{ width: `${boundsWidth}px`, height: `${boundsHeight}px` }}
          >
            {sessions.map((session, index) => {
              const rect = rects[index];
              if (!rect) return null;
              const focused = session.id === activeId;
              const orderIndex = drawOrder.indexOf(index);
              return (
                <div
                  key={session.id}
                  className={`pane-slot ${focused ? "focused" : ""} ${layout}`}
                  style={{
                    ...rectStyle(rect),
                    zIndex: layout === "hacker" ? orderIndex + 1 : focused ? 2 : 1,
                  }}
                >
                  <SessionPane
                    session={session}
                    focused={focused}
                    index={index}
                    onFocus={() => {
                      focusPane(session.id);
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
