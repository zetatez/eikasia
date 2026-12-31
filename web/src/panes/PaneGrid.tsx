import { memo, useEffect, useMemo, useRef, type CSSProperties } from "react";
import { layoutPaneRects, paneDrawOrder, shouldTabbyFallback, type Rect } from "../layout/geometry";
import { useElementSize } from "../layout/hooks";
import { useRuntimeActions, useRuntimeSelector } from "../state/runtime";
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

export const PaneGrid = memo(function PaneGrid({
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
  const { removePane, focusPane, openSession } = useRuntimeActions();
  const allSessions = useRuntimeSelector((state) => state.sessions);
  const [ref, size] = useElementSize<HTMLDivElement>();
  const count = sessions.length;
  const activeId = focusedId && sessions.some((item) => item.id === focusedId)
    ? focusedId
    : sessions[0]?.id ?? null;
  const activeIndex = Math.max(0, sessions.findIndex((item) => item.id === activeId));

  const rects = useMemo(() => {
    if (size.width === 0 || size.height === 0 || count === 0) return [];
    const minColumnWidth = layout === "columns" ? 300 : undefined;
    const minRowHeight = layout === "rows" ? 200 : undefined;
    return layoutPaneRects(
      layout,
      { x: 0, y: 0, w: size.width, h: size.height },
      count,
      { minColumnWidth, minRowHeight },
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
    ? [...allSessions]
        .filter((session) => !session.archived)
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, 6)
    : [];
  const activeTab = tabby ? sessions.find((item) => item.id === activeId) : null;
  const boundsWidth = Math.max(size.width, ...rects.map((item) => item.x + item.w));
  const boundsHeight = Math.max(size.height, ...rects.map((item) => item.y + item.h));
  const scrollX = layout === "columns" && boundsWidth > size.width;
  const scrollY = layout === "rows" && boundsHeight > size.height;
  const scrollClass = scrollX ? "scroll-x" : scrollY ? "scroll-y" : "";
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scrollY || !scrollRef.current) return;
    // Rows are bottom-anchored: start at the bottom so session 1 is visible
    // when the configured minimum row height makes the stack overflow.
    scrollRef.current.scrollTop = boundsHeight - size.height;
  }, [boundsHeight, scrollY, size.height]);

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
                    <strong>{session.name}</strong>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : tabby ? (
        <div className="tabby-layout">
          {activeTab ? (
            <div className="tabby-body">
              <SessionPane
                session={activeTab}
                focused
                onFocus={() => undefined}
                compactHeader
              />
            </div>
          ) : null}
          {/* Tabs sit directly above the shared composer, like the TUI strip. */}
          <TabbyTabs
            sessions={sessions}
            focusedId={activeId}
            onFocus={focusPane}
            onClose={removePane}
          />
        </div>
      ) : (
        <div ref={scrollRef} className={`pane-grid-scroll ${scrollClass}`}>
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
});
