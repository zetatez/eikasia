import { blobUrl } from "../api/web";

export interface ImageAttachmentInfo {
  path?: string;
  mime?: string;
  data?: string;
  blob?: string | null;
  bytes?: number | null;
}

export function attachmentUrl(
  sessionId: string,
  image: ImageAttachmentInfo,
): string | null {
  if (image.blob) return blobUrl(sessionId, image.blob);
  if (image.data) {
    return `data:${image.mime || "image/png"};base64,${image.data}`;
  }
  if (typeof image.path === "string") {
    if (image.path.startsWith("data:") || image.path.startsWith("blob:http")) {
      return image.path;
    }
    if (/^https?:\/\//i.test(image.path)) return image.path;
  }
  return null;
}

export function compactJson(value: unknown, max = 240): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (!text) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function summarizeArguments(tool: string, args: unknown): string {
  if (!args || typeof args !== "object") return typeof args === "string" ? args : "";
  const record = args as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    return "";
  };
  if (tool === "exec_command" || tool === "shell" || tool === "bash") {
    return pick("command", "cmd", "script");
  }
  if (tool === "read_file" || tool === "write_file" || tool === "edit_file") {
    return pick("path", "file", "file_path", "target");
  }
  if (tool === "grep" || tool === "search") {
    const pattern = pick("pattern", "query", "regex");
    const path = pick("path", "glob");
    return path ? `${pattern} · ${path}` : pattern;
  }
  if (tool === "list_dir" || tool === "list_files") return pick("path", "dir");
  if (tool === "web_fetch" || tool === "fetch") return pick("url");
  if (tool === "web_search" || tool === "search_web") return pick("query", "q");
  if (tool.includes("spawn_agent") || tool.includes("agent")) {
    return pick("prompt", "task", "name", "message");
  }
  return pick("command", "path", "file", "query", "url", "pattern", "name", "prompt", "summary") || compactJson(args, 160);
}

export function prettyJson(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function shortPath(path: string, max = 42): string {
  if (path.length <= max) return path;
  const keep = Math.max(8, Math.floor((max - 1) / 2));
  return `${path.slice(0, keep)}…${path.slice(-keep)}`;
}
