import { describe, expect, it } from "vitest";
import {
  columnsPaneRects,
  gridPaneRects,
  hackerPaneRects,
  rowsPaneRects,
  layoutPaneRects,
  normalizeLayoutName,
  paneDrawOrder,
  shouldTabbyFallback,
} from "../layout/geometry";
import { DEFAULT_LAYOUTS, LAYOUT_LABELS } from "../layout/layoutNames";

const AREA = { x: 0, y: 0, w: 800, h: 600 };

describe("TUI layout geometry", () => {
  it("rows splits 2 panes evenly and 3+ with columns-style geometric weights", () => {
    expect(rowsPaneRects({ x: 0, y: 0, w: 800, h: 600 }, 2)).toEqual([
      { x: 0, y: 300, w: 800, h: 300 },
      { x: 0, y: 0, w: 800, h: 300 },
    ]);
    // 600h, 3 panes: weights 3/6, 2/6, 1/6 => 300, 200, 100, laid out bottom-up.
    expect(rowsPaneRects({ x: 0, y: 0, w: 800, h: 600 }, 3)).toEqual([
      { x: 0, y: 300, w: 800, h: 300 },
      { x: 0, y: 100, w: 800, h: 200 },
      { x: 0, y: 0, w: 800, h: 100 },
    ]);
    // n=4 uses the same rounding as columns on 30px: [15, 9, 4, 2].
    expect(rowsPaneRects({ x: 0, y: 0, w: 100, h: 30 }, 4).map((rect) => rect.h)).toEqual([
      15, 9, 4, 2,
    ]);
    expect(rowsPaneRects(AREA, 0)).toEqual([]);
    expect(rowsPaneRects(AREA, 1)).toEqual([AREA]);
  });

  it("rows is the transpose of columns and accepts a minimum row height", () => {
    // Transpose: columns widths for 600x800 equal rows heights for 800x600.
    const columns = columnsPaneRects({ x: 0, y: 0, w: 600, h: 800 }, 4);
    const rows = rowsPaneRects({ x: 0, y: 0, w: 800, h: 600 }, 4);
    expect(rows.map((rect) => rect.h)).toEqual(columns.map((rect) => rect.w));
    expect(rows.map((rect) => rect.y)).toEqual([
      600 - rows[0].h,
      600 - rows[0].h - rows[1].h,
      600 - rows[0].h - rows[1].h - rows[2].h,
      0,
    ]);
    const readable = rowsPaneRects(AREA, 4, { minRowHeight: 200 });
    expect(readable.map((rect) => rect.h)).toEqual([300, 200, 200, 200]);
  });

  it("horizontal, stack-hori and stack-horizontal normalise to rows", () => {
    expect(normalizeLayoutName("horizontal")).toBe("rows");
    expect(normalizeLayoutName("stack-hori")).toBe("rows");
    expect(normalizeLayoutName("stack-horizontal")).toBe("rows");
    expect(layoutPaneRects("horizontal", AREA, 3)).toEqual(rowsPaneRects(AREA, 3));
    expect(layoutPaneRects("rows", AREA, 3)).toEqual(rowsPaneRects(AREA, 3));
  });

  it("fibonacci and fibonacci-diagonal spiral identically for the first panes", () => {
    const expected = [
      { x: 0, y: 0, w: 400, h: 600 },
      { x: 400, y: 0, w: 400, h: 300 },
      { x: 400, y: 300, w: 400, h: 300 },
    ];
    expect(layoutPaneRects("fibonacci", AREA, 3)).toEqual(expected);
    expect(layoutPaneRects("fibonacci-diagonal", AREA, 3)).toEqual(expected);
  });

  it("fibonacci fifth pane alternates direction", () => {
    const rects = layoutPaneRects("fibonacci", AREA, 5);
    expect(rects).toHaveLength(5);
    // index 2 takes the second half of a vertical cut; the final pane fills
    // the remaining rectangle.
    expect(rects[2]).toEqual({ x: 600, y: 300, w: 200, h: 300 });
    expect(rects[4]).toEqual({ x: 400, y: 300, w: 200, h: 150 });
  });

  it("grid centres cells and offsets an incomplete final row", () => {
    expect(gridPaneRects(AREA, 3)).toEqual([
      { x: 0, y: 0, w: 400, h: 300 },
      { x: 400, y: 0, w: 400, h: 300 },
      { x: 200, y: 300, w: 400, h: 300 },
    ]);
  });

  it("grid offsets remainders on odd containers", () => {
    expect(gridPaneRects({ x: 10, y: 20, w: 801, h: 601 }, 2)).toEqual([
      { x: 10, y: 20, w: 400, h: 601 },
      { x: 410, y: 20, w: 400, h: 601 },
    ]);
  });

  it("stack-down and stack-up place the master correctly", () => {
    expect(layoutPaneRects("stack-down", AREA, 3)).toEqual([
      { x: 0, y: 0, w: 800, h: 300 },
      { x: 0, y: 300, w: 400, h: 300 },
      { x: 400, y: 300, w: 400, h: 300 },
    ]);
    expect(layoutPaneRects("stack-up", AREA, 3)).toEqual([
      { x: 0, y: 300, w: 800, h: 300 },
      { x: 0, y: 0, w: 400, h: 300 },
      { x: 400, y: 0, w: 400, h: 300 },
    ]);
    // The legacy names produce exactly the same rectangles.
    expect(layoutPaneRects("stack-vert", AREA, 3)).toEqual(
      layoutPaneRects("stack-down", AREA, 3),
    );
    expect(layoutPaneRects("stack-vertical", AREA, 3)).toEqual(
      layoutPaneRects("stack-down", AREA, 3),
    );
    expect(layoutPaneRects("buttom", AREA, 3)).toEqual(
      layoutPaneRects("stack-up", AREA, 3),
    );
    expect(layoutPaneRects("bottom", AREA, 3)).toEqual(
      layoutPaneRects("stack-up", AREA, 3),
    );
    expect(layoutPaneRects("main-bottom", AREA, 3)).toEqual(
      layoutPaneRects("stack-up", AREA, 3),
    );
    expect(layoutPaneRects("bottom-master", AREA, 3)).toEqual(
      layoutPaneRects("stack-up", AREA, 3),
    );
  });

  it("columns uses geometric weights and supports a readable minimum width", () => {
    expect(columnsPaneRects(AREA, 3)).toEqual([
      { x: 0, y: 0, w: 400, h: 600 },
      { x: 400, y: 0, w: 267, h: 600 },
      { x: 667, y: 0, w: 133, h: 600 },
    ]);
    const readable = columnsPaneRects(AREA, 3, { minColumnWidth: 300 });
    expect(readable.map((rect) => rect.w)).toEqual([400, 300, 300]);
    expect(readable.reduce((total, rect) => total + rect.w, 0)).toBe(1000);
  });

  it("hacker stacks 80% cards and paints the focused card last", () => {
    expect(hackerPaneRects(AREA, 3)).toEqual([
      { x: 58, y: 42, w: 640, h: 480 },
      { x: 33, y: 24, w: 640, h: 480 },
      { x: 8, y: 6, w: 640, h: 480 },
    ]);
    expect(paneDrawOrder("hacker", 3, 1)).toEqual([0, 2, 1]);
    expect(paneDrawOrder("grid", 3, 1)).toEqual([0, 1, 2]);
  });

  it("tabby returns the whole area and aliases normalise", () => {
    expect(layoutPaneRects("tabby", AREA, 4)).toEqual([AREA]);
    expect(normalizeLayoutName("stack-up")).toBe("stack-up");
    expect(normalizeLayoutName("stack-down")).toBe("stack-down");
    expect(normalizeLayoutName("buttom")).toBe("stack-up");
    expect(normalizeLayoutName("bottom")).toBe("stack-up");
    expect(normalizeLayoutName("main-bottom")).toBe("stack-up");
    expect(normalizeLayoutName("bottom-master")).toBe("stack-up");
    expect(normalizeLayoutName("stack-vert")).toBe("stack-down");
    expect(normalizeLayoutName("stack-vertical")).toBe("stack-down");
    expect(normalizeLayoutName("dwindle")).toBe("fibonacci-diagonal");
  });

  it("default layouts and labels use the canonical stack names", () => {
    expect(DEFAULT_LAYOUTS).toEqual([
      "stack-up",
      "fibonacci",
      "fibonacci-diagonal",
      "grid",
      "rows",
      "stack-down",
      "hacker",
      "tabby",
      "columns",
    ]);
    expect(DEFAULT_LAYOUTS).not.toContain("buttom");
    expect(DEFAULT_LAYOUTS).not.toContain("stack-vert");
    expect(LAYOUT_LABELS["stack-up"]).toBe("Stack up");
    expect(LAYOUT_LABELS["stack-down"]).toBe("Stack down");
    expect(LAYOUT_LABELS["buttom"]).toBeUndefined();
    expect(LAYOUT_LABELS["stack-vert"]).toBeUndefined();
  });

  it("narrow containers temporarily fall back to tabby without changing layout", () => {
    expect(shouldTabbyFallback(600, [{ x: 0, y: 0, w: 600, h: 800 }], 1)).toBe(true);
    expect(shouldTabbyFallback(800, [{ x: 0, y: 0, w: 279, h: 300 }], 2)).toBe(true);
    expect(shouldTabbyFallback(800, [{ x: 0, y: 0, w: 400, h: 300 }], 2)).toBe(false);
    expect(shouldTabbyFallback(900, [{ x: 0, y: 0, w: 100, h: 100 }], 1)).toBe(false);
    expect(shouldTabbyFallback(1200, [{ x: 0, y: 0, w: 100, h: 100 }], 4)).toBe(false);
  });
});
