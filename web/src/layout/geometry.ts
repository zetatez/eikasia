export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GeometryOptions {
  /** Keep very narrow columns readable for web panes; 0 matches the TUI exactly. */
  minColumnWidth?: number;
  /** Keep very short rows readable for web panes; 0 matches the TUI exactly. */
  minRowHeight?: number;
}

const floor = Math.floor;

function rect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w: Math.max(0, floor(w)), h: Math.max(0, floor(h)) };
}

/** Split `total` into the TUI running-remainder shares: remainder goes last. */
function splitShares(total: number, count: number): number[] {
  const out: number[] = [];
  let left = total;
  for (let index = 0; index < count; index++) {
    const remaining = count - index;
    const size = floor(left / remaining);
    out.push(size);
    left -= size;
  }
  return out;
}

export function fibonacciPaneRects(area: Rect, count: number): Rect[] {
  if (count <= 0) return [];
  const rects: Rect[] = [];
  let remaining = area;
  for (let index = 0; index < count; index++) {
    if (index + 1 === count) {
      rects.push(remaining);
      break;
    }
    const vertical = index % 4 === 0 || index % 4 === 2;
    const takeSecond = index % 4 >= 2;
    let first: Rect;
    let second: Rect;
    if (vertical) {
      const firstW = floor((remaining.w * 50) / 100);
      first = rect(remaining.x, remaining.y, firstW, remaining.h);
      second = rect(remaining.x + firstW, remaining.y, remaining.w - firstW, remaining.h);
    } else {
      const firstH = floor((remaining.h * 50) / 100);
      first = rect(remaining.x, remaining.y, remaining.w, firstH);
      second = rect(remaining.x, remaining.y + firstH, remaining.w, remaining.h - firstH);
    }
    if (takeSecond) {
      rects.push(second);
      remaining = first;
    } else {
      rects.push(first);
      remaining = second;
    }
  }
  return rects;
}

export function fibonacciDiagonalPaneRects(area: Rect, count: number): Rect[] {
  if (count <= 0) return [];
  const rects: Rect[] = [];
  let remaining = area;
  for (let index = 0; index < count; index++) {
    if (index + 1 === count) {
      rects.push(remaining);
      break;
    }
    let first: Rect;
    let second: Rect;
    if (index % 2 === 0) {
      const firstW = floor((remaining.w * 50) / 100);
      first = rect(remaining.x, remaining.y, firstW, remaining.h);
      second = rect(remaining.x + firstW, remaining.y, remaining.w - firstW, remaining.h);
    } else {
      const firstH = floor((remaining.h * 50) / 100);
      first = rect(remaining.x, remaining.y, remaining.w, firstH);
      second = rect(remaining.x, remaining.y + firstH, remaining.w, remaining.h - firstH);
    }
    rects.push(first);
    remaining = second;
  }
  return rects;
}

export function gridPaneRects(area: Rect, count: number): Rect[] {
  if (count <= 0) return [];
  let cols = 1;
  while (cols * cols < count) cols++;
  const rows = Math.ceil(count / cols);
  const cellW = floor(area.w / cols);
  const cellH = floor(area.h / rows);
  const offsetX = floor((area.w - cols * cellW) / 2);
  const offsetY = floor((area.h - rows * cellH) / 2);
  const rects: Rect[] = [];
  for (let i = 0; i < count; i++) {
    let x = area.x + offsetX + (i % cols) * cellW;
    const y = area.y + offsetY + floor(i / cols) * cellH;
    if (i >= cols * (rows - 1) && count !== cols * rows) {
      const empty = cols - (count % cols);
      x += floor(((cellW + offsetX) * empty) / 2);
    }
    rects.push(rect(x, y, cellW, cellH));
  }
  return rects;
}

export function stackPaneRects(
  area: Rect,
  count: number,
  masterBottom: boolean,
): Rect[] {
  if (count <= 0) return [];
  if (count === 1) return [area];
  const masterHeight =
    area.h === 0 ? 0 : Math.max(1, Math.min(area.h, floor((area.h * 50) / 100)));
  const stackHeight = Math.max(0, area.h - masterHeight);
  const masterY = masterBottom ? area.y + stackHeight : area.y;
  const stackTop = masterBottom ? area.y : area.y + masterHeight;
  const slaves = count - 1;
  const rects: Rect[] = [rect(area.x, masterY, area.w, masterHeight)];
  const total = area.w;
  let position = area.x;
  let left = total;
  for (let index = 0; index < slaves; index++) {
    const remaining = slaves - index;
    const size = floor(left / remaining);
    rects.push(rect(position, stackTop, size, stackHeight));
    position += size;
    left -= size;
  }
  return rects;
}

