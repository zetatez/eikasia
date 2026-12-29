import { afterEach, describe, expect, it, vi } from "vitest";
import { EikasiaError } from "../../../clients/ts/src/index.ts";
import { baseUrl, webFetch } from "../api/client";
import {
  WebLoginError,
  fetchWebConfig,
  login,
  probeSession,
  uploadImage,
} from "../api/web";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("relative base and credentialed fetch", () => {
  it("resolves the API base relative to document.baseURI", () => {
    expect(baseUrl()).toBe(new URL("./", document.baseURI).href.replace(/\/+$/, ""));
  });

  it("adds the CSRF header on mutations and always sends same-origin cookies", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await webFetch(`${baseUrl()}/rpc`, { method: "GET", headers: { accept: "application/json" } });
    const [, getInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(getInit.credentials).toBe("same-origin");
    expect(new Headers(getInit.headers).has("X-Eikasia-Web")).toBe(false);

    await webFetch(`${baseUrl()}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Eikasia-Web": "custom" },
      body: "{}",
    });
    const [, postInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(postInit.credentials).toBe("same-origin");
    expect(new Headers(postInit.headers).get("X-Eikasia-Web")).toBe("1");
  });
});

describe("web auth probes and errors", () => {
  it("probes the session without a CSRF header", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ web: true, authenticated: false, version: "0.9.0", csrf: "1" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(probeSession()).resolves.toMatchObject({ authenticated: false, version: "0.9.0" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/web\/session$/);
    expect(init.credentials).toBe("same-origin");
  });

  it("submits JSON credentials to /web/login", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, expires_at: 123 }, 200, { "set-cookie": "eikasia_web_session=abc" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(login("secret")).resolves.toEqual({ ok: true, expires_at: 123 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/web\/login$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ password: "secret" });
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init.headers).get("X-Eikasia-Web")).toBe("1");
  });

  it("turns a 429 into WebLoginError with Retry-After seconds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ error: "rate_limited", message: "Too many attempts" }, 429, { "retry-after": "37" }),
      ),
    );
    const error = await login("bad").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(WebLoginError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 37 });
  });

  it("keeps invalid credentials as an EikasiaError with the daemon code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "invalid_credentials", message: "wrong password" }, 401)),
    );
    const error = await login("bad").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(EikasiaError);
    expect(error).toMatchObject({ status: 401, code: "invalid_credentials", message: "wrong password" });
  });
});

describe("uploads and web config", () => {
  it("uploads images with their MIME type, filename header and CSRF header", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ blob: "b1", mime: "image/png", bytes: 4, name: "shot.png" }, 201),
    );
    vi.stubGlobal("fetch", fetchMock);
    const file = new File([new Uint8Array([1, 2, 3, 4])], "shot.png", { type: "image/png" });
    await expect(uploadImage(file)).resolves.toEqual({
      blob: "b1",
      mime: "image/png",
      bytes: 4,
      name: "shot.png",
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/web\/uploads$/);
    const headers = new Headers(init.headers);
    expect(headers.get("X-Eikasia-Web")).toBe("1");
    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("X-Eikasia-Filename")).toBe("shot.png");
    expect(init.body).toBe(file);
  });

  it("omits Content-Type when the browser has no MIME type so the daemon can sniff", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ blob: "b2", mime: "image/png", bytes: 4 }, 201),
    );
    vi.stubGlobal("fetch", fetchMock);
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    await expect(uploadImage(blob)).resolves.toMatchObject({ blob: "b2", mime: "image/png" });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.has("content-type")).toBe(false);
    expect(headers.get("X-Eikasia-Web")).toBe("1");
  });

  it("surfaces unauthorized upload errors so the UI can re-authenticate", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "unauthorized", message: "sign in" }, 401)));
    const error = await uploadImage(new Blob(["x"], { type: "image/png" })).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(EikasiaError);
    expect(error).toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("loads web feature config", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          version: "0.9",
          layouts: { enabled: ["stack-up", "grid"], default: "stack-up" },
          images: { max_prompt_images: 8, max_image_bytes: 1000 },
          features: { uploads: true },
        }),
      ),
    );
    await expect(fetchWebConfig()).resolves.toMatchObject({
      layouts: { default: "stack-up" },
      images: { max_prompt_images: 8 },
    });
  });
});
