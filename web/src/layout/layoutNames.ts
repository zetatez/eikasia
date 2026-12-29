export const DEFAULT_LAYOUTS = [
  "stack-up",
  "fibonacci",
  "fibonacci-diagonal",
  "grid",
  "rows",
  "stack-down",
  "hacker",
  "tabby",
  "columns",
] as const;

export const LAYOUT_LABELS: Record<string, string> = {
  "stack-up": "Stack up",
  fibonacci: "Fibonacci",
  "fibonacci-diagonal": "Fibonacci diagonal",
  grid: "Grid",
  rows: "Rows",
  "stack-down": "Stack down",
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
  const list = enabled.length > 0 ? enabled : ["stack-up"];
  if (saved) {
    const match = list.find((item) => item === saved);
    if (match) return match;
  }
  return list.includes(fallback) ? fallback : list[0];
}