export function hackerPaneRects(area: Rect, count: number): Rect[] {
  if (count <= 0) return [];
  const cardWidth = Math.max(4, Math.min(area.w, floor((area.w * 80) / 100)));
  const cardHeight = Math.max(1, Math.min(area.h, floor((area.h * 80) / 100)));
  const left = area.x;
  const top = area.y;
  const centerX = left + floor((area.w - cardWidth) / 2);
  const centerY = top + floor((area.h - cardHeight) / 2);
  const initialX = left + Math.max(1, floor(area.w / 100));
  const initialY = top + Math.max(1, floor(area.h / 100));
  const stepX = Math.max(1, floor(area.w / 32));
  const stepY = Math.max(1, floor(area.h / 32));
  const rects: Rect[] = [];
  for (let index = 0; index < count; index++) {
    const back = count - index - 1;
    let x = initialX + back * stepX;
    let y = initialY + back * stepY;
    if (y + cardHeight > top + area.h || x + cardWidth > left + area.w) {
      x = centerX;
      y = centerY;
    }
    rects.push(rect(Math.max(left, x), Math.max(top, y), cardWidth, cardHeight));
  }
  return rects;
}

export function columnsPaneRects(
  area: Rect,
  count: number,
  options: GeometryOptions = {},
): Rect[] {
  if (count <= 0) return [];
  if (count === 1) return [area];
  const minWidth = options.minColumnWidth ?? 0;
  const width = area.w;
  if (width <= 0) return Array.from({ length: count }, () => rect(area.x, area.y, 0, area.h));
  const visible = minWidth > 0 ? count : count <= width ? count : Math.min(count, width);
  const widths = new Array<number>(visible).fill(0);
  if (visible === 1) {
    widths[0] = width;
  } else if (visible === 2) {
    widths[0] = Math.ceil(width / 2);
    widths[1] = width - widths[0];
  } else {
    const rest = visible - 1;
    if (rest <= 40) {
      const series = 2 ** rest - 1;
      const total = series * 2;
      let cumulative = series;
      const firstEnd = floor((width * cumulative + total / 2) / total);
      widths[0] = firstEnd;
      let previousEnd = firstEnd;
      for (let index = 0; index < rest; index++) {
        const weight = 2 ** (rest - 1 - index);
        cumulative += weight;
        const end = floor((width * cumulative + total / 2) / total);
        widths[1 + index] = end - previousEnd;
        previousEnd = end;
      }
    } else {
      widths.fill(1);
      widths[0] += width - visible;
    }
  }
  // Match the TUI minimum of one cell, then optionally lift web columns to a
  // readable pixel width; in that case the grid scrolls horizontally.
  for (let index = 0; index < visible; index++) {
    while (widths[index] <= 0) {
      let donor = -1;
      for (let earlier = 0; earlier < index; earlier++) {
        if (widths[earlier] > 1) {
          donor = earlier;
          break;
        }
      }
      if (donor === -1) break;
      widths[donor] -= 1;
      widths[index] += 1;
    }
  }
  if (minWidth > 0) {
    for (let index = 0; index < visible; index++) {
      if (widths[index] < minWidth) widths[index] = minWidth;
    }
  }
  const rects: Rect[] = [];
  let x = area.x;
  for (const w of widths) {
    rects.push(rect(x, area.y, w, area.h));
    x += w;
  }
  return rects;
}

