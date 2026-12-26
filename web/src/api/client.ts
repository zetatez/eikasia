import { EikasiaClient, EikasiaError } from "../../../clients/ts/src/index.ts";

/** Base URL of the daemon under the page that serves the SPA (reverse-proxy safe). */
export function baseUrl(): string {
  try {
    const url = new URL("./", document.baseURI).href.replace(/\/+$/, "");
    return url || ".";
  } catch {
    return ".";
  }
}

/**
 * Browser fetch wrapper: same-origin cookies always ride along, and every
 * mutation carries the CSRF header the daemon requires for cookie sessions.
 */
export function webFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD") {
    headers.set("X-Eikasia-Web", "1");
  }
  return fetch(input, {
    ...init,
    headers,
    credentials: "same-origin",
  });
}

let shared: EikasiaClient | null = null;

export function api(): EikasiaClient {
  if (!shared) {
    shared = new EikasiaClient({ baseUrl: baseUrl(), fetch: webFetch });
  }
  return shared;
}

export { EikasiaError };
export type { EikasiaClient };
