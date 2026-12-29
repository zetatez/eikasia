export const DEFAULT_LAYOUTS = [
  "buttom",
  "fibonacci",
  "fibonacci-diagonal",
  "grid",
  "rows",
  "stack-vert",
  "hacker",
  "tabby",
  "columns",
] as const;

export const LAYOUT_LABELS: Record<string, string> = {
  buttom: "Buttom",
  fibonacci: "Fibonacci",
  "fibonacci-diagonal": "Fibonacci diagonal",
  grid: "Grid",
  rows: "Rows",
  "stack-vert": "Stack vertical",
  hacker: "Hacker",
  tabby: "Tabby",
  columns: "Columns",
};

export function layoutLabel(name: string): string {
  return LAYOUT_LABELS[name] ?? name;
}

export function resolveLayout(
  saved: string | null | undefined,
  enabled: string[],
  fallback: string,
): string {
  const list = enabled.length > 0 ? enabled : ["buttom"];
  if (saved) {
    const match = list.find((item) => item === saved);
    if (match) return match;
  }
  return list.includes(fallback) ? fallback : list[0];
}