export function rowsPaneRects(
  area: Rect,
  count: number,
  options: GeometryOptions = {},
): Rect[] {
  if (count <= 0) return [];
  if (count === 1) return [area];
  const minHeight = options.minRowHeight ?? 0;
  const height = area.h;
  if (height <= 0) return Array.from({ length: count }, () => rect(area.x, area.y, area.w, 0));
  const visible = minHeight > 0 ? count : count <= height ? count : Math.min(count, height);
  const heights = new Array<number>(visible).fill(0);
  if (visible === 1) {
    heights[0] = height;
  } else if (visible === 2) {
    heights[0] = Math.ceil(height / 2);
    heights[1] = height - heights[0];
  } else {
    const rest = visible - 1;
    if (rest <= 40) {
      const series = 2 ** rest - 1;
      const total = series * 2;
      let cumulative = series;
      const firstEnd = floor((height * cumulative + floor(total / 2)) / total);
      heights[0] = firstEnd;
      let previousEnd = firstEnd;
      for (let index = 0; index < rest; index++) {
        const weight = 2 ** (rest - 1 - index);
        cumulative += weight;
        const end = floor((height * cumulative + floor(total / 2)) / total);
        heights[1 + index] = end - previousEnd;
        previousEnd = end;
      }
    } else {
      heights.fill(1);
      heights[0] += height - visible;
    }
  }
  for (let index = 0; index < visible; index++) {
    while (heights[index] <= 0) {
      let donor = -1;
      for (let earlier = 0; earlier < index; earlier++) {
        if (heights[earlier] > 1) {
          donor = earlier;
          break;
        }
      }
      if (donor === -1) break;
      heights[donor] -= 1;
      heights[index] += 1;
    }
  }
  if (minHeight > 0) {
    for (let index = 0; index < visible; index++) {
      if (heights[index] < minHeight) heights[index] = minHeight;
    }
  }
  // Rows stack bottom-up: session 1 (index 0) sits at the bottom and later
  // sessions stack above it, so the visual top-to-bottom order is reversed
  // while rects[index] still belongs to sessions[index].
  const rects: Rect[] = [];
  let y = area.y;
  for (let index = visible - 1; index >= 0; index--) {
    const h = heights[index];
    rects[index] = rect(area.x, y, area.w, h);
    y += h;
  }
  return rects;
}

export function normalizeLayoutName(raw: string): string {
  const name = raw.trim().toLowerCase().replace(/_/g, "-");
  if (name === "dwindle" || name === "fibonacci-dwindle") return "fibonacci-diagonal";
  if (
    name === "buttom" ||
    name === "bottom" ||
    name === "main-bottom" ||
    name === "bottom-master"
  ) {
    return "stack-up";
  }
  if (name === "column" || name === "columns-only" || name === "col") return "columns";
  if (name === "horizontal" || name === "stack-hori" || name === "stack-horizontal") return "rows";
  if (name === "stack-vert" || name === "stack-vertical") return "stack-down";
  return name;
}

export function layoutPaneRects(
  layout: string,
  area: Rect,
  count: number,
  options: GeometryOptions = {},
): Rect[] {
  const name = normalizeLayoutName(layout);
  switch (name) {
    case "rows":
      return rowsPaneRects(area, count, options);
    case "fibonacci":
      return fibonacciPaneRects(area, count);
    case "fibonacci-diagonal":
      return fibonacciDiagonalPaneRects(area, count);
    case "grid":
      return gridPaneRects(area, count);
    case "stack-down":
      return stackPaneRects(area, count, false);
    case "stack-up":
      return stackPaneRects(area, count, true);
    case "hacker":
      return hackerPaneRects(area, count);
    case "columns":
      return columnsPaneRects(area, count, options);
    case "tabby":
      return [area];
    default:
      return stackPaneRects(area, count, true);
  }
}

/** Paint order: the focused hacker card is drawn last (on top). */
export function paneDrawOrder(layout: string, count: number, focusedIndex: number): number[] {
  const order = Array.from({ length: count }, (_, index) => index);
  if (normalizeLayoutName(layout) === "hacker" && focusedIndex >= 0 && focusedIndex < count) {
    order.splice(focusedIndex, 1);
    order.push(focusedIndex);
  }
  return order;
}

/** True when rendered rectangles are too cramped for a reliable multi-pane view. */
export function shouldTabbyFallback(
  viewportWidth: number,
  rects: Rect[],
  count: number,
): boolean {
  if (viewportWidth < 720) return true;
  if (viewportWidth <= 1100) {
    if (count <= 1) return false;
    return rects.some((item) => item.w < 280 || item.h < 200);
  }
  return false;
}
