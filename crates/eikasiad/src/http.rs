//! Minimal HTTP transport for the JSON-RPC daemon.
//!
//! The Unix socket remains the trusted default. This module adds an opt-in
//! HTTP surface for tools and SDKs:
//!
//! - `GET /health` (no auth) returns a small liveness document.
//! - `GET /openapi.json` (no auth) describes this surface as OpenAPI 3.1.
//! - `POST /pair` (no auth, but needs a one-time code) mints a client token.
//! - `GET /stats` returns the daemon's `stats` RPC result.
//! - `POST /rpc` takes one JSON-RPC request, or an array of them, and returns
//!   one response (or one per request, in order).
//! - `GET /events` streams daemon notifications as Server-Sent Events.
//!   `?session_id=<id>` (repeatable or comma-separated) filters session
//!   notifications; global notifications are always delivered.
//!
//! Authentication is a bearer token (`Authorization: Bearer ...` or
//! `X-Eikasia-Token`): either the configured `server.token` or a token minted by
//! pairing. Every route except `/health`, `/openapi.json`, `/pair` and CORS
//! preflight requires it. Responses carry permissive CORS headers so browser
//! tools can use the API.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(unix)]
use std::task::{Context as TaskContext, Poll};
use std::time::Duration;

use anyhow::{Context, Result};
use brotli::enc::backward_references::BrotliEncoderParams;
use brotli::enc::writer::CompressorWriter;
use eikasia_core::{Notification, Request};
use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::time::timeout;

use crate::server::{Daemon, Origin, WEB_SESSION_COOKIE};
use crate::store::TokenScope;

const MAX_HEAD: usize = 64 * 1024;
const MAX_BODY: usize = 8 * 1024 * 1024;
/// Calls accepted in one `/rpc` batch. An orchestrating client creates a
/// handful of sessions and hands each one work, so a hundred is generous.
const MAX_BATCH: usize = 128;
const MAX_CONNECTIONS: usize = 128;
const READ_TIMEOUT: Duration = Duration::from_secs(15);
/// How long an idle connection may sit between requests before the
/// daemon closes it. Long enough for a phone polling every few
/// seconds, short enough to reclaim a permit from a dead peer.
const IDLE_TIMEOUT: Duration = Duration::from_secs(45);
/// How long a freshly accepted connection has to send its first request byte.
///
/// A permit is held for the life of a connection, and there are only
/// [`MAX_CONNECTIONS`] of them. `IDLE_TIMEOUT` is tuned for a phone that polls
/// every few seconds, which is far too generous for a peer that has not spoken
/// at all: 128 silent sockets refreshed three times a second would starve every
/// real client without presenting a token. Five seconds is longer than any
/// healthy handshake needs and short enough that a refresh loop cannot hold the
/// table.
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(5);
/// Requests one connection may serve. Bounds the permit a single
/// keep-alive client can hold.
const MAX_REQUESTS_PER_CONN: usize = 1000;
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const CORS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: authorization, content-type, x-eikasia-token\r\nAccess-Control-Max-Age: 86400\r\n";
const NO_STORE: &str = "Cache-Control: no-store\r\n";
const WEB_CSP: &str = "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'\r\n";
const MAX_UPLOAD_BODY: usize = 64 * 1024 * 1024;

/// Request headers the web client relies on. Parsed once before routing so the
/// cookie session, CSRF check and reverse-proxy Origin check see the same view.
#[derive(Debug, Default)]
struct RequestHeaders {
    host: Option<String>,
    origin: Option<String>,
    fetch_site: Option<String>,
    csrf: bool,
    content_type: Option<String>,
    filename: Option<String>,
    accept: Option<String>,
    accept_encoding: Option<String>,
    if_none_match: Option<String>,
    #[cfg(unix)]
    upgrade: Option<String>,
    #[cfg(unix)]
    connection_upgrade: bool,
    #[cfg(unix)]
    websocket_key: Option<String>,
    #[cfg(unix)]
    websocket_version: Option<String>,
}

/// Which credential authorized this request. A valid web cookie is an owner
/// `Origin::Web`; a bearer token keeps the existing remote scope/origin.
#[derive(Debug, Clone)]
struct AuthContext {
    scope: TokenScope,
    origin: Origin,
    cookie_token: Option<String>,
}

impl AuthContext {
    fn from_cookie(token: String) -> Self {
        Self {
            scope: TokenScope::Full,
            origin: Origin::Web,
            cookie_token: Some(token),
        }
    }

    fn is_cookie(&self) -> bool {
        self.cookie_token.is_some()
    }
}

pub(crate) async fn serve(daemon: Arc<Daemon>, listener: TcpListener, token: String) {
    let connections = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let Ok(permit) = Arc::clone(&connections).acquire_owned().await else {
            break;
        };
        let Ok((stream, _)) = listener.accept().await else {
            break;
        };
        let daemon = Arc::clone(&daemon);
        let token = token.clone();
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(err) = handle(daemon, stream, &token).await {
                crate::log_info!("http: {err:#}");
            }
        });
    }
}

async fn handle(daemon: Arc<Daemon>, stream: TcpStream, token: &str) -> Result<()> {
    handle_with(daemon, stream, token, IDLE_TIMEOUT).await
}

/// Which deadline applies to the next request head on this connection.
///
/// `served` counts the requests this connection has already answered: a silent
/// newborn gets the short first-byte window, a proven peer gets the long idle
/// one. Keeping this a function lets a test assert the mapping without waiting
/// five real seconds.
fn first_request_wait(served: usize, first: Duration, idle: Duration) -> Duration {
    if served == 0 {
        first
    } else {
        idle
    }
}

/// The framing refusal this request needs, if any.
///
/// RFC 9112 §6.3: `Content-Length` plus `Transfer-Encoding` is a request
/// smuggling vector, so the message is refused rather than interpreted. A
/// chunked body is only understood by the PCM upload, whose reader streams it;
/// every other route would treat the request as bodyless and lose the payload
/// already.
fn framing_violation(
    has_content_length: bool,
    chunked: bool,
    pcm_upload: bool,
) -> Option<&'static str> {
    if has_content_length && chunked {
        return Some("both Content-Length and Transfer-Encoding were sent");
    }
    if chunked && !pcm_upload {
        return Some("a chunked body is only accepted on /asr/<id>/pcm");
    }
    None
}

/// [`handle`] with the keep-alive idle window injected.
///
/// Production always passes [`IDLE_TIMEOUT`]; a test passes a short window so
/// it can prove the close without waiting the real interval.
async fn handle_with(
    daemon: Arc<Daemon>,
    stream: TcpStream,
    token: &str,
    idle: Duration,
) -> Result<()> {
    handle_with_timeouts(daemon, stream, token, idle, FIRST_BYTE_TIMEOUT).await
}

/// [`handle_with`] with both keep-alive windows injected.
///
/// `first` bounds a connection that has not sent a byte yet; `idle` bounds the
/// gap between two requests on a connection that has already served one. They
/// are separate so the first can be short without cutting a polling client's
/// idle window.
async fn handle_with_timeouts(
    daemon: Arc<Daemon>,
    stream: TcpStream,
    token: &str,
    idle: Duration,
    first: Duration,
) -> Result<()> {
    let (mut reader, mut writer) = stream.into_split();
    // One connection may carry several requests. The idle wait also bounds a
    // slow sender, and the cap keeps one client from holding a permit forever.
    let mut served = 0usize;
    // Bytes a client sent after one request's body, which belong to the next
    // request. A keep-alive client may pipeline them into the same segment.
    let mut carry = Vec::new();
    loop {
        if served >= MAX_REQUESTS_PER_CONN {
            return Ok(());
        }
        // Only the very first request pays the first-byte deadline: once a
        // client has proven it speaks, the longer idle window applies.
        let wait = first_request_wait(served, first, idle);
        served += 1;
        // No timeout wraps the whole request: an SSE stream lives for hours.
        // The idle wait belongs to reading the next header, inside `handle_one`.
        let mut keep_alive = false;
        handle_one(
            &daemon,
            &mut reader,
            &mut writer,
            token,
            &mut keep_alive,
            &mut carry,
            wait,
        )
        .await?;
        if !keep_alive {
            return Ok(());
        }
    }
}

/// Read one request head, leaving the bytes that follow it for the body.
///
/// `carry` holds bytes a previous request left behind; a client may pipeline
/// the next request into the same segment, and those bytes must not be lost.
/// Returns `None` when the peer closed or `idle` elapsed with no new request.
async fn read_head(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    carry: &mut Vec<u8>,
    idle: Duration,
) -> Result<Option<(String, Vec<u8>)>> {
    let mut raw = std::mem::take(carry);
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(end) = header_end(&raw) {
            if end > MAX_HEAD {
                write_status(writer, 431, "request headers too large").await?;
                return Ok(None);
            }
            let body = raw.split_off(end);
            return Ok(Some((String::from_utf8_lossy(&raw).into_owned(), body)));
        }
        if raw.len() > MAX_HEAD {
            write_status(writer, 431, "request headers too large").await?;
            return Ok(None);
        }
        let read = timeout(idle, reader.read(&mut chunk)).await;
        let n = match read {
            Ok(Ok(n)) => n,
            Ok(Err(_)) | Err(_) => return Ok(None),
        };
        if n == 0 {
            return Ok(None);
        }
        raw.extend_from_slice(&chunk[..n]);
    }
}

/// Serve one request on an established connection.
///
/// Sets `keep_alive` only for a response written with the keep-alive header; a
/// streamed body (SSE, PCM upload) owns the socket and ends the connection.
async fn handle_one(
    daemon: &Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    token: &str,
    keep_alive: &mut bool,
    carry: &mut Vec<u8>,
    idle: Duration,
) -> Result<()> {
    let Some((head, body_prefix)) = read_head(reader, writer, carry, idle).await? else {
        return Ok(());
    };
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let target = parts.next().unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let path = path.to_string();
    let query = parse_query(query);
    let mut content_length = 0usize;
    let mut has_content_length = false;
    let mut expect_continue = false;
    let mut chunked = false;
    // A client may ask for a single request on this connection even when the
    // route could keep it alive.
    let mut connection_close = false;
    let mut auth: Option<String> = None;
    let mut cookie: Option<String> = None;
    let mut idempotency_key: Option<String> = None;
    let mut headers = RequestHeaders::default();
    for line in lines {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        match key.as_str() {
            "host" => headers.host = Some(value.to_string()),
            "origin" => headers.origin = Some(value.to_string()),
            "sec-fetch-site" => headers.fetch_site = Some(value.to_ascii_lowercase()),
            "x-eikasia-web" => headers.csrf = value.trim() == "1",
            "content-type" => headers.content_type = Some(value.to_ascii_lowercase()),
            "x-eikasia-filename" => headers.filename = Some(value.to_string()),
            "accept" => headers.accept = Some(value.to_ascii_lowercase()),
            "accept-encoding" => {
                headers.accept_encoding = Some(value.to_ascii_lowercase());
            }
            "if-none-match" => headers.if_none_match = Some(value.to_string()),
            "content-length" => {
                has_content_length = true;
                content_length = value.parse().unwrap_or(0);
            }
            "transfer-encoding" => chunked = value.eq_ignore_ascii_case("chunked"),
            "connection" => {
                connection_close = value
                    .split(',')
                    .any(|token| token.trim().eq_ignore_ascii_case("close"));
                #[cfg(unix)]
                {
                    headers.connection_upgrade = value
                        .split(',')
                        .any(|token| token.trim().eq_ignore_ascii_case("upgrade"));
                }
            }
            #[cfg(unix)]
            "upgrade" => headers.upgrade = Some(value.to_ascii_lowercase()),
            #[cfg(unix)]
            "sec-websocket-key" => headers.websocket_key = Some(value.to_string()),
            #[cfg(unix)]
            "sec-websocket-version" => headers.websocket_version = Some(value.to_string()),
            "expect" if value.eq_ignore_ascii_case("100-continue") => expect_continue = true,
            "authorization" => {
                auth = Some(
                    value
                        .split_once(' ')
                        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
                        .map(|(_, token)| token.trim())
                        .unwrap_or(value)
                        .to_string(),
                );
            }
            "x-eikasia-token" => auth = Some(value.to_string()),
            "cookie" => cookie = Some(value.to_string()),
            "idempotency-key" => {
                let key = value.trim();
                if !key.is_empty() && key.len() <= 128 {
                    idempotency_key = Some(key.to_string());
                }
            }
            _ => {}
        }
    }

    // Only `/asr/<id>/pcm` reads a chunked body; every other route would
    // ignore the transfer coding and treat the request as bodyless, which is
    // how a body silently went missing. Answer explicitly instead.
    let pcm_upload = method == "POST"
        && path
            .strip_prefix("/asr/")
            .and_then(|rest| rest.strip_suffix("/pcm"))
            .is_some_and(|id| !id.is_empty() && !id.contains('/'));

    // `Connection: close` comes with `write_json`, so the connection cannot be
    // reused after a framing refusal.
    if let Some(reason) = framing_violation(has_content_length, chunked, pcm_upload) {
        *keep_alive = false;
        return write_json(writer, 400, &serde_json::json!({ "error": reason })).await;
    }

    if method == "OPTIONS" {
        return write_empty(writer, 204).await;
    }

    // Share links authenticate with their own cookie, not the daemon token, so
    // they are routed before the bearer check below.
    if let Some(route) = path.strip_prefix("/share/") {
        return share_route(
            Arc::clone(daemon),
            reader,
            writer,
            &body_prefix,
            content_length,
            expect_continue,
            &method,
            route,
            &query,
            cookie.as_deref(),
        )
        .await;
    }
    if path == "/share" {
        return write_status(writer, 404, "not found").await;
    }

    if path == "/health" && method == "GET" {
        return write_json(
            writer,
            200,
            &serde_json::json!({
                "ok": true,
                "version": env!("CARGO_PKG_VERSION"),
            }),
        )
        .await;
    }

    if path == "/openapi.json" && method == "GET" {
        // Deliberately not reusable: this route is unauthenticated, so keeping
        // the socket open would let a client with no token park a permit for
        // `IDLE_TIMEOUT` — the exposure the first-byte window exists to close.
        return write_json(writer, 200, &openapi_document()).await;
    }

    // Pairing is deliberately unauthenticated: the one-time code *is* the
    // credential. Read the body before any auth check so a client never has to
    // send its token here.
    if path == "/pair" && method == "POST" {
        let Some(body) = read_body(
            reader,
            writer,
            &body_prefix,
            content_length,
            expect_continue,
        )
        .await?
        else {
            return Ok(());
        };
        let params: Value = match serde_json::from_slice(&body) {
            Ok(params) => params,
            Err(err) => {
                return write_json(
                    writer,
                    400,
                    &serde_json::json!({ "error": format!("invalid JSON body: {err}") }),
                )
                .await
            }
        };
        let scope = params
            .get("scope")
            .and_then(Value::as_str)
            .map(|value| {
                TokenScope::parse(value)
                    .ok_or_else(|| "scope must be one of read, submit, approve, full".to_string())
            })
            .transpose();
        let scope = match scope {
            Ok(scope) => scope,
            Err(message) => {
                return write_json(writer, 400, &json!({ "error": message })).await;
            }
        };
        let code = params
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let name = params
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        return match daemon.pair_client(code, name, scope) {
            Ok((paired, client)) => {
                write_json(
                    writer,
                    200,
                    &serde_json::json!({ "token": paired, "client": client }),
                )
                .await
            }
            Err(err) => {
                let (status, code) = pair_error(&err);
                crate::log_error!("http: pair rejected: {err:#}");
                write_json_with_headers(
                    writer,
                    status,
                    &serde_json::json!({ "error": code, "message": format!("{err:#}") }),
                    if status == 429 {
                        "Retry-After: 60\r\n"
                    } else {
                        ""
                    },
                )
                .await
            }
        };
    }

    // Browser login plumbing and the static app shell run before the bearer
    // gate: the login page needs them, and the HTML itself carries no data.
    if path == "/web/session" && method == "GET" {
        let authenticated = cookie_value(cookie.as_deref(), WEB_SESSION_COOKIE)
            .filter(|value| !value.is_empty())
            .is_some_and(|value| daemon.web_authorize(&value));
        return write_json_with_headers(
            writer,
            200,
            &json!({
                "web": true,
                "authenticated": authenticated,
                "version": env!("CARGO_PKG_VERSION"),
                "csrf": "x-eikasia-web",
            }),
            NO_STORE,
        )
        .await;
    }

    if path == "/web/login" && method == "POST" {
        return web_login_route(
            Arc::clone(daemon),
            reader,
            writer,
            &body_prefix,
            content_length,
            expect_continue,
            &headers,
        )
        .await;
    }

    if matches!(method.as_str(), "GET" | "HEAD") && is_static_candidate(&path) {
        let dir = daemon.web_dir_path();
        return serve_static(writer, &method, &path, dir.as_deref(), &headers).await;
    }

    let cookie_token =
        cookie_value(cookie.as_deref(), WEB_SESSION_COOKIE).filter(|token| !token.is_empty());
    let cookie_ok = cookie_token
        .as_deref()
        .is_some_and(|token| daemon.web_authorize(token));
    let bearer_scope = auth
        .as_deref()
        .and_then(|given| daemon.token_scope(given, Some(token)));
    let auth_ctx = if cookie_ok {
        Some(AuthContext::from_cookie(cookie_token.unwrap_or_default()))
    } else {
        bearer_scope.map(|scope| AuthContext {
            scope,
            origin: Origin::Remote,
            cookie_token: None,
        })
    };
    let Some(auth_ctx) = auth_ctx else {
        return write_json(writer, 401, &serde_json::json!({ "error": "unauthorized" })).await;
    };

    // Cookie credentials ride along on any same-site fetch, so every mutation
    // needs the custom header (which cross-origin JS cannot add without a
    // preflight this server does not allow) plus a same-origin Origin.
    if auth_ctx.is_cookie() && method != "GET" && method != "HEAD" {
        if !headers.csrf {
            return write_json(writer, 403, &json!({ "error": "csrf_required" })).await;
        }
        if !web_origin_allowed(&headers, daemon.web_public_url().as_deref()) {
            return write_json(writer, 403, &json!({ "error": "bad_origin" })).await;
        }
    }

    if path == "/web/terminal" && method == "GET" {
        if !auth_ctx.is_cookie() {
            return write_json(writer, 403, &json!({ "error": "forbidden" })).await;
        }
        #[cfg(unix)]
        {
            return terminal_route(
                Arc::clone(daemon),
                reader,
                writer,
                body_prefix,
                &headers,
                &query,
            )
            .await;
        }
        #[cfg(not(unix))]
        {
            return write_json(writer, 501, &json!({ "error": "unsupported" })).await;
        }
    }

    if path == "/web/logout" && method == "POST" {
        let Some(cookie_token) = auth_ctx.cookie_token.as_deref() else {
            return write_json(writer, 401, &json!({ "error": "unauthorized" })).await;
        };
        daemon.web_logout(cookie_token);
        let cookie_header = clear_web_cookie_header(daemon.web_cookie_secure());
        return write_json_with_headers(
            writer,
            200,
            &json!({ "ok": true }),
            &format!("{NO_STORE}{cookie_header}"),
        )
        .await;
    }

    if path == "/web/config" && method == "GET" {
        if !auth_ctx.is_cookie() && auth_ctx.scope != TokenScope::Full {
            return write_json(writer, 403, &json!({ "error": "forbidden" })).await;
        }
        return write_json_with_headers(writer, 200, &daemon.web_config(), NO_STORE).await;
    }

    if path == "/web/uploads" && method == "POST" {
        if !auth_ctx.is_cookie() {
            return write_json(writer, 401, &json!({ "error": "unauthorized" })).await;
        }
        return web_upload_route(
            Arc::clone(daemon),
            reader,
            writer,
            &body_prefix,
            content_length,
            expect_continue,
            &headers,
        )
        .await;
    }

    if path == "/web" || path.starts_with("/web/") {
        return write_json(writer, 404, &json!({ "error": "not_found" })).await;
    }

    let scope = auth_ctx.scope;

    if path == "/stats" && method == "GET" {
        return match daemon.stats().await {
            Ok(stats) => {
                *keep_alive = !connection_close;
                write_json_keep_alive(writer, 200, &stats).await
            }
            Err(err) => {
                crate::log_info!("http: stats: {err:#}");
                write_json(
                    writer,
                    500,
                    &serde_json::json!({ "error": "cannot collect stats" }),
                )
                .await
            }
        };
    }

    if path == "/events" && method == "GET" {
        let filter = session_filter(&query);
        if !events_filter_allowed(auth_ctx.scope, filter.as_ref()) {
            return write_json(writer, 403, &json!({ "error": "forbidden" })).await;
        }
        return events(Arc::clone(daemon), writer, filter).await;
    }

    // One POST per audio chunk. Streaming the body lets a capture loop send
    // 100 ms as soon as it has them instead of buffering the utterance.
    if method == "POST" {
        if let Some(utterance_id) = path
            .strip_prefix("/asr/")
            .and_then(|rest| rest.strip_suffix("/pcm"))
            .filter(|id| !id.is_empty() && !id.contains('/'))
        {
            return upload_pcm(
                Arc::clone(daemon),
                reader,
                writer,
                body_prefix,
                content_length,
                chunked,
                utterance_id,
            )
            .await;
        }
    }

    // Owner-scoped image bytes, beside the guest `/share/.../api/image` route.
    // It uses the same bearer check the caller already passed above, and the
    // session scope is what keeps one session's blobs out of another's reach.
    // Routed before `/api/` so the REST facade does not swallow it.
    if method == "GET" {
        if let Some(rest) = path.strip_prefix("/api/v1/blob/") {
            return blob_route(Arc::clone(daemon), writer, rest, &query).await;
        }
    }

    if path == "/api" || path.starts_with("/api/") {
        // The REST facade reuses the connection like `/rpc` does: every JSON
        // answer carries an exact `Content-Length`, so a client can frame its
        // next request without waiting for a close. A client that asked for
        // `Connection: close` still gets one request and a closed socket.
        //
        // A bodyless request can still arrive with the next request pipelined
        // into the same segment; those bytes are after the (empty) body, so
        // they belong to the next request and must not be dropped here.
        if content_length == 0 && !body_prefix.is_empty() {
            carry.extend_from_slice(&body_prefix);
        }
        let mut reusable = false;
        let outcome = rest_route(
            Arc::clone(daemon),
            reader,
            writer,
            &body_prefix,
            content_length,
            expect_continue,
            &method,
            &path,
            &query,
            scope,
            auth_ctx.origin,
            idempotency_key.as_deref(),
            carry,
            connection_close,
            &mut reusable,
        )
        .await;
        if outcome.is_ok() && reusable && !connection_close {
            *keep_alive = true;
        }
        return outcome;
    }

    if path != "/rpc" || method != "POST" {
        return write_status(writer, 404, "not found").await;
    }
    let Some((body, leftover)) = read_body_leaving(
        reader,
        writer,
        &body_prefix,
        content_length,
        expect_continue,
    )
    .await?
    else {
        return Ok(());
    };
    // A pipelined client may have sent its next request in the same segment;
    // hold those bytes for the loop instead of dropping them with the body.
    if !leftover.is_empty() {
        carry.extend_from_slice(&leftover);
    }
    let value: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(err) => {
            return write_json(
                writer,
                400,
                &serde_json::json!({ "error": format!("invalid JSON request: {err}") }),
            )
            .await
        }
    };
    match parse_payload(value) {
        Err(message) => write_json(writer, 400, &json!({ "error": message })).await,
        Ok(Payload::Single(request)) => {
            let response = daemon
                .handle_remote_scoped(&request, scope, auth_ctx.origin)
                .await;
            *keep_alive = !connection_close;
            write_json_keep_alive(writer, 200, &response).await
        }
        Ok(Payload::Batch(requests)) => {
            // Calls run in order, so `session.create` followed by
            // `prompt.submit` for the new id behaves like two round trips.
            let mut responses = Vec::with_capacity(requests.len());
            for request in requests {
                responses.push(
                    daemon
                        .handle_remote_scoped(&request, scope, auth_ctx.origin)
                        .await,
                );
            }
            *keep_alive = !connection_close;
            write_json_keep_alive(writer, 200, &responses).await
        }
    }
}

/// One `POST /rpc` body: a single call or a JSON-RPC batch.
enum Payload {
    Single(Request),
    Batch(Vec<Request>),
}

/// A malformed entry rejects the whole batch instead of answering with a mix
/// of results and errors, because a caller that is handed three responses for
/// four calls cannot tell which one failed.
fn parse_payload(value: Value) -> std::result::Result<Payload, String> {
    let Value::Array(entries) = value else {
        return serde_json::from_value(value)
            .map(Payload::Single)
            .map_err(|err| format!("invalid JSON request: {err}"));
    };
    if entries.is_empty() {
        return Err("invalid JSON request: empty batch".to_string());
    }
    if entries.len() > MAX_BATCH {
        return Err(format!(
            "batch of {} requests exceeds the limit of {MAX_BATCH}",
            entries.len()
        ));
    }
    let mut requests = Vec::with_capacity(entries.len());
    for (index, entry) in entries.into_iter().enumerate() {
        let request = serde_json::from_value(entry)
            .map_err(|err| format!("invalid JSON request[{index}]: {err}"))?;
        requests.push(request);
    }
    Ok(Payload::Batch(requests))
}

/// One `/api/v1` failure, already mapped to an HTTP status. The body follows
/// RFC 9457 (`application/problem+json`) so generic HTTP clients can read it
/// without a schema; `code` keeps the stable RPC error code.
struct RestError {
    status: u16,
    code: String,
    message: String,
    /// Value for `Allow` when a path exists but not for this method.
    allow: Option<String>,
}

impl RestError {
    fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.to_string(),
            message: message.into(),
            allow: None,
        }
    }

    fn problem(&self) -> Value {
        json!({
            "type": "about:blank",
            "title": status_reason(self.status),
            "status": self.status,
            "detail": self.message,
            "code": self.code,
        })
    }

    fn headers(&self) -> String {
        let mut headers = String::new();
        if let Some(allow) = &self.allow {
            headers.push_str(&format!("Allow: {allow}\r\n"));
        }
        // The only rate limiter in the daemon is the pairing window, which
        // resets a minute later.
        if self.status == 429 {
            headers.push_str("Retry-After: 60\r\n");
        }
        headers
    }
}

/// RPC error codes carry a stable meaning; translate them to status codes so
/// REST clients can branch on the status instead of parsing strings.
fn rest_status(code: &str) -> u16 {
    match code {
        "unauthorized" => 401,
        "forbidden" => 403,
        "not_found" => 404,
        "method_not_found" => 405,
        "busy" => 409,
        "rate_limited" => 429,
        "invalid_params" | "invalid_export" | "bad_request" => 400,
        _ => 500,
    }
}

/// [`rest_fail`] on a connection that may be reused.
///
/// The problem document carries an exact length, so a client can frame its next
/// request without a close.
async fn rest_fail_framed(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    err: RestError,
    keep: bool,
    reusable: &mut bool,
) -> Result<()> {
    if !keep {
        return rest_fail(writer, err).await;
    }
    *reusable = true;
    write_json_mime_keep_alive(
        writer,
        err.status,
        &err.problem(),
        "application/problem+json",
        &err.headers(),
    )
    .await
}

async fn rest_fail(writer: &mut tokio::net::tcp::OwnedWriteHalf, err: RestError) -> Result<()> {
    write_json_mime(
        writer,
        err.status,
        &err.problem(),
        "application/problem+json",
        &err.headers(),
    )
    .await
}

/// Forward one REST call to the daemon's RPC dispatch. Both surfaces share the
/// same implementation, so they cannot drift apart.
async fn rest_call(
    daemon: &Arc<Daemon>,
    method: &str,
    params: Value,
    scope: TokenScope,
    origin: Origin,
) -> std::result::Result<Value, RestError> {
    let mut response = daemon
        .handle_remote_scoped(&Request::new(0, method, params), scope, origin)
        .await;
    if let Some(error) = response.error.take() {
        return Err(RestError::new(
            rest_status(&error.code),
            &error.code,
            error.message,
        ));
    }
    Ok(response.into_result())
}

/// Owner-scoped image bytes: `GET /api/v1/blob/<session_id>/<blob>`.
///
/// The caller has already presented the daemon bearer token — this route sits
/// behind the same auth gate as `/rpc`. The scope check is the session: a blob
/// must be referenced by an event of `<session_id>` itself, so one session
/// cannot read another's images. A malformed id, an unknown session, a foreign
/// blob and an unreferenced blob all answer the same 404, because telling them
/// apart would let a caller probe what exists elsewhere on the machine.
async fn blob_route(
    daemon: Arc<Daemon>,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    rest: &str,
    _query: &BTreeMap<String, Vec<String>>,
) -> Result<()> {
    let Some((session_id, blob)) = rest.split_once('/') else {
        return write_json(writer, 404, &serde_json::json!({ "error": "not_found" })).await;
    };
    let session_id = percent_decode(session_id);
    let blob = percent_decode(blob);
    // Checked before any path is built: `../x`, a separator, whitespace and an
    // overlong string are refused without touching the filesystem.
    if !crate::blob::is_valid_id(&blob) {
        return write_json(
            writer,
            400,
            &serde_json::json!({ "error": "invalid_params", "message": "invalid blob id" }),
        )
        .await;
    }
    let Some((mime, bytes)) = daemon.owner_blob(&session_id, &blob).await else {
        return write_json(writer, 404, &serde_json::json!({ "error": "not_found" })).await;
    };
    // The MIME recorded with the attachment, not one guessed from the request.
    write_image(writer, &mime, &bytes).await
}

/// Body for `POST`/`PATCH`. An absent body is `null`, which every handler
/// treats as "only the path and query decide".
async fn rest_body(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
    carry: &mut Vec<u8>,
) -> Result<Option<Value>> {
    if content_length == 0 {
        return Ok(Some(Value::Null));
    }
    let Some((body, leftover)) =
        read_body_leaving(reader, writer, body_prefix, content_length, expect_continue).await?
    else {
        return Ok(None);
    };
    // Bytes after this body belong to the next pipelined request; keep them for
    // the connection loop instead of dropping them with the body.
    if !leftover.is_empty() {
        carry.extend_from_slice(&leftover);
    }
    match serde_json::from_slice::<Value>(&body) {
        Ok(value) => Ok(Some(value)),
        Err(err) => {
            let failure = RestError::new(400, "invalid_json", format!("invalid JSON body: {err}"));
            Ok(rest_fail(writer, failure)
                .await
                .map(|_| None)
                .ok()
                .flatten())
        }
    }
}

fn body_str<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

/// `/api/v1`: REST view of the same methods `/rpc` exposes.
///
/// Collection endpoints return a JSON array, single resources an object, and
/// failures `{"error":{"code","message"}}` with the matching status code.
#[allow(clippy::too_many_arguments)]
async fn rest_route(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
    method: &str,
    path: &str,
    query: &BTreeMap<String, Vec<String>>,
    scope: TokenScope,
    origin: Origin,
    idempotency_key: Option<&str>,
    carry: &mut Vec<u8>,
    connection_close: bool,
    reusable: &mut bool,
) -> Result<()> {
    // A client that asked for `Connection: close` gets one request and a
    // closed socket; everyone else may frame the next request immediately.
    let keep = !connection_close;
    let rest = path
        .strip_prefix("/api/v1")
        .or_else(|| path.strip_prefix("/api"))
        .unwrap_or(path);
    let segments: Vec<String> = rest
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(percent_decode)
        .collect();
    let route: Vec<&str> = segments.iter().map(String::as_str).collect();
    let number = |key: &str| {
        query
            .get(key)
            .and_then(|values| values.first())
            .and_then(|value| value.parse::<u64>().ok())
    };
    let call = |method: &'static str, params: Value| {
        let daemon = Arc::clone(&daemon);
        async move { rest_call(&daemon, method, params, scope, origin).await }
    };
    // Replaying a mutation after a timeout must not run it twice. Only
    // non-GET calls are cached, and only when the caller supplied a key.
    if let Some(key) = idempotency_key.filter(|_| method != "GET") {
        let cache_key = format!("{key}\u{0}{method}\u{0}{path}");
        if let Some((status, replay)) = daemon.idempotent_replay(&cache_key) {
            // Consume the retried body before answering; closing a socket with
            // unread bytes can reset the connection and lose the response. The
            // leftover belongs to the next pipelined request.
            let body = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await;
            if body.as_ref().is_err() || body.as_ref().is_ok_and(Option::is_none) {
                // The body reader already answered (413/400) and closed; do not
                // append a second replay response on the same socket.
                return body.map(|_| ());
            }
            let extra = "Idempotent-Replayed: true\r\n";
            if keep {
                *reusable = true;
                return write_json_with_headers_keep_alive(writer, status, &replay, extra).await;
            }
            return write_json_with_headers(writer, status, &replay, extra).await;
        }
    }
    let outcome = match (method, route.as_slice()) {
        ("GET", ["health"]) => Ok((
            200,
            json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }),
            String::new(),
        )),
        // Discovery: what can I call, and how. Kept inside the REST facade so a
        // client needs no out-of-band documentation to start.
        ("GET", ["methods"]) => {
            let prefix = query
                .get("prefix")
                .and_then(|values| values.first())
                .map(String::as_str);
            Ok((200, crate::api_catalog::list(prefix), String::new()))
        }
        ("GET", ["methods", name]) => match crate::api_catalog::detail(name) {
            Some(detail) => Ok((200, detail, String::new())),
            None => Err(RestError::new(
                404,
                "not_found",
                format!("unknown method {name:?}"),
            )),
        },
        ("GET", ["stats"]) => call("stats", json!({}))
            .await
            .map(|value| (200, value, String::new())),
        ("GET", ["models"]) => call("model.list", json!({}))
            .await
            .map(|value| (200, value, String::new())),
        ("GET", ["sessions"]) => {
            let include_archived = query
                .get("include_archived")
                .and_then(|values| values.first())
                .is_some_and(|value| value == "1" || value == "true");
            // A bare array with no bound turns into thousands of rows on a
            // long-lived daemon, so pages are capped and the cursor is the
            // offset of the next page.
            let limit = number("limit").unwrap_or(50).clamp(1, 200) as usize;
            let offset = number("cursor").or_else(|| number("offset")).unwrap_or(0) as usize;
            call(
                "session.list",
                json!({ "include_archived": include_archived }),
            )
            .await
            .map(|value| {
                let mut sessions = value.get("sessions").cloned().unwrap_or(json!([]));
                if let Some(list) = sessions.as_array_mut() {
                    list.retain(|session| {
                        session.get("archived").and_then(Value::as_bool) != Some(true)
                            || include_archived
                    });
                }
                let total = sessions.as_array().map(Vec::len).unwrap_or(0);
                let items: Vec<Value> = sessions
                    .as_array_mut()
                    .map(|list| list.drain(..).skip(offset).take(limit).collect())
                    .unwrap_or_default();
                let next = offset + items.len();
                let next_cursor = (next < total).then(|| next.to_string());
                (
                    200,
                    json!({ "items": items, "next_cursor": next_cursor }),
                    String::new(),
                )
            })
        }
        ("POST", ["sessions"]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            let params = if body.is_null() { json!({}) } else { body };
            call("session.create", params).await.map(|value| {
                let id = value
                    .pointer("/session/id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let session = value.get("session").cloned().unwrap_or(Value::Null);
                (201, session, format!("Location: /api/v1/sessions/{id}\r\n"))
            })
        }
        ("GET", ["sessions", id]) => {
            call("session.get", json!({ "session_id": id }))
                .await
                .map(|value| {
                    (
                        200,
                        value.get("session").cloned().unwrap_or(value),
                        String::new(),
                    )
                })
        }
        ("PATCH", ["sessions", id]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            if let Some(name) = body_str(&body, "name") {
                call("session.rename", json!({ "session_id": id, "name": name })).await
            } else if let Some(mode) = body_str(&body, "mode") {
                call("session.mode", json!({ "session_id": id, "mode": mode })).await
            } else if let Some(policy) = body_str(&body, "interrupt") {
                call(
                    "session.interrupt",
                    json!({ "session_id": id, "policy": policy }),
                )
                .await
            } else {
                Err(RestError::new(
                    400,
                    "invalid_params",
                    "provide `name`, `mode`, `ask` or `interrupt`",
                ))
            }
            .map(|value| {
                (
                    200,
                    value.get("session").cloned().unwrap_or(value),
                    String::new(),
                )
            })
        }
        ("DELETE", ["sessions", id]) => call("session.delete", json!({ "session_id": id }))
            .await
            .map(|_| (204, Value::Null, String::new())),
        ("GET", ["sessions", id, "events"]) => {
            let mut params = json!({ "session_id": id });
            if let Some(value) = number("after_seq") {
                params["after_seq"] = json!(value);
            }
            if let Some(value) = number("before_seq") {
                params["before_seq"] = json!(value);
            }
            if let Some(value) = number("limit") {
                params["limit"] = json!(value);
            }
            call("session.events", params)
                .await
                .map(|value| (200, value, String::new()))
        }
        ("POST", ["sessions", id, "prompts"]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            let text = body_str(&body, "text").unwrap_or_default();
            let images = body.get("images").cloned().unwrap_or(json!([]));
            call(
                "prompt.submit",
                json!({ "session_id": id, "text": text, "images": images }),
            )
            .await
            .map(|value| (202, value, String::new()))
        }
        ("DELETE", ["sessions", id, "prompts"]) => {
            call("prompt.cancel", json!({ "session_id": id }))
                .await
                .map(|value| (200, value, String::new()))
        }
        ("POST", ["sessions", id, "wait"]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            let mut params = json!({ "session_id": id });
            for key in ["turn_id", "timeout_secs", "stop_on_attention"] {
                if let Some(value) = body.get(key) {
                    params[key] = value.clone();
                }
            }
            call("session.wait", params)
                .await
                .map(|value| (200, value, String::new()))
        }
        ("GET", ["sessions", id, "approvals"]) => {
            call("approval.list", json!({ "session_id": id }))
                .await
                .map(|value| (200, value, String::new()))
        }
        ("POST", ["sessions", id, "approvals", approval_id]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            let decision = body_str(&body, "decision").unwrap_or_default();
            let mut params = json!({
                "session_id": id,
                "approval_id": approval_id,
                "decision": decision,
            });
            for key in ["reason", "scope"] {
                if let Some(value) = body.get(key) {
                    params[key] = value.clone();
                }
            }
            call("approval.respond", params)
                .await
                .map(|value| (200, value, String::new()))
        }
        ("GET", ["projects"]) => call("project.list", json!({}))
            .await
            .map(|value| (200, value, String::new())),
        ("DELETE", ["projects", id]) => call("project.delete", json!({ "project_id": id }))
            .await
            .map(|value| (200, value, String::new())),
        ("GET", ["projects", id, "inbox"]) => call("project.inbox", json!({ "project_id": id }))
            .await
            .map(|value| (200, value, String::new())),
        ("POST", ["projects", id, "coordinator"]) => {
            call("project.coordinator", json!({ "project_id": id }))
                .await
                .map(|value| (200, value, String::new()))
        }
        ("GET", ["projects", id, "tasks"]) => call("task.list", json!({ "project_id": id }))
            .await
            .map(|value| (200, value, String::new())),
        ("POST", ["projects", id, "tasks"]) => {
            let Some(body) = rest_body(
                reader,
                writer,
                body_prefix,
                content_length,
                expect_continue,
                carry,
            )
            .await?
            else {
                return Ok(());
            };
            // The project is the route, not a body field: a client cannot
            // create a task in a project it did not address.
            let mut params = if body.is_null() { json!({}) } else { body };
            params["project_id"] = json!(id);
            call("task.create", params).await.map(|value| {
                let task = value.get("task").cloned().unwrap_or(Value::Null);
                (201, task, String::new())
            })
        }
        ("POST", ["tasks", task_id, "assign"]) => {
            let mut params = json!({ "task_id": task_id });
            if content_length > 0 {
                if let Some(body) = rest_body(
                    reader,
                    writer,
                    body_prefix,
                    content_length,
                    expect_continue,
                    carry,
                )
                .await?
                {
                    if let Some(session_id) = body_str(&body, "session_id") {
                        params["session_id"] = json!(session_id);
                    }
                }
            }
            call("task.assign", params)
                .await
                .map(|value| (200, value, String::new()))
        }
        ("DELETE", ["tasks", task_id]) => call("task.cancel", json!({ "task_id": task_id }))
            .await
            .map(|value| (200, value, String::new())),
        _ => {
            let allow = rest_allow(&route);
            let mut err = match &allow {
                Some(_) => RestError::new(
                    405,
                    "method_not_found",
                    format!("{method} is not supported on {path}"),
                ),
                None => RestError::new(404, "not_found", format!("no route for {method} {path}")),
            };
            err.allow = allow;
            return rest_fail_framed(writer, err, keep, reusable).await;
        }
    };
    match outcome {
        Ok((204, _, _)) => {
            if keep {
                *reusable = true;
                write_empty_keep_alive(writer, 204).await
            } else {
                write_empty(writer, 204).await
            }
        }
        Ok((status, value, extra)) => {
            if let Some(key) = idempotency_key.filter(|_| method != "GET") {
                daemon.idempotent_record(format!("{key}\u{0}{method}\u{0}{path}"), status, &value);
            }
            if keep {
                *reusable = true;
                write_json_with_headers_keep_alive(writer, status, &value, &extra).await
            } else {
                write_json_with_headers(writer, status, &value, &extra).await
            }
        }
        Err(err) => rest_fail_framed(writer, err, keep, reusable).await,
    }
}

/// Methods a known REST path accepts, for the `Allow` header on a 405.
/// `None` means the path itself is unknown, which stays a 404.
fn rest_allow(route: &[&str]) -> Option<String> {
    let allow = match route {
        ["health"] | ["stats"] | ["models"] | ["methods"] | ["methods", _] => "GET",
        ["sessions"] => "GET, POST",
        ["sessions", _] => "GET, PATCH, DELETE",
        ["sessions", _, "events"] | ["sessions", _, "approvals"] => "GET",
        ["sessions", _, "prompts"] => "POST, DELETE",
        ["sessions", _, "wait"] | ["sessions", _, "approvals", _] => "POST",
        ["projects"] => "GET",
        ["projects", _] => "DELETE",
        ["projects", _, "inbox"] => "GET",
        ["projects", _, "coordinator"] => "POST",
        ["projects", _, "tasks"] => "GET, POST",
        ["tasks", _, "assign"] => "POST",
        ["tasks", _] => "DELETE",
        _ => return None,
    };
    Some(allow.to_string())
}

/// Routes under `/share/<id>`. Authentication is the share cookie, not the
/// daemon bearer token, because guests must never receive the owner's token.
#[allow(clippy::too_many_arguments)]
async fn share_route(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
    method: &str,
    route: &str,
    query: &BTreeMap<String, Vec<String>>,
    cookie: Option<&str>,
) -> Result<()> {
    let (share_id, action) = match route.split_once('/') {
        Some((id, rest)) => (id, rest.trim_end_matches('/')),
        None => (route, ""),
    };
    if share_id.is_empty()
        || !share_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return write_status(writer, 404, "not found").await;
    }
    let cookie_name = format!("eikasia_share_{share_id}");
    let token = cookie_value(cookie, &cookie_name);

    if action.is_empty() && method == "GET" {
        return write_html(writer, 200, &share_page(share_id)).await;
    }

    if action == "login" && method == "POST" {
        let Some(body) =
            read_body(reader, writer, body_prefix, content_length, expect_continue).await?
        else {
            return Ok(());
        };
        let value: Value = match serde_json::from_slice(&body) {
            Ok(value) => value,
            Err(err) => {
                return write_json(
                    writer,
                    400,
                    &json!({ "error": "invalid JSON body", "message": err.to_string() }),
                )
                .await
            }
        };
        let password = value
            .get("password")
            .and_then(Value::as_str)
            .unwrap_or_default();
        return match daemon.share_login(share_id, password) {
            Ok(token) => {
                let cookie = share_cookie_header(share_id, &token, daemon.share_cookie_secure());
                write_json_with_headers(
                    writer,
                    200,
                    &json!({ "ok": true, "share_id": share_id }),
                    &cookie,
                )
                .await
            }
            Err(err) => {
                let (status, code) = share_error(&err);
                crate::log_error!("http: share login rejected: {err:#}");
                write_json(
                    writer,
                    status,
                    &json!({ "error": code, "message": format!("{err:#}") }),
                )
                .await
            }
        };
    }

    if !daemon.share_authorized(share_id, token.as_deref()) {
        return write_json(
            writer,
            401,
            &json!({ "error": "unauthorized", "message": "enter the share password" }),
        )
        .await;
    }

    if method == "GET" {
        if let Some(blob) = action.strip_prefix("api/image/") {
            let Some(bytes) = daemon.share_image(blob).await else {
                return write_status(writer, 404, "not found").await;
            };
            let Some(mime) = image_mime(&bytes) else {
                return write_status(writer, 415, "unsupported image").await;
            };
            return write_image(writer, mime, &bytes).await;
        }
    }

    match (method, action) {
        ("GET", "api/session") => match daemon.share_session(share_id) {
            Ok(session) => {
                write_json_with_headers(
                    writer,
                    200,
                    &json!({
                        "session_id": session.id,
                        "name": session.name,
                        "status": session.status.as_str(),
                        "mode": session.mode.as_str(),
                        "created_at": session.created_at,
                    }),
                    "Cache-Control: no-store\r\n",
                )
                .await
            }
            Err(err) => write_share_error(writer, &err).await,
        },
        ("GET", "api/messages") => {
            let after_seq = query
                .get("after_seq")
                .and_then(|values| values.first())
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            match daemon.share_messages(share_id, after_seq).await {
                Ok((messages, has_more, next_seq)) => {
                    write_json_with_headers(
                        writer,
                        200,
                        &json!({
                            "messages": messages,
                            "has_more": has_more,
                            "next_seq": next_seq,
                        }),
                        "Cache-Control: no-store\r\n",
                    )
                    .await
                }
                Err(err) => write_share_error(writer, &err).await,
            }
        }
        ("POST", "api/prompt") => {
            let Some(body) =
                read_body(reader, writer, body_prefix, content_length, expect_continue).await?
            else {
                return Ok(());
            };
            let value: Value = match serde_json::from_slice(&body) {
                Ok(value) => value,
                Err(err) => {
                    return write_json(
                        writer,
                        400,
                        &json!({ "error": "invalid JSON body", "message": err.to_string() }),
                    )
                    .await
                }
            };
            let text = value
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            match daemon.share_prompt(share_id, text).await {
                Ok(result) => {
                    write_json_with_headers(
                        writer,
                        200,
                        &json!({
                            "ok": true,
                            "queued": result.queued,
                            "turn_id": result.turn_id,
                        }),
                        "Cache-Control: no-store\r\n",
                    )
                    .await
                }
                Err(err) => write_share_error(writer, &err).await,
            }
        }
        _ => write_status(writer, 404, "not found").await,
    }
}

async fn write_share_error(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    err: &anyhow::Error,
) -> Result<()> {
    let (status, code) = share_error(err);
    if status == 500 {
        crate::log_info!("http: share: {err:#}");
    }
    write_json(
        writer,
        status,
        &json!({ "error": code, "message": format!("{err:#}") }),
    )
    .await
}

fn share_error(err: &anyhow::Error) -> (u16, &'static str) {
    match err.downcast_ref::<crate::server::RpcError>() {
        Some(rpc) if rpc.code == "rate_limited" => (429, "rate_limited"),
        Some(rpc) if rpc.code == "unauthorized" => (401, "unauthorized"),
        Some(rpc) if rpc.code == "forbidden" => (403, "forbidden"),
        Some(rpc) if rpc.code == "not_found" => (404, "not_found"),
        Some(rpc) if rpc.code == "busy" => (409, "busy"),
        Some(rpc) if rpc.code == "invalid_params" || rpc.code == "failed_precondition" => {
            (400, "invalid_request")
        }
        _ => (500, "internal"),
    }
}

fn cookie_value(header: Option<&str>, name: &str) -> Option<String> {
    header?.split(';').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        (key.trim() == name).then(|| value.trim().to_string())
    })
}

fn share_cookie_header(share_id: &str, token: &str, secure: bool) -> String {
    let mut header = format!(
        "Set-Cookie: eikasia_share_{share_id}={token}; Path=/share/{share_id}; \
         HttpOnly; SameSite=Lax; Max-Age=43200"
    );
    if secure {
        header.push_str("; Secure");
    }
    header.push_str("\r\n");
    header
}

/// Path prefixes that belong to the API (or the guest share page) and must
/// never be swallowed by the SPA fallback.
fn is_static_candidate(path: &str) -> bool {
    let blocked = [
        "/rpc",
        "/api",
        "/events",
        "/stats",
        "/share",
        "/pair",
        "/web",
        "/asr",
        "/health",
        "/openapi.json",
    ];
    !blocked
        .iter()
        .any(|prefix| path == *prefix || path.starts_with(&format!("{prefix}/")))
        && !path.starts_with("/api/")
}

async fn serve_static(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    method: &str,
    path: &str,
    dir: Option<&std::path::Path>,
    headers: &RequestHeaders,
) -> Result<()> {
    let Some(dir) = dir else {
        return write_status(writer, 404, "not found").await;
    };
    let Ok(root) = tokio::fs::canonicalize(dir).await else {
        return write_status(writer, 503, "web client unavailable").await;
    };
    if !tokio::fs::metadata(&root)
        .await
        .is_ok_and(|meta| meta.is_dir())
    {
        return write_status(writer, 503, "web client unavailable").await;
    }
    // URL paths treat `+` literally; only query strings decode it as a space.
    let decoded = percent_decode_path(path);
    if decoded.contains('\0') || decoded.contains('\\') {
        return write_status(writer, 404, "not found").await;
    }
    let raw_relative = decoded.trim_start_matches('/');
    if raw_relative.split('/').any(|segment| segment == "..") {
        return write_status(writer, 404, "not found").await;
    }
    let mut relative = std::path::PathBuf::new();
    for segment in raw_relative.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        relative.push(segment);
    }
    let has_extension = relative.extension().is_some();
    let mut found: Option<(std::path::PathBuf, std::path::PathBuf)> = None;
    if !relative.as_os_str().is_empty() {
        let candidate = root.join(&relative);
        if let Ok(canonical) = tokio::fs::canonicalize(&candidate).await {
            if canonical.starts_with(&root)
                && tokio::fs::metadata(&canonical)
                    .await
                    .is_ok_and(|meta| meta.is_file())
            {
                found = Some((canonical, relative.clone()));
            }
        }
    }
    // Only extensionless deep links fall back to the SPA shell. A missing
    // `/assets/x.js` is a real 404 even when the browser asks for HTML.
    if found.is_none() && !has_extension {
        let index = root.join("index.html");
        if let Ok(canonical) = tokio::fs::canonicalize(&index).await {
            if canonical.starts_with(&root)
                && tokio::fs::metadata(&canonical)
                    .await
                    .is_ok_and(|meta| meta.is_file())
            {
                found = Some((canonical, std::path::PathBuf::from("index.html")));
            }
        }
    }
    let Some((file_path, served_relative)) = found else {
        return write_status(writer, 404, "not found").await;
    };
    let Some(cached) = load_static_cached(&file_path).await else {
        return write_status(writer, 404, "not found").await;
    };
    let mime = static_mime(&file_path);
    let immutable =
        served_relative.starts_with("assets") && served_relative.components().count() > 1;
    let cache = if immutable {
        "Cache-Control: public, max-age=31536000, immutable\r\n"
    } else {
        "Cache-Control: no-cache\r\n"
    };
    let compression = if static_compressible(mime) {
        negotiated_encoding(headers.accept_encoding.as_deref())
    } else {
        StaticEncoding::Identity
    };
    // Compression is memoised per file (path + size + mtime) inside the
    // `OnceLock`s, so a second request for the same variant never recompresses.
    // A variant that produced nothing is never announced: fall back to identity.
    // HEAD must not pay for compression it cannot send. A variant already
    // cached is reused (so its length and ETag match GET); otherwise the
    // identity representation answers consistently.
    let head_only = method == "HEAD";
    let (body, encoding, encoding_header): (&[u8], StaticEncoding, &str) = match compression {
        StaticEncoding::Brotli => match if head_only {
            cached.brotli_cached()
        } else {
            cached.brotli_data()
        } {
            Some(bytes) => (bytes, StaticEncoding::Brotli, "Content-Encoding: br\r\n"),
            None => (cached.data.as_slice(), StaticEncoding::Identity, ""),
        },
        StaticEncoding::Gzip => match if head_only {
            cached.gzip_cached()
        } else {
            cached.gzip_data()
        } {
            Some(bytes) => (bytes, StaticEncoding::Gzip, "Content-Encoding: gzip\r\n"),
            None => (cached.data.as_slice(), StaticEncoding::Identity, ""),
        },
        StaticEncoding::Identity => (cached.data.as_slice(), StaticEncoding::Identity, ""),
    };
    // Each representation gets its own strong tag: a client that cached the
    // identity body must not get a 304 for the compressed representation (or
    // the reverse) when the encoding changes on revalidation.
    let etag = cached.etag_for(encoding);
    if headers
        .if_none_match
        .as_deref()
        .is_some_and(|header| etag_matches(header, &etag))
    {
        let head = format!(
            "HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nVary: Accept-Encoding\r\n\
             Connection: close\r\n{cache}{WEB_CSP}X-Content-Type-Options: nosniff\r\n\
             Referrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\n\r\n"
        );
        return write_bytes(writer, head.as_bytes()).await;
    }
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\
             Connection: close\r\n{cache}ETag: {etag}\r\nVary: Accept-Encoding\r\n\
             {encoding_header}{WEB_CSP}X-Content-Type-Options: nosniff\r\n\
             Referrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\n\r\n",
        body.len()
    );
    let mut response = head.into_bytes();
    if method != "HEAD" {
        response.extend_from_slice(body);
    }
    write_bytes(writer, &response).await
}

/// Compressible static MIME types worth a compressed variant. Text types, JSON,
/// SVG/XML and `application/wasm` are safe to compress; images and fonts are
/// already compressed formats and are served identity.
fn static_compressible(mime: &str) -> bool {
    let base = mime.split(';').next().unwrap_or(mime).trim();
    base.starts_with("text/")
        || matches!(
            base,
            "application/json"
                | "application/javascript"
                | "application/manifest+json"
                | "application/xml"
                | "application/xhtml+xml"
                | "application/wasm"
                | "image/svg+xml"
        )
}

/// Encoding chosen for a static response body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StaticEncoding {
    Identity,
    Gzip,
    Brotli,
}

/// Pick a content coding from `Accept-Encoding`, honouring q-values, `q=0`
/// refusals, wildcards and case-insensitive coding names. Brotli wins when the
/// client gives it at least as much weight as gzip; gzip and `x-gzip` are
/// equivalent; anything else falls back to `identity` (which stays legal unless
/// the client explicitly refuses it).
fn negotiated_encoding(header: Option<&str>) -> StaticEncoding {
    let Some(header) = header else {
        return StaticEncoding::Identity;
    };
    let mut br: Option<f32> = None;
    let mut gzip: Option<f32> = None;
    let mut star: Option<f32> = None;
    let mut identity: Option<f32> = None;
    for part in header.split(',') {
        let mut pieces = part.trim().split(';');
        let coding = pieces.next().unwrap_or_default().trim();
        if coding.is_empty() {
            continue;
        }
        let mut quality = 1.0f32;
        for param in pieces {
            let Some((key, value)) = param.trim().split_once('=') else {
                continue;
            };
            if key.trim().eq_ignore_ascii_case("q") {
                quality = value.trim().parse::<f32>().unwrap_or(0.0);
            }
        }
        if quality <= 0.0 {
            quality = 0.0;
        }
        if coding.eq_ignore_ascii_case("br") {
            br = Some(quality);
        } else if coding.eq_ignore_ascii_case("gzip") || coding.eq_ignore_ascii_case("x-gzip") {
            gzip = Some(gzip.map_or(quality, |old| old.max(quality)));
        } else if coding == "*" {
            star = Some(quality);
        } else if coding.eq_ignore_ascii_case("identity") {
            identity = Some(quality);
        }
    }
    // A wildcard covers codings the client did not name, but an explicit
    // entry (including an explicit `q=0`) always wins over it.
    let br_q = br.or(star).unwrap_or(0.0);
    let gzip_q = gzip.or(star).unwrap_or(0.0);
    // An unlisted `identity` is the RFC fallback and does not outrank an
    // explicit coding; an explicit `identity;q=0` refuses it.
    let identity_q = identity.unwrap_or(0.0);
    if br_q > 0.0 && br_q >= gzip_q && br_q >= identity_q {
        return StaticEncoding::Brotli;
    }
    if gzip_q > 0.0 && gzip_q >= identity_q {
        return StaticEncoding::Gzip;
    }
    StaticEncoding::Identity
}

/// Whether an `If-None-Match` header names `etag` (weak comparison).
fn etag_matches(header: &str, etag: &str) -> bool {
    let target = etag.trim();
    header.split(',').any(|candidate| {
        let candidate = candidate.trim().trim_start_matches("W/");
        candidate == "*" || candidate == target
    })
}

/// Kind of response body chosen for a cached file.
struct CachedStatic {
    len: u64,
    modified: Option<std::time::SystemTime>,
    data: Arc<Vec<u8>>,
    gzip: OnceLock<Option<Vec<u8>>>,
    brotli: OnceLock<Option<Vec<u8>>>,
    etag: String,
}

impl CachedStatic {
    fn gzip_data(&self) -> Option<&[u8]> {
        self.gzip
            .get_or_init(|| {
                let mut encoder = GzEncoder::new(Vec::new(), Compression::new(6));
                encoder.write_all(&self.data).ok()?;
                let bytes = encoder.finish().ok()?;
                // An incompressible payload must not be announced as gzip.
                (!bytes.is_empty()).then_some(bytes)
            })
            .as_deref()
    }

    fn brotli_data(&self) -> Option<&[u8]> {
        self.brotli
            .get_or_init(|| brotli_compress(&self.data))
            .as_deref()
    }

    /// Already-computed variants only; never triggers compression.
    fn gzip_cached(&self) -> Option<&[u8]> {
        self.gzip.get().and_then(Option::as_deref)
    }

    fn brotli_cached(&self) -> Option<&[u8]> {
        self.brotli.get().and_then(Option::as_deref)
    }

    /// Strong ETag for one representation of the file. The identity tag keeps
    /// the historical quoted-hex form; compressed variants carry a suffix so
    /// the variants never collide.
    fn etag_for(&self, encoding: StaticEncoding) -> String {
        match encoding {
            StaticEncoding::Identity => self.etag.clone(),
            StaticEncoding::Gzip => format!("{}-gz\"", self.etag.trim_end_matches('"')),
            StaticEncoding::Brotli => format!("{}-br\"", self.etag.trim_end_matches('"')),
        }
    }
}

/// Brotli-compress with a bounded window. Quality 6 is the server sweet spot:
/// ~9% smaller than gzip on the bundled web assets while staying fast enough
/// (tens of ms on the largest chunk) that the first request for a hashed asset
/// can pay this cost lazily with the file's request in flight. q10/q11 save
/// another ~6-8% but block the runtime for hundreds of ms per large chunk.
fn brotli_compress(data: &[u8]) -> Option<Vec<u8>> {
    if data.is_empty() {
        return None;
    }
    let params = BrotliEncoderParams {
        quality: BROTLI_QUALITY,
        lgwin: BROTLI_LGWIN,
        size_hint: data.len(),
        ..BrotliEncoderParams::default()
    };
    let mut writer = CompressorWriter::with_params(Vec::new(), 4096, &params);
    writer.write_all(data).ok()?;
    let bytes = writer.finish().ok()?;
    (!bytes.is_empty()).then_some(bytes)
}

const BROTLI_QUALITY: i32 = 6;
const BROTLI_LGWIN: i32 = 22;

const STATIC_CACHE_MAX_ENTRIES: usize = 256;
const STATIC_CACHE_MAX_BYTES: usize = 24 * 1024 * 1024;
const STATIC_CACHE_MAX_FILE: usize = 8 * 1024 * 1024;
/// Each cached file can hold its raw bytes plus a gzip and a brotli variant,
/// each no larger than the source. Charging that worst case keeps the whole
/// cache, not just the identity copies, inside [`STATIC_CACHE_MAX_BYTES`].
fn static_cache_cost(len: usize) -> usize {
    len.saturating_mul(3)
}

struct StaticCache {
    entries: HashMap<PathBuf, Arc<CachedStatic>>,
    order: Vec<PathBuf>,
    bytes: usize,
}

fn static_cache() -> &'static Mutex<StaticCache> {
    static CACHE: OnceLock<Mutex<StaticCache>> = OnceLock::new();
    CACHE.get_or_init(|| {
        Mutex::new(StaticCache {
            entries: HashMap::new(),
            order: Vec::new(),
            bytes: 0,
        })
    })
}

/// Read a static file once per (path, length, mtime) and keep it in memory so
/// repeated requests for the shell and its hashed chunks skip the disk read.
async fn load_static_cached(path: &Path) -> Option<Arc<CachedStatic>> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    if !meta.is_file() {
        return None;
    }
    let len = meta.len();
    let modified = meta.modified().ok();
    if let Ok(cache) = static_cache().lock() {
        if let Some(entry) = cache.entries.get(path) {
            if entry.len == len && entry.modified == modified {
                return Some(Arc::clone(entry));
            }
        }
    }
    let data = tokio::fs::read(path).await.ok()?;
    if data.len() != len as usize {
        // The file changed between metadata and read; serve what was read but
        // do not cache a torn view.
        let etag = static_etag(&data);
        return Some(Arc::new(CachedStatic {
            len: data.len() as u64,
            modified,
            data: Arc::new(data),
            gzip: OnceLock::new(),
            brotli: OnceLock::new(),
            etag,
        }));
    }
    let etag = static_etag(&data);
    let entry = Arc::new(CachedStatic {
        len: data.len() as u64,
        modified,
        data: Arc::new(data),
        gzip: OnceLock::new(),
        brotli: OnceLock::new(),
        etag,
    });
    if entry.data.len() <= STATIC_CACHE_MAX_FILE {
        if let Ok(mut cache) = static_cache().lock() {
            if let Some(previous) = cache.entries.remove(path) {
                cache.bytes = cache
                    .bytes
                    .saturating_sub(static_cache_cost(previous.data.len()));
                cache.order.retain(|key| key != path);
            }
            let cost = static_cache_cost(entry.data.len());
            while !cache.entries.is_empty()
                && (cache.entries.len() >= STATIC_CACHE_MAX_ENTRIES
                    || cache.bytes + cost > STATIC_CACHE_MAX_BYTES)
            {
                if cache.order.is_empty() {
                    break;
                }
                let oldest = cache.order.remove(0);
                if let Some(removed) = cache.entries.remove(&oldest) {
                    cache.bytes = cache
                        .bytes
                        .saturating_sub(static_cache_cost(removed.data.len()));
                }
            }
            cache.bytes += cost;
            cache.order.push(path.to_path_buf());
            cache.entries.insert(path.to_path_buf(), Arc::clone(&entry));
        }
    }
    Some(entry)
}

fn static_etag(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut hex = String::with_capacity(24);
    for byte in &digest[..12] {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("\"{hex}\"")
}

fn static_mime(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("wasm") => "application/wasm",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("txt") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml",
        _ => "application/octet-stream",
    }
}

fn web_cookie_header(token: &str, secure: bool) -> String {
    let mut header = format!(
        "Set-Cookie: {WEB_SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; \
         Max-Age=2592000"
    );
    if secure {
        header.push_str("; Secure");
    }
    header.push_str("\r\n");
    header
}

fn clear_web_cookie_header(secure: bool) -> String {
    let mut header =
        format!("Set-Cookie: {WEB_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    if secure {
        header.push_str("; Secure");
    }
    header.push_str("\r\n");
    header
}

/// The browser `Origin` (if sent) must address this origin or the configured
/// public URL, and `Sec-Fetch-Site: cross-site` is refused outright. Scheme,
/// host and port all take part in the comparison: `http` and `https` are
/// different origins, and a different port is a different origin. Default
/// ports are normalised so an omitted port matches the explicit default.
/// Forwarded client IPs are never trusted.
fn web_origin_allowed(headers: &RequestHeaders, public_url: Option<&str>) -> bool {
    if headers.fetch_site.as_deref() == Some("cross-site") {
        return false;
    }
    let Some(origin) = headers.origin.as_deref() else {
        return true;
    };
    let Some(origin_parts) = parse_origin(origin) else {
        return false;
    };
    if public_url
        .and_then(parse_origin)
        .is_some_and(|expected| expected == origin_parts)
    {
        return true;
    }
    request_origin(headers, public_url).is_some_and(|request| request == origin_parts)
}

/// `(scheme, host, effective port)` of a full URL, lowercased; `None` when the
/// scheme is missing/unknown or the authority is malformed.
fn parse_origin(raw: &str) -> Option<(String, String, u16)> {
    let (scheme, rest) = raw.split_once("://")?;
    let scheme = scheme.trim().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?.trim();
    let host_port = authority.rsplit('@').next()?.trim();
    let (host, port) = split_host_port(host_port)?;
    let host = host.to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let port = port.unwrap_or(if scheme == "https" { 443 } else { 80 });
    Some((scheme, host, port))
}

/// Split a `Host` authority into host and optional port, keeping IPv6
/// brackets out of the port split. A bare port (empty host) is rejected.
fn split_host_port(value: &str) -> Option<(&str, Option<u16>)> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    if let Some(rest) = value.strip_prefix('[') {
        let (host, tail) = rest.split_once(']')?;
        let port = match tail.strip_prefix(':') {
            Some(port) if !port.is_empty() => Some(port.parse().ok()?),
            Some(_) => return None,
            None if tail.is_empty() => None,
            None => return None,
        };
        return Some((host, port));
    }
    match value.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') => {
            if host.is_empty() {
                return None;
            }
            let port = if port.is_empty() {
                None
            } else {
                Some(port.parse().ok()?)
            };
            Some((host, port))
        }
        Some(_) => None,
        None => Some((value, None)),
    }
}

/// Effective origin of this request from `Host` plus the scheme the configured
/// public URL implies (the daemon itself serves plain HTTP behind a proxy).
fn request_origin(
    headers: &RequestHeaders,
    public_url: Option<&str>,
) -> Option<(String, String, u16)> {
    let host_port = headers.host.as_deref()?.trim();
    let (host, port) = split_host_port(host_port)?;
    let scheme = public_url
        .and_then(parse_origin)
        .map(|(scheme, _, _)| scheme)
        .unwrap_or_else(|| "http".to_string());
    let port = port.unwrap_or(if scheme == "https" { 443 } else { 80 });
    Some((scheme, host.to_ascii_lowercase(), port))
}

fn web_error(err: &anyhow::Error) -> (u16, &'static str) {
    match err.downcast_ref::<crate::server::RpcError>() {
        Some(rpc) if rpc.code == "rate_limited" => (429, "rate_limited"),
        Some(rpc) if rpc.code == "unauthorized" => (401, "invalid_credentials"),
        Some(rpc) if rpc.code == "forbidden" => (403, "forbidden"),
        Some(rpc) if rpc.code == "invalid_params" => (400, "invalid_request"),
        Some(rpc) if rpc.code == "too_large" => (413, "too_large"),
        Some(rpc) if rpc.code == "unsupported_media_type" => (415, "unsupported_media_type"),
        _ => (500, "internal"),
    }
}

#[allow(clippy::too_many_arguments)]
#[cfg(unix)]
struct UpgradeStream<'a> {
    reader: &'a mut tokio::net::tcp::OwnedReadHalf,
    writer: &'a mut tokio::net::tcp::OwnedWriteHalf,
    prefix: Vec<u8>,
    prefix_pos: usize,
}

#[cfg(unix)]
impl AsyncRead for UpgradeStream<'_> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let this = self.as_mut().get_mut();
        if this.prefix_pos < this.prefix.len() {
            let start = this.prefix_pos;
            let take = (this.prefix.len() - start).min(buf.remaining());
            buf.put_slice(&this.prefix[start..start + take]);
            this.prefix_pos += take;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut *this.reader).poll_read(cx, buf)
    }
}

#[cfg(unix)]
impl AsyncWrite for UpgradeStream<'_> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let this = self.as_mut().get_mut();
        Pin::new(&mut *this.writer).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        let this = self.as_mut().get_mut();
        Pin::new(&mut *this.writer).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        let this = self.as_mut().get_mut();
        Pin::new(&mut *this.writer).poll_shutdown(cx)
    }
}

/// Upgrade an owner browser session to an interactive PTY terminal.
#[cfg(unix)]
async fn terminal_route(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: Vec<u8>,
    headers: &RequestHeaders,
    query: &BTreeMap<String, Vec<String>>,
) -> Result<()> {
    if !web_origin_allowed(headers, daemon.web_public_url().as_deref()) {
        return write_json(writer, 403, &json!({ "error": "bad_origin" })).await;
    }
    let upgrade = headers.connection_upgrade
        && headers.upgrade.as_deref() == Some("websocket")
        && headers.websocket_version.as_deref() == Some("13");
    let Some(key) = headers
        .websocket_key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty())
    else {
        return write_json(writer, 400, &json!({ "error": "bad_websocket" })).await;
    };
    if !upgrade {
        return write_json(writer, 400, &json!({ "error": "bad_websocket" })).await;
    }
    let Some(session_id) = query
        .get("session_id")
        .and_then(|values| values.first())
        .map(String::as_str)
        .filter(|id| !id.trim().is_empty())
    else {
        return write_json(writer, 400, &json!({ "error": "session_id_required" })).await;
    };
    let cwd = match daemon.terminal_workspace(session_id) {
        Ok(cwd) => cwd,
        Err(err) => {
            return write_json(
                writer,
                404,
                &json!({
                    "error": "session_unavailable",
                    "message": format!("{err:#}"),
                }),
            )
            .await;
        }
    };
    let dimension = |name: &str| {
        query
            .get(name)
            .and_then(|values| values.first())
            .and_then(|value| value.parse::<u16>().ok())
    };
    let spec = crate::terminal::TerminalSpec::new(cwd, dimension("cols"), dimension("rows"));
    let accept = tokio_tungstenite::tungstenite::handshake::derive_accept_key(key.as_bytes());
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    write_bytes(writer, response.as_bytes()).await?;
    let stream = UpgradeStream {
        reader,
        writer,
        prefix: body_prefix,
        prefix_pos: 0,
    };
    if let Err(err) = crate::terminal::serve_websocket(stream, spec).await {
        crate::log_info!("http: web terminal ended: {err:#}");
    }
    Ok(())
}

async fn web_login_route(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
    headers: &RequestHeaders,
) -> Result<()> {
    if !web_origin_allowed(headers, daemon.web_public_url().as_deref()) {
        return write_json(writer, 403, &json!({ "error": "bad_origin" })).await;
    }
    let json_content = headers
        .content_type
        .as_deref()
        .map(|value| value.split(';').next().unwrap_or("").trim())
        .is_some_and(|mime| mime.eq_ignore_ascii_case("application/json"));
    if !json_content {
        return write_json(
            writer,
            415,
            &json!({ "error": "unsupported_media_type", "message": "content-type must be application/json" }),
        )
        .await;
    }
    if content_length == 0 {
        return write_json(writer, 400, &json!({ "error": "invalid_json" })).await;
    }
    let Some(body) =
        read_body(reader, writer, body_prefix, content_length, expect_continue).await?
    else {
        return Ok(());
    };
    let value: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(err) => {
            return write_json(
                writer,
                400,
                &json!({ "error": "invalid_json", "message": err.to_string() }),
            )
            .await
        }
    };
    let password = value
        .get("password")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match daemon.web_login(password) {
        Ok((token, expires_at)) => {
            let cookie = web_cookie_header(&token, daemon.web_cookie_secure());
            write_json_with_headers(
                writer,
                200,
                &json!({ "ok": true, "expires_at": expires_at }),
                &format!("{NO_STORE}{cookie}"),
            )
            .await
        }
        Err(err) => {
            let (status, code) = web_error(&err);
            crate::log_info!("http: web login rejected: {err:#}");
            let retry = if status == 429 {
                "Retry-After: 60\r\n"
            } else {
                ""
            };
            write_json_with_headers(
                writer,
                status,
                &json!({ "error": code, "message": format!("{err:#}") }),
                &format!("{NO_STORE}{retry}"),
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn web_upload_route(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
    headers: &RequestHeaders,
) -> Result<()> {
    if let Some(content_type) = headers.content_type.as_deref() {
        let mime = content_type.split(';').next().unwrap_or("").trim();
        if !matches!(
            mime,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp"
        ) {
            return write_json(
                writer,
                415,
                &json!({ "error": "unsupported_media_type", "message": "upload png, jpeg, gif or webp" }),
            )
            .await;
        }
    }
    if content_length == 0 {
        return write_json(
            writer,
            400,
            &json!({ "error": "invalid_request", "message": "empty body" }),
        )
        .await;
    }
    let limit = daemon.web_upload_limit();
    if content_length as u64 > limit || content_length > MAX_UPLOAD_BODY {
        return write_json(
            writer,
            413,
            &json!({ "error": "too_large", "message": "image upload is too large" }),
        )
        .await;
    }
    if expect_continue {
        write_bytes(writer, b"HTTP/1.1 100 Continue\r\n\r\n").await?;
    }
    let mut body = vec![0u8; content_length];
    let prefix_len = body_prefix.len().min(content_length);
    body[..prefix_len].copy_from_slice(&body_prefix[..prefix_len]);
    if prefix_len < content_length {
        timeout(READ_TIMEOUT, reader.read_exact(&mut body[prefix_len..]))
            .await
            .context("body read timed out")??;
    }
    match daemon.web_upload(&body, headers.filename.clone()).await {
        Ok(upload) => write_json_with_headers(writer, 201, &upload, NO_STORE).await,
        Err(err) => {
            let (status, code) = web_error(&err);
            if status == 500 {
                crate::log_error!("http: web upload failed: {err:#}");
            }
            write_json_with_headers(
                writer,
                status,
                &json!({ "error": code, "message": format!("{err:#}") }),
                NO_STORE,
            )
            .await
        }
    }
}

/// The share page is a self-contained login + chat client. It never injects
/// daemon data into HTML: every message is rendered with `textContent`.
fn share_page(share_id: &str) -> String {
    let id = serde_json::to_string(share_id).unwrap_or_else(|_| "\"\"".to_string());
    SHARE_PAGE.replace("__SHARE_ID_JSON__", &id)
}

const SHARE_PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>eikasia share</title>
<style>
  :root { color-scheme: dark; --bg:#0b0f14; --panel:#121820; --line:#26313d; --text:#e6edf3;
          --muted:#8b98a5; --accent:#4da3ff; --user:#16324a; --error:#ff7b72; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--text);
         font:15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width:min(860px, calc(100% - 32px)); margin:0 auto; padding:28px 0 96px; }
  .hidden { display:none !important; }
  .card { max-width:420px; margin:16vh auto 0; background:var(--panel); border:1px solid var(--line);
          border-radius:14px; padding:26px; }
  h1 { margin:0 0 6px; font-size:22px; letter-spacing:.2px; }
  .muted { color:var(--muted); }
  .error { color:var(--error); min-height:1.4em; margin:10px 0 0; white-space:pre-wrap; }
  input, textarea { width:100%; background:#0e141b; color:var(--text); border:1px solid var(--line);
                    border-radius:10px; padding:11px 12px; font:inherit; outline:none; }
  input:focus, textarea:focus { border-color:var(--accent); }
  button { background:var(--accent); color:#07121d; border:0; border-radius:10px;
           padding:11px 18px; font:inherit; font-weight:650; cursor:pointer; }
  button:disabled { opacity:.55; cursor:default; }
  form#login-form { display:flex; gap:10px; margin-top:18px; }
  form#login-form input { flex:1; }
  .bar { display:flex; align-items:center; justify-content:space-between; gap:12px;
         border-bottom:1px solid var(--line); padding-bottom:12px; margin-bottom:18px; }
  #title { font-weight:650; }
  .pill { margin-left:10px; font-size:12px; color:var(--muted); border:1px solid var(--line);
          border-radius:999px; padding:2px 9px; }
  #messages { display:flex; flex-direction:column; gap:14px; }
  .msg { border:1px solid var(--line); background:var(--panel); border-radius:12px; padding:12px 14px; }
  .msg.user { background:var(--user); border-color:#24527a; }
  .meta { color:var(--muted); font-size:11.5px; text-transform:uppercase; letter-spacing:.08em;
          margin-bottom:5px; }
  .body { white-space:pre-wrap; overflow-wrap:anywhere; }
  .msg img { display:block; max-width:100%; height:auto; border:1px solid var(--line);
             border-radius:8px; margin-top:9px; }
  .empty { color:var(--muted); text-align:center; padding:42px 0; }
  .composer { display:flex; gap:10px; align-items:flex-end; position:fixed; left:50%;
              transform:translateX(-50%); bottom:0; width:min(860px, calc(100% - 32px));
              padding:12px 0 18px; background:linear-gradient(transparent, var(--bg) 30%); }
  .composer textarea { flex:1; resize:vertical; min-height:48px; max-height:180px; }
  .composer button { min-height:48px; }
</style>
</head>
<body>
<main>
  <section id="login" class="card">
    <h1>eikasia share</h1>
    <p class="muted">Enter the password the host gave you.</p>
    <form id="login-form">
      <input id="password" type="password" autocomplete="current-password" placeholder="password" autofocus>
      <button type="submit">Open</button>
    </form>
    <p id="login-error" class="error"></p>
  </section>

  <section id="chat" class="hidden">
    <header class="bar">
      <div><span id="title">session</span><span id="state" class="pill">…</span></div>
      <div class="muted">guest view</div>
    </header>
    <div id="messages"></div>
    <p id="empty" class="empty">No messages yet. Ask the first question.</p>
    <form id="prompt-form" class="composer">
      <textarea id="prompt" rows="2" placeholder="Ask a question… (Enter sends, Shift+Enter adds a line)"></textarea>
      <button id="send" type="submit">Send</button>
    </form>
    <p id="error" class="error"></p>
  </section>
</main>
<script>
const SHARE_ID = __SHARE_ID_JSON__;
const BASE = "/share/" + encodeURIComponent(SHARE_ID);
const $ = (id) => document.getElementById(id);
let lastSeq = 0;
let polling = false;
let waiting = false;
let sessionState = "idle";
let timer = null;

function setState() {
  $("state").textContent = waiting ? "waiting for reply…" : sessionState;
}

function showLogin(message) {
  if (timer) { clearInterval(timer); timer = null; }
  $("chat").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("login-error").textContent = message || "";
  $("password").focus();
}

function showChat() {
  $("login").classList.add("hidden");
  $("chat").classList.remove("hidden");
}

async function api(path, options) {
  const response = await fetch(BASE + path, Object.assign({ cache: "no-store" }, options || {}));
  if (response.status === 401) {
    showLogin("Session expired. Enter the password again.");
    throw new Error("unauthorized");
  }
  return response;
}

async function loadSession() {
  const response = await api("/api/session");
  if (!response.ok) throw new Error("HTTP " + response.status);
  const session = await response.json();
  $("title").textContent = session.name || "session";
  document.title = (session.name || "session") + " · eikasia share";
  sessionState = session.status || "idle";
  if (waiting && sessionState === "error") {
    waiting = false;
    $("error").textContent = "The turn ended with an error. Check the host terminal.";
  }
  setState();
}

function appendMessage(message) {
  const article = document.createElement("article");
  article.className = "msg " + (message.role === "assistant" ? "assistant" : "user");
  const meta = document.createElement("div");
  meta.className = "meta";
  const when = message.ts ? new Date(message.ts).toLocaleTimeString() : "";
  meta.textContent = (message.role === "assistant" ? "assistant" : "user") +
    (when ? " · " + when : "");
  const body = document.createElement("div");
  body.className = "body";
  body.textContent = message.text;
  article.appendChild(meta);
  if (message.text) article.appendChild(body);
  for (const image of message.images || []) {
    const img = document.createElement("img");
    img.src = image.url;
    img.alt = "attached image";
    img.loading = "lazy";
    article.appendChild(img);
  }
  const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 140;
  $("messages").appendChild(article);
  if (nearBottom || waiting) article.scrollIntoView({ block: "end" });
}

async function loadMessages() {
  if (polling) return;
  polling = true;
  try {
    const response = await api("/api/messages?after_seq=" + lastSeq);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    const messages = data.messages || [];
    for (const message of messages) {
      appendMessage(message);
      lastSeq = Math.max(lastSeq, message.seq || 0);
    }
    if (typeof data.next_seq === "number") lastSeq = Math.max(lastSeq, data.next_seq);
    if (waiting && messages.some((message) => message.role === "assistant")) {
      waiting = false;
    }
    $("empty").classList.toggle("hidden", $("messages").childElementCount > 0);
    setState();
  } catch (error) {
    if (String(error.message) !== "unauthorized") {
      $("error").textContent = "Cannot load messages: " + error.message;
    }
  } finally {
    polling = false;
  }
}

async function start() {
  lastSeq = 0;
  $("messages").replaceChildren();
  await loadSession();
  await loadMessages();
  if (!timer) {
    timer = setInterval(async () => {
      try {
        await loadMessages();
        await loadSession();
      } catch (_) { /* showLogin already ran for 401 */ }
    }, 1500);
  }
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("login-error").textContent = "";
  const password = $("password").value;
  if (!password) return;
  try {
    const response = await fetch(BASE + "/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      $("login-error").textContent = data.message || "Wrong password.";
      return;
    }
    $("password").value = "";
    showChat();
    await start();
  } catch (error) {
    $("login-error").textContent = "Cannot reach the daemon: " + error.message;
  }
});

$("prompt-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("prompt").value.trim();
  if (!text) return;
  $("error").textContent = "";
  $("send").disabled = true;
  try {
    const response = await api("/api/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || "HTTP " + response.status);
    $("prompt").value = "";
    waiting = true;
    setState();
    await loadMessages();
  } catch (error) {
    if (String(error.message) !== "unauthorized") {
      $("error").textContent = error.message;
    }
  } finally {
    $("send").disabled = false;
  }
});

$("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("prompt-form").requestSubmit();
  }
});

(async function init() {
  try {
    await loadSession();
    showChat();
    await start();
  } catch (_) {
    showLogin("");
  }
})();
</script>
</body>
</html>
"#;

/// Append PCM16 to one utterance. Accepts both `Content-Length` bodies and
/// `Transfer-Encoding: chunked`, because a capture loop does not know the
/// utterance length up front.
async fn upload_pcm(
    daemon: Arc<Daemon>,
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: Vec<u8>,
    content_length: usize,
    chunked: bool,
    utterance_id: &str,
) -> Result<()> {
    if !chunked && (content_length == 0 || content_length > MAX_BODY) {
        return write_status(writer, 413, "invalid body size").await;
    }
    let mut total = 0u64;

    let result: Result<()> = if chunked {
        let mut buf = body_prefix;
        let mut pos = 0usize;
        loop {
            let line = match take_line(reader, &mut buf, &mut pos).await? {
                Some(line) => line,
                None => break,
            };
            let size = line
                .split(';')
                .next()
                .map(str::trim)
                .and_then(|hex| usize::from_str_radix(hex, 16).ok())
                .ok_or_else(|| anyhow::anyhow!("invalid chunk size"))?;
            if size == 0 {
                break;
            }
            if total as usize + size > MAX_BODY {
                return write_status(writer, 413, "audio exceeds the body limit").await;
            }
            let pcm = take_bytes(reader, &mut buf, &mut pos, size).await?;
            if let Err(err) = push_pcm(&daemon, utterance_id, pcm, &mut total).await {
                return write_json(writer, 400, &serde_json::json!({ "error": err })).await;
            }
        }
        Ok(())
    } else {
        let mut remaining = content_length;
        let mut buf = body_prefix;
        if buf.len() > remaining {
            buf.truncate(remaining);
        }
        loop {
            if !buf.is_empty() {
                let pcm = std::mem::take(&mut buf);
                if let Err(err) = push_pcm(&daemon, utterance_id, pcm, &mut total).await {
                    return write_json(writer, 400, &serde_json::json!({ "error": err })).await;
                }
            }
            if remaining == 0 {
                break;
            }
            let mut chunk = vec![0u8; remaining.min(64 * 1024)];
            timeout(READ_TIMEOUT, reader.read_exact(&mut chunk))
                .await
                .context("body read timed out")??;
            remaining -= chunk.len();
            buf = chunk;
        }
        Ok(())
    };
    result?;
    write_json(
        writer,
        200,
        &serde_json::json!({ "utterance_id": utterance_id, "bytes": total }),
    )
    .await
}

async fn push_pcm(
    daemon: &Daemon,
    utterance_id: &str,
    pcm: Vec<u8>,
    total: &mut u64,
) -> std::result::Result<(), String> {
    let bytes = daemon
        .asr
        .push(utterance_id, pcm)
        .await
        .map_err(|err| err.message)?;
    *total = bytes;
    Ok(())
}

/// Read up to the next CRLF, refilling from the socket as needed.
async fn take_line(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    buf: &mut Vec<u8>,
    pos: &mut usize,
) -> Result<Option<String>> {
    loop {
        if let Some(index) = buf[*pos..].windows(2).position(|w| w == b"\r\n") {
            let line = String::from_utf8_lossy(&buf[*pos..*pos + index]).into_owned();
            *pos += index + 2;
            return Ok(Some(line));
        }
        if buf.len() > MAX_BODY + MAX_HEAD {
            return Err(anyhow::anyhow!("chunked framing exceeds the limit"));
        }
        let mut chunk = [0u8; 16 * 1024];
        let read = timeout(READ_TIMEOUT, reader.read(&mut chunk)).await;
        let n = match read {
            Ok(Ok(n)) => n,
            Ok(Err(_)) | Err(_) => return Ok(None),
        };
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

async fn take_bytes(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    buf: &mut Vec<u8>,
    pos: &mut usize,
    size: usize,
) -> Result<Vec<u8>> {
    while buf.len() - *pos < size + 2 {
        let mut chunk = [0u8; 64 * 1024];
        let n = timeout(READ_TIMEOUT, reader.read(&mut chunk))
            .await
            .context("chunk read timed out")??;
        if n == 0 {
            return Err(anyhow::anyhow!("upload ended mid-chunk"));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let pcm = buf[*pos..*pos + size].to_vec();
    *pos += size + 2;
    // Drop consumed framing so a long utterance cannot grow without bound.
    if *pos > 64 * 1024 {
        buf.drain(..*pos);
        *pos = 0;
    }
    Ok(pcm)
}

/// Read the request body, or write a 413 and return `None` when the declared
/// size is missing or too large.
async fn read_body(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
) -> Result<Option<Vec<u8>>> {
    if content_length == 0 || content_length > MAX_BODY {
        write_status(writer, 413, "invalid body size").await?;
        return Ok(None);
    }
    if expect_continue {
        write_bytes(writer, b"HTTP/1.1 100 Continue\r\n\r\n").await?;
    }
    let mut body = vec![0u8; content_length];
    let prefix_len = body_prefix.len().min(content_length);
    body[..prefix_len].copy_from_slice(&body_prefix[..prefix_len]);
    if prefix_len < content_length {
        timeout(READ_TIMEOUT, reader.read_exact(&mut body[prefix_len..]))
            .await
            .context("body read timed out")??;
    }
    Ok(Some(body))
}

/// [`read_body`] that also returns the bytes after the body.
///
/// A keep-alive client may pipeline its next request into the same segment as
/// this body; those bytes belong to the next request and must not be dropped
/// with it.
async fn read_body_leaving(
    reader: &mut tokio::net::tcp::OwnedReadHalf,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    body_prefix: &[u8],
    content_length: usize,
    expect_continue: bool,
) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
    let leftover = if body_prefix.len() > content_length {
        body_prefix[content_length..].to_vec()
    } else {
        Vec::new()
    };
    let Some(body) =
        read_body(reader, writer, body_prefix, content_length, expect_continue).await?
    else {
        return Ok(None);
    };
    Ok(Some((body, leftover)))
}

/// Map a pairing failure to an HTTP status. Anything we do not recognise is a
/// server-side problem, so the message is logged but not echoed.
fn pair_error(err: &anyhow::Error) -> (u16, &'static str) {
    match err.downcast_ref::<crate::server::RpcError>() {
        Some(rpc) if rpc.code == "rate_limited" => (429, "rate_limited"),
        Some(rpc) if rpc.code == "unauthorized" => (401, "unauthorized"),
        _ => (500, "internal"),
    }
}

/// Byte offset just past the first HTTP header terminator in `buf`.
fn header_end(buf: &[u8]) -> Option<usize> {
    let crlf = buf
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4);
    let lf = buf
        .windows(2)
        .position(|window| window == b"\n\n")
        .map(|index| index + 2);
    match (crlf, lf) {
        (Some(crlf), Some(lf)) => Some(crlf.min(lf)),
        (Some(end), None) | (None, Some(end)) => Some(end),
        (None, None) => None,
    }
}

async fn write_bytes(writer: &mut tokio::net::tcp::OwnedWriteHalf, bytes: &[u8]) -> Result<()> {
    timeout(WRITE_TIMEOUT, writer.write_all(bytes))
        .await
        .context("write timed out")??;
    timeout(WRITE_TIMEOUT, writer.flush())
        .await
        .context("flush timed out")??;
    Ok(())
}

async fn events(
    daemon: Arc<Daemon>,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    filter: Option<HashSet<String>>,
) -> Result<()> {
    events_with_heartbeat(daemon, writer, filter, SSE_HEARTBEAT).await
}

/// SSE heartbeat interval: a comment frame keeps half-open connections
/// detectable without emitting a data event.
const SSE_HEARTBEAT: Duration = Duration::from_secs(15);

/// Unfiltered `/events` streams (`all=1`, `session_id=all`, or no filter) see
/// every session's notifications; only a full/owner credential may request
/// one. A narrower credential must name at least one session. Token scopes are
/// global (there is no per-session ACL), so a filter narrows delivery by
/// caller contract rather than enforcing session authorization, and a Read
/// credential can already inspect every session through the RPC surface.
fn events_filter_allowed(scope: TokenScope, filter: Option<&HashSet<String>>) -> bool {
    scope == TokenScope::Full || filter.is_some()
}

async fn events_with_heartbeat(
    daemon: Arc<Daemon>,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    filter: Option<HashSet<String>>,
    heartbeat: Duration,
) -> Result<()> {
    // Subscribe before the client can observe the response headers; otherwise
    // an event emitted right after the connection opens can be missed.
    let rx = daemon.bus.subscribe();
    stream_events(rx, writer, filter, heartbeat).await
}

/// The receive/write loop behind `/events`, split from the daemon so tests can
/// drive it with a small channel and a short heartbeat.
async fn stream_events(
    mut rx: tokio::sync::broadcast::Receiver<Notification>,
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    filter: Option<HashSet<String>>,
    heartbeat: Duration,
) -> Result<()> {
    write_bytes(
        writer,
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n{CORS}\r\n"
        )
        .as_bytes(),
    )
    .await?;
    write_bytes(writer, b": connected\n\n").await?;
    let mut ping = tokio::time::interval(heartbeat);
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ping.tick().await;
    loop {
        tokio::select! {
            _ = ping.tick() => {
                write_bytes(writer, b": ping\n\n").await?;
            }
            received = rx.recv() => match received {
                Ok(notification) => {
                    if !notification_matches(&notification, filter.as_ref()) {
                        continue;
                    }
                    write_event(writer, &notification).await?;
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    crate::server::BUS_LAG.lagged(skipped as usize);
                    // Tell this connection its stream may have holes so the
                    // client can resynchronise, even when it filters sessions.
                    let note = Notification::new(
                        "stream.lagged",
                        json!({ "skipped": skipped }),
                    );
                    write_event(writer, &note).await?;
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            },
        }
    }
    Ok(())
}

fn session_filter(query: &BTreeMap<String, Vec<String>>) -> Option<HashSet<String>> {
    if query
        .get("all")
        .is_some_and(|values| values.iter().any(|value| value == "1" || value == "true"))
        || query
            .get("session_id")
            .is_some_and(|values| values.iter().any(|value| value == "all"))
    {
        return None;
    }
    let mut ids = HashSet::new();
    for value in query.get("session_id").into_iter().flatten() {
        for id in value.split(',') {
            let id = id.trim();
            if !id.is_empty() {
                ids.insert(id.to_string());
            }
        }
    }
    (!ids.is_empty()).then_some(ids)
}

fn notification_matches(notification: &Notification, filter: Option<&HashSet<String>>) -> bool {
    let Some(filter) = filter else {
        return true;
    };
    // `stream.lagged` is written directly by the SSE loop, not routed through
    // this filter, so every connection sees its own lag notice.
    let id = notification
        .params
        .get("session_id")
        .and_then(|id| id.as_str())
        .or_else(|| {
            notification
                .params
                .get("session")
                .and_then(|session| session.get("id"))
                .and_then(|id| id.as_str())
        })
        .or_else(|| {
            // `session.updated` sends the Session object directly.
            (notification.method == "session.updated")
                .then(|| notification.params.get("id").and_then(|id| id.as_str()))
                .flatten()
        });
    match id {
        // Global notifications (config errors, worktree updates, ...) are
        // useful to every consumer and have no session to filter on.
        None => true,
        Some(id) => filter.contains(id),
    }
}

fn parse_query(query: &str) -> BTreeMap<String, Vec<String>> {
    let mut params: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        params
            .entry(percent_decode(key))
            .or_default()
            .push(percent_decode(value));
    }
    params
}

fn percent_decode(value: &str) -> String {
    percent_decode_inner(value, true)
}

/// Percent-decode a path segment without the form-encoding `+` rule: a `+` in
/// `/assets/a+b.js` is a literal character in the file name.
fn percent_decode_path(value: &str) -> String {
    percent_decode_inner(value, false)
}

fn percent_decode_inner(value: &str, plus_as_space: bool) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' if plus_as_space => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = &value[index + 1..index + 3];
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte);
                    index += 3;
                } else {
                    out.push(bytes[index]);
                    index += 1;
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn write_event(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    notification: &Notification,
) -> Result<()> {
    // The JSON payload is encoded once at the broadcast edge and shared by
    // every subscriber; SSE framing only adds the prefix and terminator around
    // those bytes.
    let shared = notification
        .shared_json()
        .context("cannot encode notification")?;
    let mut frame = Vec::with_capacity(shared.len() + 8);
    frame.extend_from_slice(b"data: ");
    frame.extend_from_slice(&shared);
    frame.extend_from_slice(b"\n\n");
    write_bytes(writer, &frame).await
}

/// Well-known code for the HTTP surface. Generated by hand so the document
/// stays dependency-free; keep it in sync with the routes above.
/// `/api/v1` paths, merged into the base document below. Keeping them in a
/// separate `json!` literal keeps each macro expansion under the recursion
/// limit.
fn openapi_rest_paths() -> serde_json::Map<String, Value> {
    let secured = json!([{ "bearer": [] }, { "eikasiaToken": [] }, { "webCookie": [] }]);
    let paths = json!({
            "/api/v1/sessions": {
                "get": {
                    "summary": "One page of sessions",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "include_archived",
                            "in": "query",
                            "required": false,
                            "schema": { "type": "boolean" }
                        },
                        {
                            "name": "limit",
                            "in": "query",
                            "required": false,
                            "description": "Page size, 1-200 (default 50)",
                            "schema": { "type": "integer", "minimum": 1, "maximum": 200 }
                        },
                        {
                            "name": "cursor",
                            "in": "query",
                            "required": false,
                            "description": "`next_cursor` from the previous page",
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": {
                        "200": {
                            "description": "Sessions plus the cursor for the next page",
                            "content": {
                                "application/json": {
                                    "schema": { "$ref": "#/components/schemas/SessionPage" }
                                }
                            }
                        },
                        "401": { "description": "Missing or invalid token" },
                        "405": { "description": "Method not allowed; see `Allow`" }
                    }
                },
                "post": {
                    "summary": "Create a session",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "Idempotency-Key",
                            "in": "header",
                            "required": false,
                            "description": "Repeat a create safely. The first result is replayed for 10 minutes with `Idempotent-Replayed: true`.",
                            "schema": { "type": "string", "maxLength": 128 }
                        }
                    ],
                    "requestBody": {
                        "required": true,
                        "content": { "application/json": { "schema": { "type": "object" } } }
                    },
                    "responses": {
                        "201": {
                            "description": "Created; `Location` points at the new session",
                            "content": {
                                "application/json": {
                                    "schema": { "type": "object", "additionalProperties": true }
                                }
                            }
                        },
                        "400": { "description": "Invalid request", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/Problem" } } } },
                        "405": { "description": "Method not allowed; see `Allow`" }
                    }
                }
            },
            "/api/v1/sessions/{session_id}": {
                "parameters": [{ "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "get": {
                    "summary": "One session",
                    "security": secured,
                    "responses": {
                        "200": {
                            "description": "Session",
                            "content": {
                                "application/json": {
                                    "schema": { "type": "object", "additionalProperties": true }
                                }
                            }
                        },
                        "404": { "description": "Unknown resource" }
                    }
                },
                "patch": {
                    "summary": "Rename a session or change its mode",
                    "security": secured,
                    "requestBody": {
                        "required": true,
                        "content": { "application/json": { "schema": { "type": "object" } } }
                    },
                    "responses": {
                        "200": {
                            "description": "Updated session",
                            "content": {
                                "application/json": {
                                    "schema": { "type": "object", "additionalProperties": true }
                                }
                            }
                        },
                        "400": { "description": "Invalid request" }
                    }
                },
                "delete": {
                    "summary": "Delete a session",
                    "security": secured,
                    "responses": {
                        "204": { "description": "Deleted" },
                        "409": { "description": "Session is busy" }
                    }
                }
            },
            "/api/v1/sessions/{session_id}/events": {
                "parameters": [{ "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "get": {
                    "summary": "Persisted events, newest paging first",
                    "security": secured,
                    "parameters": [
                        { "name": "after_seq", "in": "query", "schema": { "type": "integer" } },
                        { "name": "before_seq", "in": "query", "schema": { "type": "integer" } },
                        { "name": "limit", "in": "query", "schema": { "type": "integer" } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Events",
                            "content": { "application/json": { "schema": { "type": "object" } } }
                        }
                    }
                }
            },
            "/api/v1/sessions/{session_id}/prompts": {
                "parameters": [{ "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "post": {
                    "summary": "Submit a prompt; `202` with the session and `turn_id`",
                    "security": secured,
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["text"],
                                    "properties": {
                                        "text": { "type": "string" },
                                        "images": {
                                            "type": "array",
                                            "items": { "type": "string" }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    "responses": {
                        "202": {
                            "description": "Turn started or queued",
                            "content": { "application/json": { "schema": { "type": "object" } } }
                        },
                        "409": { "description": "Session is busy" }
                    }
                },
                "delete": {
                    "summary": "Cancel the running turn and drop queued prompts",
                    "security": secured,
                    "responses": { "200": { "description": "Cancellation result" } }
                }
            },
            "/api/v1/sessions/{session_id}/wait": {
                "parameters": [{ "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "post": {
                    "summary": "Block until the session settles",
                    "security": secured,
                    "requestBody": {
                        "required": false,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "properties": {
                                        "turn_id": { "type": "string" },
                                        "timeout_secs": { "type": "integer" },
                                        "stop_on_attention": { "type": "boolean" }
                                    }
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": {
                            "description": "Settled, timed out, or waiting for a human",
                            "content": { "application/json": { "schema": { "type": "object" } } }
                        }
                    }
                }
            },
            "/api/v1/sessions/{session_id}/approvals": {
                "parameters": [{ "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "get": {
                    "summary": "Pending approvals for the session",
                    "security": secured,
                    "responses": { "200": { "description": "Approvals" } }
                }
            },
            "/api/v1/sessions/{session_id}/approvals/{approval_id}": {
                "parameters": [
                    { "name": "session_id", "in": "path", "required": true, "schema": { "type": "string" } },
                    { "name": "approval_id", "in": "path", "required": true, "schema": { "type": "string" } }
                ],
                "post": {
                    "summary": "Approve or deny a pending request",
                    "security": secured,
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["decision"],
                                    "properties": {
                                        "decision": { "type": "string" },
                                        "reason": { "type": "string" },
                                        "scope": { "type": "string" }
                                    }
                                }
                            }
                        }
                    },
                    "responses": { "200": { "description": "Approval result" } }
                }
            },
            "/api/v1/stats": {
                "get": {
                    "summary": "Daemon statistics",
                    "security": secured,
                    "responses": { "200": { "description": "Stats" } }
                }
            },
            "/api/v1/projects": {
                "get": {
                    "summary": "Projects and their workload",
                    "security": secured,
                    "responses": { "200": { "description": "Projects" } }
                }
            },
            "/api/v1/projects/{project_id}/inbox": {
                "get": {
                    "summary": "Pending approvals, staged writes and questions across a project",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "project_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "200": { "description": "Project inbox" } }
                }
            },
            "/api/v1/projects/{project_id}/coordinator": {
                "post": {
                    "summary": "Return the project's coordinator, creating it when missing",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "project_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "200": { "description": "Coordinator session" } }
                }
            },
            "/api/v1/projects/{project_id}/tasks": {
                "get": {
                    "summary": "Tasks and held write leases of a project",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "project_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "200": { "description": "Task board" } }
                },
                "post": {
                    "summary": "Queue a task in a project",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "project_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "201": { "description": "Created task" } }
                }
            },
            "/api/v1/tasks/{task_id}/assign": {
                "post": {
                    "summary": "Dispatch a queued task to a worker",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "task_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "200": { "description": "Assigned task" } }
                }
            },
            "/api/v1/tasks/{task_id}": {
                "delete": {
                    "summary": "Cancel a task and release its leases",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "task_id",
                            "in": "path",
                            "required": true,
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": { "200": { "description": "Cancelled task" } }
                }
            },
            "/api/v1/models": {
                "get": {
                    "summary": "Model catalog",
                    "security": secured,
                    "responses": { "200": { "description": "Models" } }
                }
            },
            "/api/v1/methods": {
                "get": {
                    "summary": "Every RPC method, its scope, and the REST routes that map to it",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "prefix",
                            "in": "query",
                            "required": false,
                            "description": "Only methods whose name starts with this, e.g. `session.`",
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": {
                        "200": {
                            "description": "Method inventory plus the REST route table",
                            "content": {
                                "application/json": {
                                    "schema": { "$ref": "#/components/schemas/MethodCatalog" }
                                }
                            }
                        }
                    }
                }
            },
            "/api/v1/methods/{method}": {
                "parameters": [
                    {
                        "name": "method",
                        "in": "path",
                        "required": true,
                        "description": "Dotted method name, e.g. `session.create`",
                        "schema": { "type": "string" }
                    }
                ],
                "get": {
                    "summary": "One method: params schema, result schema, a callable example and its scope",
                    "security": secured,
                    "responses": {
                        "200": {
                            "description": "Method detail",
                            "content": {
                                "application/json": {
                                    "schema": { "$ref": "#/components/schemas/MethodDetail" }
                                }
                            }
                        },
                        "404": { "description": "Unknown method", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/Problem" } } } }
                    }
                }
            },
            "/api/v1/health": {
                "get": {
                    "summary": "Liveness probe",
                    "security": [],
                    "responses": { "200": { "description": "OK" } }
                }
            },
    });
    paths.as_object().cloned().unwrap_or_default()
}

/// OpenAPI 3.1 document for every HTTP route.
fn openapi_document() -> Value {
    let mut doc = openapi_base_document();
    if let Some(paths) = doc.get_mut("paths").and_then(Value::as_object_mut) {
        for (path, item) in openapi_rest_paths() {
            paths.insert(path, item);
        }
    }
    doc
}

fn openapi_base_document() -> Value {
    let secured = json!([{ "bearer": [] }, { "eikasiaToken": [] }, { "webCookie": [] }]);
    let share_secured = json!([{ "shareCookie": [] }]);
    json!({
        "openapi": "3.1.0",
        "info": {
            "title": "eikasia daemon HTTP API",
            "version": env!("CARGO_PKG_VERSION"),
            "description": "JSON-RPC over HTTP plus SSE notifications. \
                `POST /rpc` carries the same methods as the Unix socket protocol. \
                Authenticate with `Authorization: Bearer <token>`, `X-Eikasia-Token`, \
                or the `eikasia_web_session` cookie minted by `POST /web/login`. \
                Cookie-authenticated mutations require `X-Eikasia-Web: 1` and a same-origin \
                `Origin`; the web cookie is an owner credential.",
        },
        "servers": [{ "url": "/" }],
        "components": {
            "securitySchemes": {
                "bearer": { "type": "http", "scheme": "bearer" },
                "eikasiaToken": { "type": "apiKey", "in": "header", "name": "X-Eikasia-Token" },
                "webCookie": {
                    "type": "apiKey",
                    "in": "cookie",
                    "name": "eikasia_web_session",
                    "description": "Owner browser session minted by `POST /web/login` with the independent `server.web_password`. Mutations also require `X-Eikasia-Web: 1`."
                },
                "shareCookie": {
                    "type": "apiKey",
                    "in": "cookie",
                    "name": "eikasia_share_<share_id>",
                    "description": "Cookie minted by `POST /share/{share_id}/login`."
                }
            },
            "schemas": {
                "Problem": {
                    "type": "object",
                    "description": "RFC 9457 problem details; `code` is the stable RPC error code.",
                    "required": ["type", "title", "status", "detail"],
                    "properties": {
                        "type": { "type": "string" },
                        "title": { "type": "string" },
                        "status": { "type": "integer" },
                        "detail": { "type": "string" },
                        "code": { "type": "string" }
                    }
                },
                "SessionPage": {
                    "type": "object",
                    "required": ["items", "next_cursor"],
                    "properties": {
                        "items": {
                            "type": "array",
                            "items": { "type": "object", "additionalProperties": true }
                        },
                        "next_cursor": {
                            "type": ["string", "null"],
                            "description": "Pass as `cursor`; `null` means the last page."
                        }
                    }
                },
                "Error": {
                    "type": "object",
                    "required": ["error"],
                    "properties": {
                        "error": { "type": "string" },
                        "message": { "type": "string" }
                    }
                },
                "Health": {
                    "type": "object",
                    "required": ["ok", "version"],
                    "properties": {
                        "ok": { "type": "boolean" },
                        "version": { "type": "string" }
                    }
                },
                "PairRequest": {
                    "type": "object",
                    "required": ["code"],
                    "properties": {
                        "code": {
                            "type": "string",
                            "description": "One-time code from `eka pair`. Dashes and case are ignored."
                        },
                        "name": {
                            "type": "string",
                            "description": "Label stored with the token (default: `paired client`)."
                        }
                    }
                },
                "ClientToken": {
                    "type": "object",
                    "required": ["id", "name", "created_at", "revoked"],
                    "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "created_at": { "type": "integer" },
                        "last_used_at": { "type": ["integer", "null"] },
                        "revoked": { "type": "boolean" }
                    }
                },
                "PairResponse": {
                    "type": "object",
                    "required": ["token", "client"],
                    "properties": {
                        "token": {
                            "type": "string",
                            "description": "Shown once; the daemon stores only its SHA-256 hash."
                        },
                        "client": { "$ref": "#/components/schemas/ClientToken" }
                    }
                },
                "RpcRequest": {
                    "type": "object",
                    "required": ["id", "method"],
                    "properties": {
                        "id": { "type": "integer" },
                        "method": { "type": "string" },
                        "params": {}
                    }
                },
                "RpcBatch": {
                    "type": "array",
                    "description": "Up to 128 requests, executed in order. Batch calls share the connection and run sequentially, so a `session.create` followed by `prompt.submit` for the new id works.",
                    "minItems": 1,
                    "maxItems": MAX_BATCH,
                    "items": { "$ref": "#/components/schemas/RpcRequest" }
                },
                "RpcResponseList": {
                    "type": "array",
                    "items": { "$ref": "#/components/schemas/RpcResponse" }
                },
                "RpcResponse": {
                    "type": "object",
                    "required": ["id"],
                    "properties": {
                        "id": { "type": "integer" },
                        "result": {},
                        "error": {
                            "type": "object",
                            "required": ["code", "message"],
                            "properties": {
                                "code": { "type": "string" },
                                "message": { "type": "string" }
                            }
                        }
                    }
                },
                "Stats": { "type": "object", "additionalProperties": true },
                "MethodCatalog": {
                    "type": "object",
                    "required": ["count", "methods"],
                    "properties": {
                        "count": { "type": "integer" },
                        "documented": {
                            "type": "integer",
                            "description": "How many entries carry params/result schemas"
                        },
                        "methods": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/MethodSummary" }
                        },
                        "rest": {
                            "type": "array",
                            "description": "The `/api/v1` route table, which also maps each route to its RPC method",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "method": { "type": "string" },
                                    "path": { "type": "string" },
                                    "status": { "type": "integer" },
                                    "rpc": { "type": ["string", "null"] }
                                }
                            }
                        },
                        "detail": { "type": "string" },
                        "rpc": { "type": "string" }
                    }
                },
                "MethodSummary": {
                    "type": "object",
                    "required": ["name", "scope"],
                    "properties": {
                        "name": { "type": "string" },
                        "group": { "type": "string" },
                        "summary": { "type": "string" },
                        "scope": {
                            "type": "string",
                            "enum": ["read", "submit", "approve", "full"]
                        },
                        "mutating": { "type": "boolean" },
                        "documented": { "type": "boolean" },
                        "rest": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "method": { "type": "string" },
                                    "path": { "type": "string" },
                                    "status": { "type": "integer" }
                                }
                            }
                        }
                    }
                },
                "MethodDetail": {
                    "allOf": [
                        { "$ref": "#/components/schemas/MethodSummary" },
                        {
                            "type": "object",
                            "properties": {
                                "params_schema": {
                                    "type": ["object", "null"],
                                    "description": "JSON Schema for the `params` object; null when undocumented"
                                },
                                "result_schema": { "type": ["object", "null"] },
                                "rpc": {
                                    "type": "object",
                                    "properties": {
                                        "transport": { "type": "string" },
                                        "body": { "type": "object" }
                                    }
                                },
                                "rest_example": {
                                    "type": "string",
                                    "description": "Copy-pasteable curl for the mapped REST route"
                                },
                                "errors": { "type": "array", "items": { "type": "object" } },
                                "source": { "type": "string" }
                            }
                        }
                    ]
                },
                "Notification": {
                    "type": "object",
                    "required": ["method"],
                    "properties": {
                        "method": { "type": "string" },
                        "params": {}
                    }
                }
            }
        },
        "paths": {
            "/health": {
                "get": {
                    "summary": "Liveness probe",
                    "security": [],
                    "responses": {
                        "200": {
                            "description": "Daemon is up",
                            "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Health" } } }
                        }
                    }
                }
            },
            "/openapi.json": {
                "get": {
                    "summary": "This document",
                    "security": [],
                    "responses": { "200": { "description": "OpenAPI 3.1 document" } }
                }
            },
            "/pair": {
                "post": {
                    "summary": "Redeem a one-time pairing code for a durable token",
                    "security": [],
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": { "schema": { "$ref": "#/components/schemas/PairRequest" } }
                        }
                    },
                    "responses": {
                        "200": {
                            "description": "Token minted",
                            "content": { "application/json": { "schema": { "$ref": "#/components/schemas/PairResponse" } } }
                        },
                        "400": { "description": "Malformed body", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "401": { "description": "Invalid or expired code", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "429": { "description": "Too many attempts in the current window", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } }
                    }
                }
            },
            "/web/session": {
                "get": {
                    "summary": "Probe whether the browser holds a valid web session",
                    "security": [],
                    "responses": {
                        "200": {
                            "description": "Web availability and authentication state",
                            "content": { "application/json": { "schema": { "type": "object", "additionalProperties": true } } }
                        }
                    }
                }
            },
            "/web/login": {
                "post": {
                    "summary": "Exchange the independent web password for an HttpOnly owner cookie",
                    "security": [],
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["password"],
                                    "properties": { "password": { "type": "string" } }
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": { "description": "Session minted; Set-Cookie carries `eikasia_web_session`" },
                        "400": { "description": "Malformed JSON or missing password", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "401": { "description": "Invalid web password", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "403": { "description": "Cross-origin request", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "415": { "description": "Content-Type must be application/json", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } },
                        "429": { "description": "Too many failed logins in the current window", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Error" } } } }
                    }
                }
            },
            "/web/logout": {
                "post": {
                    "summary": "Revoke the current browser session and clear its cookie",
                    "security": [{ "webCookie": [] }],
                    "parameters": [
                        { "name": "X-Eikasia-Web", "in": "header", "required": true, "schema": { "type": "string", "enum": ["1"] } }
                    ],
                    "responses": {
                        "200": { "description": "Session revoked" },
                        "401": { "description": "Missing or expired web cookie" },
                        "403": { "description": "Missing CSRF header or cross-origin request" }
                    }
                }
            },
            "/web/config": {
                "get": {
                    "summary": "Read-only configuration for the web client (layouts, image limits, features)",
                    "security": [{ "webCookie": [] }, { "bearer": [] }, { "eikasiaToken": [] }],
                    "responses": {
                        "200": { "description": "Web client configuration", "content": { "application/json": { "schema": { "type": "object", "additionalProperties": true } } } },
                        "401": { "description": "Missing or invalid credentials" }
                    }
                }
            },
            "/web/terminal": {
                "get": {
                    "summary": "WebSocket upgrade to an interactive PTY shell in a session workspace",
                    "description": "Unix only. Requires the owner web cookie and a same-origin `Origin`; bearer tokens are rejected. Binary frames carry raw PTY output; text frames are JSON `{\"type\":\"input\",\"data\":...}` or `{\"type\":\"resize\",\"cols\":...,\"rows\":...}`, with server JSON `ready`, `error` and `exit` notices.",
                    "security": [{ "webCookie": [] }],
                    "parameters": [
                        { "name": "session_id", "in": "query", "required": true, "schema": { "type": "string" } },
                        { "name": "cols", "in": "query", "required": false, "schema": { "type": "integer", "minimum": 1, "maximum": 1000, "default": 120 } },
                        { "name": "rows", "in": "query", "required": false, "schema": { "type": "integer", "minimum": 1, "maximum": 500, "default": 32 } }
                    ],
                    "responses": {
                        "101": { "description": "Switching protocols: WebSocket terminal session" },
                        "400": { "description": "Missing session id or invalid WebSocket upgrade headers" },
                        "401": { "description": "Missing or expired web cookie" },
                        "403": { "description": "Bearer token, cross-origin request or missing web owner session" },
                        "404": { "description": "Unknown session or unavailable workspace" },
                        "501": { "description": "Interactive terminals are not supported on this platform" }
                    }
                }
            },
            "/web/uploads": {
                "post": {
                    "summary": "Upload one prompt image; body is raw image bytes sniffed server-side",
                    "security": [{ "webCookie": [] }],
                    "parameters": [
                        { "name": "X-Eikasia-Web", "in": "header", "required": true, "schema": { "type": "string", "enum": ["1"] } },
                        { "name": "X-Eikasia-Filename", "in": "header", "required": false, "schema": { "type": "string" } }
                    ],
                    "requestBody": {
                        "required": true,
                        "content": {
                            "image/png": { "schema": { "type": "string", "format": "binary" } },
                            "image/jpeg": { "schema": { "type": "string", "format": "binary" } },
                            "image/gif": { "schema": { "type": "string", "format": "binary" } },
                            "image/webp": { "schema": { "type": "string", "format": "binary" } }
                        }
                    },
                    "responses": {
                        "201": { "description": "Uploaded blob id and sniffed metadata", "content": { "application/json": { "schema": { "type": "object", "additionalProperties": true } } } },
                        "400": { "description": "Empty body" },
                        "401": { "description": "Missing or expired web cookie" },
                        "403": { "description": "Missing CSRF header or cross-origin request" },
                        "413": { "description": "Image exceeds images.max_image_bytes" },
                        "415": { "description": "Unsupported image format" }
                    }
                }
            },
            "/": {
                "get": {
                    "summary": "Built web client (served from the configured server.web_dir)",
                    "security": [],
                    "responses": {
                        "200": { "description": "index.html or a static asset", "content": { "text/html": {} } },
                        "404": { "description": "server.web_dir is not configured or the asset does not exist" },
                        "503": { "description": "server.web_dir is configured but unreadable" }
                    }
                }
            },
            "/stats": {
                "get": {
                    "summary": "Daemon statistics",
                    "security": secured,
                    "responses": {
                        "200": {
                            "description": "Stats document",
                            "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Stats" } } }
                        },
                        "401": { "description": "Missing or invalid token" }
                    }
                }
            },
            "/rpc": {
                "post": {
                    "summary": "One JSON-RPC request, or a batch of them",
                    "security": secured,
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "oneOf": [
                                        { "$ref": "#/components/schemas/RpcRequest" },
                                        { "$ref": "#/components/schemas/RpcBatch" }
                                    ]
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": {
                            "description": "JSON-RPC response, or one response per batch entry in request order",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "oneOf": [
                                            { "$ref": "#/components/schemas/RpcResponse" },
                                            { "$ref": "#/components/schemas/RpcResponseList" }
                                        ]
                                    }
                                }
                            }
                        },
                        "400": {
                            "description": "Malformed JSON, an empty batch, more than 128 entries, or one invalid entry (the whole batch is rejected)"
                        },
                        "401": { "description": "Missing or invalid token" }
                    }
                }
            },
            "/events": {
                "get": {
                    "summary": "Server-Sent Events stream of daemon notifications",
                    "security": secured,
                    "parameters": [
                        {
                            "name": "session_id",
                            "in": "query",
                            "required": false,
                            "description": "Repeatable or comma-separated session filter. Global notifications are always delivered.",
                            "schema": { "type": "string" }
                        },
                        {
                            "name": "all",
                            "in": "query",
                            "required": false,
                            "description": "`1` disables filtering.",
                            "schema": { "type": "string" }
                        }
                    ],
                    "responses": {
                        "200": {
                            "description": "SSE stream; each frame's data is a Notification",
                            "content": { "text/event-stream": { "schema": { "$ref": "#/components/schemas/Notification" } } }
                        },
                        "401": { "description": "Missing or invalid token" }
                    }
                }
            },
            "/share/{share_id}": {
                "get": {
                    "summary": "Self-contained share login and chat page",
                    "security": [],
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "responses": {
                        "200": { "description": "HTML page", "content": { "text/html": {} } },
                        "404": { "description": "Malformed share id" }
                    }
                }
            },
            "/share/{share_id}/login": {
                "post": {
                    "summary": "Exchange the share password for an HttpOnly cookie",
                    "security": [],
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["password"],
                                    "properties": { "password": { "type": "string" } }
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": { "description": "Cookie set", "content": { "application/json": {} } },
                        "401": { "description": "Invalid password" },
                        "429": { "description": "Too many attempts in the current window" }
                    }
                }
            },
            "/share/{share_id}/api/session": {
                "get": {
                    "summary": "Session name, status and mode for the share page",
                    "security": share_secured,
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "responses": {
                        "200": { "description": "Session summary", "content": { "application/json": {} } },
                        "401": { "description": "Missing or expired share cookie" }
                    }
                }
            },
            "/share/{share_id}/api/messages": {
                "get": {
                    "summary": "Projected user/assistant history",
                    "security": share_secured,
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } },
                        {
                            "name": "after_seq",
                            "in": "query",
                            "required": false,
                            "description": "Return events newer than this sequence (polling).",
                            "schema": { "type": "integer" }
                        }
                    ],
                    "responses": {
                        "200": { "description": "Message page", "content": { "application/json": {} } },
                        "401": { "description": "Missing or expired share cookie" }
                    }
                }
            },
            "/share/{share_id}/api/prompt": {
                "post": {
                    "summary": "Submit a guest prompt through the session's normal queue",
                    "security": share_secured,
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["text"],
                                    "properties": { "text": { "type": "string" } }
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": { "description": "Prompt started or queued", "content": { "application/json": {} } },
                        "400": { "description": "Empty prompt or full-mode session" },
                        "401": { "description": "Missing or expired share cookie" },
                        "403": { "description": "Full-mode sessions cannot be shared" }
                    }
                }
            },
            "/share/{share_id}/api/image/{blob}": {
                "get": {
                    "summary": "Image attached to a shared conversation",
                    "security": share_secured,
                    "parameters": [
                        { "name": "share_id", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "blob", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "responses": {
                        "200": { "description": "Image bytes", "content": { "image/png": {}, "image/jpeg": {}, "image/gif": {}, "image/webp": {} } },
                        "401": { "description": "Missing or expired share cookie" },
                        "404": { "description": "Unknown blob" },
                        "415": { "description": "Unsupported image format" }
                    }
                }
            }
        }
    })
}

async fn write_status(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    message: &str,
) -> Result<()> {
    write_json(writer, status, &serde_json::json!({ "error": message })).await
}

async fn write_json<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
) -> Result<()> {
    write_json_with_headers(writer, status, value, "").await
}

/// JSON plus caller-supplied headers. `extra` must use CRLF line endings.
async fn write_json_with_headers<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
    extra: &str,
) -> Result<()> {
    write_json_mime(writer, status, value, "application/json", extra).await
}

async fn write_json_mime<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
    mime: &str,
    extra: &str,
) -> Result<()> {
    let body = serde_json::to_vec(value).context("cannot encode response")?;
    let reason = status_reason(status);
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n{CORS}{extra}\r\n",
        body.len()
    );
    let mut response = head.into_bytes();
    response.extend_from_slice(&body);
    write_bytes(writer, &response).await
}

/// A JSON response that leaves the connection open for the next request.
///
/// Only the routes that are safe to serve repeatedly use this: `/rpc` carries
/// its own `Content-Length`, so a client can frame the next request immediately
/// without waiting for a close.
async fn write_json_keep_alive<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
) -> Result<()> {
    let body = serde_json::to_vec(value).context("cannot encode response")?;
    let head = keep_alive_head(status, body.len(), IDLE_TIMEOUT);
    let mut response = head.into_bytes();
    response.extend_from_slice(&body);
    write_bytes(writer, &response).await
}

/// The response head for a body the connection can reuse.
///
/// Split from the writer so the framing (exact `Content-Length`, the
/// keep-alive marker, the advertised idle window) is testable without a socket.
fn keep_alive_head(status: u16, body_len: usize, idle: Duration) -> String {
    keep_alive_head_mime(status, body_len, idle, "application/json", "")
}

/// [`keep_alive_head`] for a body with its own MIME type and extra headers.
///
/// `/api/v1` answers are `application/json` and `application/problem+json`, and
/// some carry `Location`, `Allow` or `Idempotent-Replayed`. The framing itself
/// is identical: exact length plus an explicit reuse marker.
fn keep_alive_head_mime(
    status: u16,
    body_len: usize,
    idle: Duration,
    mime: &str,
    extra: &str,
) -> String {
    format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {mime}\r\n\
         Content-Length: {body_len}\r\nConnection: keep-alive\r\nKeep-Alive: timeout={}\r\n\
         {CORS}{extra}\r\n",
        status_reason(status),
        idle.as_secs()
    )
}

/// A JSON response that leaves the connection open, with per-response headers.
async fn write_json_with_headers_keep_alive<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
    extra: &str,
) -> Result<()> {
    write_json_mime_keep_alive(writer, status, value, "application/json", extra).await
}

async fn write_json_mime_keep_alive<T: serde::Serialize>(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    value: &T,
    mime: &str,
    extra: &str,
) -> Result<()> {
    let body = serde_json::to_vec(value).context("cannot encode response")?;
    let head = keep_alive_head_mime(status, body.len(), IDLE_TIMEOUT, mime, extra);
    let mut response = head.into_bytes();
    response.extend_from_slice(&body);
    write_bytes(writer, &response).await
}

/// A bodyless response the connection can reuse (`204`, and a `304`).
async fn write_empty_keep_alive(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
) -> Result<()> {
    let head = keep_alive_head_mime(status, 0, IDLE_TIMEOUT, "application/json", "");
    write_bytes(writer, head.as_bytes()).await
}

async fn write_html(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    html: &str,
) -> Result<()> {
    let body = html.as_bytes();
    let reason = status_reason(status);
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; \
         script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:\r\n\
         X-Content-Type-Options: nosniff\r\n\r\n",
        body.len()
    );
    let mut response = head.into_bytes();
    response.extend_from_slice(body);
    write_bytes(writer, &response).await
}

async fn write_image(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    mime: &str,
    body: &[u8],
) -> Result<()> {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\
         Connection: close\r\nCache-Control: private, max-age=86400, immutable\r\n\
         X-Content-Type-Options: nosniff\r\n{CORS}\r\n",
        body.len()
    );
    let mut response = head.into_bytes();
    response.extend_from_slice(body);
    write_bytes(writer, &response).await
}

/// Sniff a small set of raster formats instead of trusting the request. The
/// blob has no stored MIME, and query parameters must not let a guest choose a
/// type such as `text/html`.
fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    crate::blob::sniff_image_mime(bytes)
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        _ => "Error",
    }
}

async fn write_empty(writer: &mut tokio::net::tcp::OwnedWriteHalf, status: u16) -> Result<()> {
    let reason = if status == 204 { "No Content" } else { "OK" };
    write_bytes(
        writer,
        format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n{CORS}\r\n"
        )
        .as_bytes(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A scratch directory whose path can hold a Unix socket. macOS `TMPDIR`
    /// lives under `/var/folders/...`, and adding a test name pushed the socket
    /// past `sun_path` (104 bytes), so the daemon failed to bind before HTTP
    /// ever started. `/tmp` is short there; elsewhere `TMPDIR` already is.
    fn socket_temp_dir(label: &str) -> PathBuf {
        let root = if cfg!(target_os = "macos") {
            PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        };
        root.join(format!(
            "eikasia-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ))
    }

    #[test]
    fn image_mime_detects_common_raster_formats_without_trusting_a_query() {
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(image_mime(&[0xFF, 0xD8, 0xFF, 0x00]), Some("image/jpeg"));
        assert_eq!(image_mime(b"GIF89a..."), Some("image/gif"));
        assert_eq!(image_mime(b"RIFF\x00\x00\x00\x00WEBP"), Some("image/webp"));
        assert_eq!(image_mime(b"BM...."), Some("image/bmp"));
        assert_eq!(image_mime(b"\x00\x00\x00\x20ftypavif"), Some("image/avif"));
        assert_eq!(image_mime(b"<html>not an image</html>"), None);
    }

    #[test]
    fn stream_lagged_is_filtered_out_of_a_session_scoped_sse_stream() {
        let filter: HashSet<String> = HashSet::from(["s1".to_string()]);
        let lagged = Notification::new("stream.lagged", json!({ "skipped": 3 }));
        // An unfiltered stream (`all=1` or no session filter) still receives
        // the lag notice so it knows to resync.
        assert!(notification_matches(&lagged, None));
        // The SSE loop writes `stream.lagged` itself, bypassing the filter, so
        // a session-scoped stream still gets its own lag notice.
        assert!(notification_matches(&lagged, Some(&filter)));

        // Normal session-scoped notifications keep filtering by session id.
        let mine = Notification::new("session.event", json!({ "session_id": "s1" }));
        let other = Notification::new("session.event", json!({ "session_id": "s2" }));
        assert!(notification_matches(&mine, Some(&filter)));
        assert!(!notification_matches(&other, Some(&filter)));
        assert!(notification_matches(&other, None));

        // Global notifications without a session stay visible to everyone.
        let global = Notification::new("config.warning", json!({ "message": "x" }));
        assert!(notification_matches(&global, Some(&filter)));
    }

    #[tokio::test]
    async fn write_event_frames_the_shared_json_bytes_as_sse() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let client =
            tokio::spawn(async move { tokio::net::TcpStream::connect(addr).await.unwrap() });
        let (server, _) = listener.accept().await.unwrap();
        let mut client = client.await.unwrap();
        let (_read, mut write) = server.into_split();

        let note = Notification::new("session.event", json!({ "session_id": "s1", "n": 1 }));
        let shared = note.shared_json().expect("encoded");
        write_event(&mut write, &note).await.unwrap();

        let mut buf = vec![0u8; shared.len() + 16];
        use tokio::io::AsyncReadExt;
        let mut got = Vec::new();
        while got.len() < shared.len() + 7 {
            let n = client.read(&mut buf).await.unwrap();
            assert!(n > 0, "stream closed early");
            got.extend_from_slice(&buf[..n]);
        }
        assert_eq!(got[..6], *b"data: ");
        assert_eq!(&got[6..6 + shared.len()], shared.as_slice());
        assert_eq!(&got[6 + shared.len()..], b"\n\n");
    }

    #[test]
    fn openapi_document_describes_every_route() {
        let doc = openapi_document();
        assert_eq!(doc["openapi"], "3.1.0");
        for path in [
            "/health",
            "/openapi.json",
            "/pair",
            "/stats",
            "/rpc",
            "/events",
            "/share/{share_id}",
            "/share/{share_id}/login",
            "/share/{share_id}/api/session",
            "/share/{share_id}/api/messages",
            "/share/{share_id}/api/prompt",
            "/share/{share_id}/api/image/{blob}",
            "/web/session",
            "/web/login",
            "/web/logout",
            "/web/config",
            "/web/terminal",
            "/web/uploads",
        ] {
            assert!(doc["paths"].get(path).is_some(), "missing {path}");
        }
        assert_eq!(
            doc["paths"]["/web/terminal"]["get"]["security"],
            json!([{ "webCookie": [] }])
        );
        // Discovery routes must stay documented: they are what a new client
        // reads before it can call anything else.
        for path in ["/api/v1/methods", "/api/v1/methods/{method}"] {
            assert!(doc["paths"].get(path).is_some(), "missing {path}");
        }
        // The unauthenticated routes must not inherit the global requirement.
        for path in [
            "/health",
            "/openapi.json",
            "/pair",
            "/share/{share_id}",
            "/share/{share_id}/login",
            "/web/session",
            "/web/login",
        ] {
            let method = if path == "/pair" || path.ends_with("/login") {
                "post"
            } else {
                "get"
            };
            assert_eq!(doc["paths"][path][method]["security"], json!([]));
        }
        assert!(doc["components"]["securitySchemes"]["bearer"].is_object());
        assert_eq!(
            doc["paths"]["/rpc"]["post"]["security"],
            json!([{ "bearer": [] }, { "eikasiaToken": [] }, { "webCookie": [] }])
        );
        assert!(doc["components"]["securitySchemes"]["webCookie"].is_object());
        assert!(!doc["components"]["securitySchemes"]["webCookie"]
            .to_string()
            .contains("Access-Control-Allow-Credentials"));
        // Every $ref must resolve, otherwise generated clients break.
        let mut refs = Vec::new();
        collect_refs(&doc, &mut refs);
        for reference in refs {
            let Some(name) = reference.strip_prefix("#/components/schemas/") else {
                panic!("unsupported $ref {reference}");
            };
            assert!(
                doc["components"]["schemas"].get(name).is_some(),
                "dangling $ref {reference}"
            );
        }
    }

    #[test]
    fn pair_errors_map_to_http_status() {
        let limited = anyhow::Error::new(crate::server::RpcError {
            code: "rate_limited".into(),
            message: "slow down".into(),
        });
        assert_eq!(pair_error(&limited).0, 429);
        let unauthorized = anyhow::Error::new(crate::server::RpcError {
            code: "unauthorized".into(),
            message: "bad code".into(),
        });
        assert_eq!(pair_error(&unauthorized).0, 401);
        assert_eq!(pair_error(&anyhow::anyhow!("database is on fire")).0, 500);
    }

    /// A keep-alive head must let a client frame the next request: exact
    /// length, an explicit reusable marker, and the idle window it may rely on.
    #[test]
    fn a_keep_alive_head_carries_an_exact_length_and_no_close() {
        let head = keep_alive_head(200, 17, Duration::from_secs(45));
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        assert!(head.contains("\r\nContent-Length: 17\r\n"), "{head}");
        assert!(head.contains("\r\nConnection: keep-alive\r\n"), "{head}");
        assert!(!head.contains("Connection: close"), "{head}");
        assert!(head.contains("\r\nKeep-Alive: timeout=45\r\n"), "{head}");
        assert!(head.ends_with("\r\n\r\n"), "head must terminate: {head}");

        // An empty body still declares zero, so framing cannot drift.
        let empty = keep_alive_head(204, 0, Duration::from_secs(30));
        assert!(empty.contains("\r\nContent-Length: 0\r\n"), "{empty}");
        assert!(empty.contains("timeout=30"), "{empty}");
    }

    /// An idle peer must not hold a connection permit: the head read gives up
    /// after the window instead of waiting forever. The client half stays open,
    /// so the elapsed time proves the timeout, not a peer close.
    #[tokio::test]
    async fn an_idle_connection_yields_no_head_after_the_window() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let client = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let (server, _) = listener.accept().await.expect("accept");
        // Held for the whole test: closing it would also end the read.
        let (_client_read, _client_write) = client.into_split();
        let (mut reader, mut writer) = server.into_split();

        let mut carry = Vec::new();
        let started = std::time::Instant::now();
        let got = read_head(
            &mut reader,
            &mut writer,
            &mut carry,
            Duration::from_millis(80),
        )
        .await
        .expect("read_head");
        assert!(got.is_none(), "an idle peer must not look like a request");
        assert!(
            started.elapsed() >= Duration::from_millis(80),
            "the idle window must actually elapse: {:?}",
            started.elapsed()
        );
    }

    fn collect_refs(value: &Value, out: &mut Vec<String>) {
        match value {
            Value::Object(map) => {
                for (key, child) in map {
                    if key == "$ref" {
                        if let Some(reference) = child.as_str() {
                            out.push(reference.to_string());
                        }
                    } else {
                        collect_refs(child, out);
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    collect_refs(item, out);
                }
            }
            _ => {}
        }
    }

    /// A REST answer reuses the connection under the same framing as `/rpc`:
    /// exact length, an explicit reuse marker, and its own headers kept.
    #[test]
    fn a_rest_keep_alive_head_frames_an_exact_length_and_keeps_its_headers() {
        let head = keep_alive_head_mime(
            200,
            27,
            Duration::from_secs(45),
            "application/json",
            "Location: /api/v1/sessions/abc\r\n",
        );
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        assert!(head.contains("\r\nContent-Length: 27\r\n"), "{head}");
        assert!(head.contains("\r\nConnection: keep-alive\r\n"), "{head}");
        assert!(!head.contains("Connection: close"), "{head}");
        assert!(head.contains("\r\nKeep-Alive: timeout=45\r\n"), "{head}");
        assert!(
            head.contains("Location: /api/v1/sessions/abc\r\n"),
            "the route's own header was dropped: {head}"
        );
        assert!(head.ends_with("\r\n\r\n"), "head must terminate: {head}");

        // A failure is a problem document, not `application/json`, but the
        // framing is identical so the client can still frame the next request.
        let problem = keep_alive_head_mime(
            401,
            0,
            Duration::from_secs(45),
            "application/problem+json",
            "Allow: GET\r\n",
        );
        assert!(
            problem.contains("Content-Type: application/problem+json"),
            "{problem}"
        );
        assert!(problem.contains("\r\nContent-Length: 0\r\n"), "{problem}");
        assert!(
            problem.contains("\r\nConnection: keep-alive\r\n"),
            "{problem}"
        );
        assert!(problem.contains("Allow: GET\r\n"), "{problem}");
    }

    /// Binary bodies keep the old behaviour: the image route closes instead of
    /// pretending the connection is reusable.
    #[tokio::test]
    async fn a_rest_connection_serves_several_requests_and_still_rejects_no_token() {
        // A real daemon on an ephemeral loopback port: this is the path that
        // decides `keep_alive`, not just the header formatter.
        let dir = socket_temp_dir("http-rest-keepalive");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        let port = {
            let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
            probe.local_addr().expect("addr").port()
        };
        let token = "rest-keepalive-token";
        let mut config = eikasia_core::Config::default();
        config.server.http = Some(format!("127.0.0.1:{port}"));
        config.server.token = Some(token.to_string());
        config.load_cwd = dir.clone();
        let socket = dir.join("eikasia.sock");
        let daemon = tokio::spawn(crate::server::run(config, socket, dir.join("data")));

        // Wait for the listener.
        let mut ready = false;
        for _ in 0..200 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_ok()
            {
                ready = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            ready,
            "the http listener never came up (daemon task finished early: {})",
            daemon.is_finished()
        );

        let request = |with_auth: bool| {
            let auth = if with_auth {
                format!("Authorization: Bearer {token}\r\n")
            } else {
                String::new()
            };
            format!(
                "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Connection: keep-alive\r\n\r\n"
            )
        };

        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect");
        // Two requests, one connection.
        for round in 0..2 {
            stream
                .write_all(request(true).as_bytes())
                .await
                .expect("write request");
            stream.flush().await.expect("flush");
            let (status, head, body) = read_http_response(&mut stream).await;
            assert_eq!(status, 200, "round {round}: {head}");
            let lower = head.to_ascii_lowercase();
            assert!(
                lower.contains("connection: keep-alive"),
                "round {round}: {head}"
            );
            assert!(
                !lower.contains("connection: close"),
                "round {round}: {head}"
            );
            let declared: usize = lower
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse().ok())
                .expect("a declared length");
            assert_eq!(declared, body.len(), "round {round}: {head}{body}");
            assert!(body.contains("\"ok\":true"), "round {round}: {body}");
        }

        // The same connection still refuses a request without the token.
        stream
            .write_all(request(false).as_bytes())
            .await
            .expect("write unauthenticated request");
        stream.flush().await.expect("flush");
        let (status, head, _) = read_http_response(&mut stream).await;
        assert_eq!(status, 401, "{head}");

        daemon.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Read one HTTP response off a live socket.
    async fn read_http_response(stream: &mut tokio::net::TcpStream) -> (u16, String, String) {
        let mut buf = Vec::new();
        let header_end = loop {
            let mut chunk = [0u8; 1024];
            let n = stream.read(&mut chunk).await.expect("read headers");
            assert!(n > 0, "connection closed before the headers");
            buf.extend_from_slice(&chunk[..n]);
            if let Some(end) = header_end(&buf) {
                break end;
            }
        };
        let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
        let status: u16 = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .expect("status line");
        let length: usize = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:"))
            .and_then(|value| value.trim().parse().ok())
            .unwrap_or(0);
        while buf.len() < header_end + length {
            let mut chunk = [0u8; 1024];
            let n = stream.read(&mut chunk).await.expect("read body");
            assert!(n > 0, "connection closed inside the body");
            buf.extend_from_slice(&chunk[..n]);
        }
        let body = String::from_utf8_lossy(&buf[header_end..header_end + length]).to_string();
        (status, head, body)
    }

    /// Byte-exact response reader: gzip bodies need raw bytes, not lossy text.
    async fn read_http_response_bytes(
        stream: &mut tokio::net::TcpStream,
    ) -> (u16, String, Vec<u8>) {
        read_http_response_bytes_inner(stream, true).await
    }

    /// Headers plus any bytes buffered with them; never waits for a body, so a
    /// HEAD response can be asserted to carry no body bytes.
    async fn read_http_response_head(stream: &mut tokio::net::TcpStream) -> (u16, String, Vec<u8>) {
        read_http_response_bytes_inner(stream, false).await
    }

    async fn read_http_response_bytes_inner(
        stream: &mut tokio::net::TcpStream,
        expect_body: bool,
    ) -> (u16, String, Vec<u8>) {
        let mut buf = Vec::new();
        let header_end = loop {
            let mut chunk = [0u8; 1024];
            let n = stream.read(&mut chunk).await.expect("read headers");
            assert!(n > 0, "connection closed before the headers");
            buf.extend_from_slice(&chunk[..n]);
            if let Some(end) = header_end(&buf) {
                break end;
            }
        };
        let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
        let status: u16 = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .expect("status line");
        let length: usize = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:"))
            .and_then(|value| value.trim().parse().ok())
            .unwrap_or(0);
        if !expect_body {
            let mut extra = buf[header_end..].to_vec();
            let mut probe = [0u8; 64];
            if let Ok(Ok(n)) =
                tokio::time::timeout(Duration::from_millis(100), stream.read(&mut probe)).await
            {
                extra.extend_from_slice(&probe[..n]);
            }
            return (status, head, extra);
        }
        while buf.len() < header_end + length {
            let mut chunk = [0u8; 1024];
            let n = stream.read(&mut chunk).await.expect("read body");
            assert!(n > 0, "connection closed inside the body");
            buf.extend_from_slice(&chunk[..n]);
        }
        (status, head, buf[header_end..header_end + length].to_vec())
    }

    #[tokio::test]
    async fn the_image_writer_still_closes_the_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let client = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let (server, _) = listener.accept().await.expect("accept");
        let (_, mut writer) = server.into_split();
        write_image(&mut writer, "image/png", b"png-bytes")
            .await
            .expect("write_image");
        // The writer does not close on its own; the route relies on the caller
        // dropping the connection after a `Connection: close` body.
        drop(writer);

        let (mut reader, _) = client.into_split();
        let mut buf = Vec::new();
        reader
            .read_to_end(&mut buf)
            .await
            .expect("read the image response");
        let text = String::from_utf8_lossy(&buf);
        assert!(text.contains("\r\nContent-Length: 9\r\n"), "{text}");
        assert!(text.contains("Connection: close"), "{text}");
        assert!(!text.contains("keep-alive"), "{text}");
    }

    /// The first byte gets its own short deadline; only a proven peer gets the
    /// long idle window. Sharing one constant is what let 128 silent sockets
    /// hold every permit for 45 seconds.
    #[test]
    fn a_newborn_connection_waits_for_the_first_byte_not_the_idle_window() {
        assert_eq!(FIRST_BYTE_TIMEOUT, Duration::from_secs(5));
        assert_eq!(IDLE_TIMEOUT, Duration::from_secs(45));
        assert!(
            FIRST_BYTE_TIMEOUT < IDLE_TIMEOUT,
            "the first-byte window must be the shorter one"
        );

        let first = Duration::from_secs(5);
        let idle = Duration::from_secs(45);
        assert_eq!(
            first_request_wait(0, first, idle),
            Duration::from_secs(5),
            "a connection that has served nothing gets the first-byte window"
        );
        assert_eq!(
            first_request_wait(1, first, idle),
            Duration::from_secs(45),
            "a reused connection gets the idle window"
        );
        assert_eq!(first_request_wait(3, first, idle), idle);
    }

    /// A silent peer is dropped after the short window, and the permit it held
    /// becomes available again at once — otherwise a refresh loop starves every
    /// real client without presenting a token.
    #[tokio::test]
    async fn a_silent_connection_is_dropped_and_its_permit_returns() {
        let permits = Arc::new(Semaphore::new(1));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");

        let held = Arc::clone(&permits);
        let silent = tokio::spawn(async move {
            let permit = Arc::clone(&held).acquire_owned().await.expect("permit");
            let client = tokio::net::TcpStream::connect(addr).await.expect("connect");
            let (server, _) = listener.accept().await.expect("accept");
            // The client writes nothing and stays open: only the timeout ends it.
            let (_client_read, _client_write) = client.into_split();
            let (mut reader, mut writer) = server.into_split();
            let mut carry = Vec::new();
            let started = std::time::Instant::now();
            let got = read_head(
                &mut reader,
                &mut writer,
                &mut carry,
                Duration::from_millis(120),
            )
            .await
            .expect("read_head");
            drop(permit);
            (got, started.elapsed())
        });

        let (got, elapsed) = silent.await.expect("silent task");
        assert!(got.is_none(), "a silent peer must not look like a request");
        assert!(
            elapsed >= Duration::from_millis(120),
            "the window must actually elapse: {elapsed:?}"
        );
        // The permit is back: a second connection acquires it immediately.
        let again = tokio::time::timeout(
            Duration::from_millis(200),
            Arc::clone(&permits).acquire_owned(),
        )
        .await
        .expect("the permit must be free again")
        .expect("semaphore open");
        drop(again);
    }

    /// Both framings at once is refused, and a chunked body outside the PCM
    /// upload is refused too, never silently treated as empty.
    #[test]
    fn framing_conflicts_and_stray_chunked_bodies_are_refused() {
        assert_eq!(
            framing_violation(true, true, true),
            Some("both Content-Length and Transfer-Encoding were sent"),
            "CL+TE is refused even on the chunked reader"
        );
        assert_eq!(
            framing_violation(true, true, false),
            Some("both Content-Length and Transfer-Encoding were sent")
        );
        assert_eq!(
            framing_violation(false, true, false),
            Some("a chunked body is only accepted on /asr/<id>/pcm"),
            "a chunked body outside /asr is refused"
        );
        assert_eq!(
            framing_violation(false, true, true),
            None,
            "the PCM upload streams it"
        );
        assert_eq!(
            framing_violation(true, false, false),
            None,
            "a plain length is fine"
        );
        assert_eq!(
            framing_violation(false, false, false),
            None,
            "no body is fine"
        );
    }

    /// The refusal reaches the wire as a 400 that cannot be reused.
    #[tokio::test]
    async fn a_framing_refusal_is_a_400_that_closes_the_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let mut client = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let (server, _) = listener.accept().await.expect("accept");
        let (_, mut writer) = server.into_split();
        let reason = framing_violation(true, true, false).expect("a violation");
        write_json(&mut writer, 400, &serde_json::json!({ "error": reason }))
            .await
            .expect("write");
        drop(writer);

        let (status, head, body) = read_http_response(&mut client).await;
        assert_eq!(status, 400);
        assert!(head.contains("Connection: close"), "{head}");
        assert!(!head.contains("keep-alive"), "{head}");
        assert!(
            body.contains("both Content-Length and Transfer-Encoding"),
            "{body}"
        );
    }

    /// A request that arrives inside the idle window is served, not dropped:
    /// only a peer that stays silent for the whole window loses the connection.
    #[tokio::test]
    async fn a_request_inside_the_idle_window_keeps_the_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let mut client = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let (server, _) = listener.accept().await.expect("accept");
        let (mut reader, mut writer) = server.into_split();

        let sender = tokio::spawn(async move {
            // Well inside the 300 ms window below, so only a correct idle wait
            // reads this request.
            tokio::time::sleep(Duration::from_millis(60)).await;
            client
                .write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .expect("write");
            client.flush().await.expect("flush");
            tokio::time::sleep(Duration::from_millis(200)).await;
        });

        let mut carry = Vec::new();
        let started = std::time::Instant::now();
        let got = read_head(
            &mut reader,
            &mut writer,
            &mut carry,
            Duration::from_millis(300),
        )
        .await
        .expect("read_head");
        let elapsed = started.elapsed();
        let (head, _) = got.expect("a request inside the window must be read");
        assert!(head.starts_with("GET /health HTTP/1.1"), "{head}");
        assert!(
            elapsed >= Duration::from_millis(60),
            "the wait must reach the request: {elapsed:?}"
        );
        assert!(
            elapsed < Duration::from_millis(300),
            "the idle window must not expire first: {elapsed:?}"
        );
        sender.await.expect("sender");
    }

    /// The framing refusals reach the wire through the real header parser:
    /// CL+TE is a 400 that closes, and so is a chunked body outside `/asr`.
    #[tokio::test]
    async fn framing_refusals_reach_the_wire_as_a_closed_400() {
        let dir = socket_temp_dir("http-framing");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        let port = {
            let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
            probe.local_addr().expect("addr").port()
        };
        let mut config = eikasia_core::Config::default();
        config.server.http = Some(format!("127.0.0.1:{port}"));
        config.server.token = Some("framing-token".to_string());
        config.load_cwd = dir.clone();
        let socket = dir.join("eikasia.sock");
        let daemon = tokio::spawn(crate::server::run(config, socket, dir.join("data")));

        let mut ready = false;
        for _ in 0..200 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_ok()
            {
                ready = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(ready, "the http listener never came up");

        // No token: a framing refusal happens before auth, and must not be
        // mistaken for an unauthenticated 401.
        for (label, request) in [
            (
                "CL+TE",
                "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5\r\n\
                 Transfer-Encoding: chunked\r\n\r\n",
            ),
            (
                "chunked outside /asr",
                "POST /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\
                 Transfer-Encoding: chunked\r\n\r\n",
            ),
        ] {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("connect");
            stream
                .write_all(request.as_bytes())
                .await
                .expect("write request");
            stream.flush().await.expect("flush");
            let (status, head, body) = read_http_response(&mut stream).await;
            assert_eq!(status, 400, "{label}: {head}");
            assert!(head.contains("Connection: close"), "{label}: {head}");
            assert!(!head.contains("keep-alive"), "{label}: {head}");
            assert!(
                body.contains("Transfer-Encoding") || body.contains("chunked"),
                "{label}: {body}"
            );
        }

        daemon.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn send_http(port: u16, request: &str) -> (u16, String, String) {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect");
        stream
            .write_all(request.as_bytes())
            .await
            .expect("write request");
        stream.flush().await.expect("flush");
        read_http_response(&mut stream).await
    }

    fn brotli_decode(bytes: &[u8]) -> Vec<u8> {
        let mut input: &[u8] = bytes;
        let mut out = Vec::new();
        brotli::BrotliDecompress(&mut input, &mut out).expect("brotli body decodes");
        out
    }

    struct WebTestDaemon {
        dir: PathBuf,
        port: u16,
        task: tokio::task::JoinHandle<Result<()>>,
        token: String,
        password: String,
    }

    impl Drop for WebTestDaemon {
        fn drop(&mut self) {
            self.task.abort();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    async fn start_web_daemon(label: &str) -> WebTestDaemon {
        let dir = socket_temp_dir(label);
        let _ = std::fs::remove_dir_all(&dir);
        let web_dir = dir.join("web");
        std::fs::create_dir_all(web_dir.join("assets")).expect("web dir");
        std::fs::write(
            web_dir.join("index.html"),
            b"<!doctype html><title>eikasia test</title><script type=\"module\" src=\"./assets/app-abc123.js\"></script>",
        )
        .expect("index");
        std::fs::write(
            web_dir.join("assets/app-abc123.js"),
            b"console.log('eikasia')",
        )
        .expect("asset");
        // A wasm module is compressible; a PNG is already compressed and must
        // stay identity regardless of Accept-Encoding.
        std::fs::write(
            web_dir.join("assets/module-abc123.wasm"),
            b"\0asm\x01\0\0\0eikasia wasm module with repeated text \
              eikasia wasm module with repeated text eikasia wasm module",
        )
        .expect("wasm");
        std::fs::write(
            web_dir.join("assets/pic-abc123.png"),
            b"\x89PNG\r\n\x1a\nnot really a png but an opaque binary blob",
        )
        .expect("png");
        std::fs::write(dir.join("secret.txt"), b"top secret").expect("secret");
        let port = {
            let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
            probe.local_addr().expect("addr").port()
        };
        let token = "web-test-bearer-token".to_string();
        let password = "independent-web-password".to_string();
        let mut config = eikasia_core::Config::default();
        config.server.http = Some(format!("127.0.0.1:{port}"));
        config.server.token = Some(token.clone());
        config.server.web_password = Some(password.clone());
        config.server.web_dir = Some(web_dir.to_string_lossy().into_owned());
        config.server.public_url = Some("https://eikasia.example.test".to_string());
        config.load_cwd = dir.clone();
        let data_dir = dir.join("data");
        let socket = dir.join("eikasia.sock");
        let task = tokio::spawn(crate::server::run(config, socket, data_dir));
        let mut ready = false;
        for _ in 0..200 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_ok()
            {
                ready = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(ready, "the web test listener never came up");
        WebTestDaemon {
            dir,
            port,
            task,
            token,
            password,
        }
    }

    fn login_request(password: &str, origin: &str) -> String {
        let body = json!({ "password": password }).to_string();
        format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: {origin}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{body}",
            0,
            body.len()
        )
    }

    async fn login_cookie(daemon: &WebTestDaemon) -> String {
        let body = json!({ "password": daemon.password }).to_string();
        let request = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Origin: https://eikasia.example.test\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            daemon.port,
            body.len()
        );
        let (status, head, _) = send_http(daemon.port, &request).await;
        assert_eq!(status, 200, "{head}");
        let cookie = head
            .lines()
            .find_map(|line| line.strip_prefix("Set-Cookie: "))
            .expect("login set-cookie")
            .split(';')
            .next()
            .expect("cookie pair")
            .to_string();
        assert!(cookie.starts_with("eikasia_web_session="), "{cookie}");
        cookie
    }

    #[tokio::test]
    async fn web_login_cookie_csrf_logout_and_bearer_flow() {
        let daemon = start_web_daemon("web-auth").await;
        let unauth = format!(
            "GET /web/session HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &unauth).await;
        assert_eq!(status, 200);
        assert!(body.contains("\"authenticated\":false"), "{body}");

        // Wrong Content-Type is refused before any password check.
        let wrong_type = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Content-Type: application/x-www-form-urlencoded\r\nContent-Length: 4\r\n\
             Connection: close\r\n\r\npw=x",
            daemon.port
        );
        let (status, _, _) = send_http(daemon.port, &wrong_type).await;
        assert_eq!(status, 415);

        // Cross-origin login is refused.
        let cross = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://evil.example\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            daemon.port,
            json!({"password": daemon.password}).to_string().len(),
            json!({"password": daemon.password})
        );
        let (status, _, _) = send_http(daemon.port, &cross).await;
        assert_eq!(status, 403);

        // Wrong password.
        let bad_body = json!({ "password": "wrong" }).to_string();
        let bad = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{bad_body}",
            daemon.port,
            bad_body.len()
        );
        let (status, _, _) = send_http(daemon.port, &bad).await;
        assert_eq!(status, 401);

        // Successful login sets an HttpOnly, SameSite=Lax, Secure cookie because
        // public_url is https.
        let body = json!({ "password": daemon.password }).to_string();
        let login = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://eikasia.example.test\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            daemon.port,
            body.len()
        );
        let (status, head, _) = send_http(daemon.port, &login).await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("HttpOnly"), "{head}");
        assert!(head.contains("SameSite=Lax"), "{head}");
        assert!(head.contains("Secure"), "{head}");
        let cookie = head
            .lines()
            .find_map(|line| line.strip_prefix("Set-Cookie: "))
            .expect("set-cookie")
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let authed_session = format!(
            "GET /web/session HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Connection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &authed_session).await;
        assert_eq!(status, 200);
        assert!(body.contains("\"authenticated\":true"), "{body}");

        let config_req = format!(
            "GET /web/config HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Connection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &config_req).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"max_prompt_images\""), "{body}");

        // Cookie mutations need the CSRF header.
        let rpc_body = json!({"id":1,"method":"hello","params":{}}).to_string();
        let no_csrf = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{rpc_body}",
            daemon.port,
            rpc_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &no_csrf).await;
        assert_eq!(status, 403, "{body}");
        assert!(body.contains("csrf_required"), "{body}");

        // Wrong Origin with CSRF is refused.
        let bad_origin = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://evil.example\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{rpc_body}",
            daemon.port,
            rpc_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &bad_origin).await;
        assert_eq!(status, 403, "{body}");
        assert!(body.contains("bad_origin"), "{body}");

        // Good cookie + CSRF + Origin works.
        let good_rpc = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{rpc_body}",
            daemon.port,
            rpc_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &good_rpc).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"protocol\""), "{body}");

        // Bearer tokens are not subject to CSRF.
        let bearer = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{rpc_body}",
            daemon.port,
            daemon.token,
            rpc_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &bearer).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"protocol\""), "{body}");

        // Logout needs the CSRF header and clears both the row and the cookie.
        let logout = format!(
            "POST /web/logout HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             X-Eikasia-Web: 1\r\nOrigin: https://eikasia.example.test\r\nContent-Length: 0\r\n\
             Connection: close\r\n\r\n",
            daemon.port
        );
        let (status, head, _) = send_http(daemon.port, &logout).await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Max-Age=0"), "{head}");

        let reuse = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             X-Eikasia-Web: 1\r\nOrigin: https://eikasia.example.test\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{rpc_body}",
            daemon.port,
            rpc_body.len()
        );
        let (status, _, _) = send_http(daemon.port, &reuse).await;
        assert_eq!(status, 401);

        let _ = login_request("x", "https://eikasia.example.test");
    }

    #[tokio::test]
    async fn web_login_rate_limit_survives_a_correct_password_until_the_window() {
        let daemon = start_web_daemon("web-rate").await;
        let body = json!({ "password": "not-it" }).to_string();
        let request = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            daemon.port,
            body.len()
        );
        for attempt in 0..10 {
            let (status, _, _) = send_http(daemon.port, &request).await;
            assert_eq!(status, 401, "attempt {attempt}");
        }
        let body = json!({ "password": daemon.password }).to_string();
        let request = format!(
            "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            daemon.port,
            body.len()
        );
        let (status, head, _) = send_http(daemon.port, &request).await;
        assert_eq!(status, 429, "{head}");
        assert!(head.contains("Retry-After: 60"), "{head}");
    }

    #[tokio::test]
    async fn web_cookie_is_an_owner_origin_without_weakening_bearer_remote() {
        let daemon = start_web_daemon("web-owner").await;
        let cookie = login_cookie(&daemon).await;
        let rpc = |method: &str, params: Value| {
            let body = json!({"id":1,"method":method,"params":params}).to_string();
            format!(
                "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
                 Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
                 Content-Type: application/json\r\nContent-Length: {}\r\n\
                 Connection: close\r\n\r\n{body}",
                daemon.port,
                body.len()
            )
        };
        let bearer_rpc = |method: &str, params: Value| {
            let body = json!({"id":1,"method":method,"params":params}).to_string();
            format!(
                "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
                 Content-Type: application/json\r\nContent-Length: {}\r\n\
                 Connection: close\r\n\r\n{body}",
                daemon.port,
                daemon.token,
                body.len()
            )
        };

        // Owner-only methods are available to the web owner.
        let (status, _, body) =
            send_http(daemon.port, &rpc("pair.create", json!({"name":"web"}))).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"code\""), "{body}");
        // ...but not to a bearer remote token.
        let (status, _, body) = send_http(
            daemon.port,
            &bearer_rpc("pair.create", json!({"name":"remote"})),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"forbidden\""), "{body}");

        // Remote cwd fencing does not restrict web owner session creation; use
        // a directory outside the daemon workspace.
        let outside = daemon.dir.parent().unwrap().to_path_buf();
        let outside_str = outside.to_string_lossy().to_string();
        let (status, _, body) = send_http(
            daemon.port,
            &rpc(
                "session.create",
                json!({"name":"web owner", "cwd": outside_str}),
            ),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        let created: Value = serde_json::from_str(&body).unwrap();
        let session_id = created["result"]["session"]["id"]
            .as_str()
            .expect("session id")
            .to_string();

        // Web owner can enable full mode.
        let (status, _, body) = send_http(
            daemon.port,
            &rpc(
                "session.mode",
                json!({"session_id": session_id, "mode": "full"}),
            ),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert!(!body.contains("\"error\""), "{body}");

        // shell.run is owner-only.
        let (status, _, body) = send_http(
            daemon.port,
            &rpc(
                "shell.run",
                json!({"session_id": session_id, "command": "printf web-shell-ok"}),
            ),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("web-shell-ok"), "{body}");
        let (status, _, body) = send_http(
            daemon.port,
            &bearer_rpc(
                "shell.run",
                json!({"session_id": session_id, "command": "printf nope"}),
            ),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"forbidden\""), "{body}");

        // fs.browse lists directories outside the daemon workspace.
        let (status, _, body) =
            send_http(daemon.port, &rpc("fs.browse", json!({"path": "/"}))).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"entries\""), "{body}");
        assert!(body.contains("\"places\""), "{body}");

        // share.create works for the web owner.
        let (status, _, body) = send_http(
            daemon.port,
            &rpc("share.create", json!({"session_id": session_id})),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"url\""), "{body}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn web_terminal_requires_owner_cookie_and_bridges_a_pty() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::connect_async;
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::http::HeaderValue;
        use tokio_tungstenite::tungstenite::Message;

        let daemon = start_web_daemon("web-terminal").await;
        let cookie = login_cookie(&daemon).await;

        let create = json!({
            "id": 1,
            "method": "session.create",
            "params": { "cwd": daemon.dir.to_string_lossy() },
        })
        .to_string();
        let request = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n{create}",
            daemon.port,
            create.len()
        );
        let (status, _, body) = send_http(daemon.port, &request).await;
        assert_eq!(status, 200, "{body}");
        let created: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            created["result"]["session"]["cwd"],
            json!(daemon.dir.to_string_lossy()),
            "{created}"
        );
        let session_id = created["result"]["session"]["id"]
            .as_str()
            .expect("session id")
            .to_string();
        let terminal_path = format!("/web/terminal?session_id={session_id}&cols=80&rows=24");

        // No cookie: unauthenticated. A full bearer token is not the owner web
        // origin, so it is refused too (same policy as shell.run).
        let unauth = format!(
            "GET {terminal_path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Connection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Connection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, _) = send_http(daemon.port, &unauth).await;
        assert_eq!(status, 401);
        let bearer = format!(
            "GET {terminal_path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Authorization: Bearer {}\r\nConnection: close\r\n\r\n",
            daemon.port, daemon.token
        );
        let (status, _, body) = send_http(daemon.port, &bearer).await;
        assert_eq!(status, 403, "{body}");

        // A cookie from another origin cannot drive the terminal WebSocket.
        let cross = format!(
            "GET {terminal_path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &cross).await;
        assert_eq!(status, 403, "{body}");
        assert!(body.contains("bad_origin"), "{body}");

        // Unknown session is rejected before upgrading.
        let missing = format!(
            "GET /web/terminal?session_id=missing-session HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Cookie: {cookie}\r\nOrigin: https://eikasia.example.test\r\n\
             Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &missing).await;
        assert_eq!(status, 404, "{body}");

        // Missing session id and a non-upgrade GET are refused.
        let no_session = format!(
            "GET /web/terminal HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nConnection: Upgrade\r\n\
             Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &no_session).await;
        assert_eq!(status, 400, "{body}");
        assert!(body.contains("session_id_required"), "{body}");
        let plain_get = format!(
            "GET {terminal_path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nConnection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &plain_get).await;
        assert_eq!(status, 400, "{body}");
        assert!(body.contains("bad_websocket"), "{body}");

        let url = format!("ws://127.0.0.1:{}{terminal_path}", daemon.port);
        let mut request = url.as_str().into_client_request().expect("ws request");
        request.headers_mut().insert(
            "Cookie",
            HeaderValue::from_str(&cookie).expect("cookie header"),
        );
        request.headers_mut().insert(
            "Origin",
            HeaderValue::from_static("https://eikasia.example.test"),
        );
        let (mut ws, _) = tokio::time::timeout(Duration::from_secs(5), connect_async(request))
            .await
            .expect("websocket handshake timed out")
            .expect("websocket handshake");

        let ready = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("ready frame timed out")
            .expect("websocket closed before ready")
            .expect("websocket frame");
        let Message::Text(ready) = ready else {
            panic!("expected a text ready frame, got {ready:?}");
        };
        assert!(ready.contains("\"type\":\"ready\""), "{ready}");

        // Resize before running a command, then check both the new geometry
        // and the terminal environment the PTY was started with.
        ws.send(Message::text(
            json!({"type": "resize", "cols": 100, "rows": 30}).to_string(),
        ))
        .await
        .expect("send resize");
        ws.send(Message::text(
            json!({"type": "input", "data": "stty size; echo WEB_TERM_$TERM\r"}).to_string(),
        ))
        .await
        .expect("send input");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let mut output = Vec::new();
        loop {
            let frame = match tokio::time::timeout_at(deadline, ws.next()).await {
                Ok(Some(Ok(frame))) => frame,
                other => panic!(
                    "terminal output ended before the check: {other:?}; output={:?}",
                    String::from_utf8_lossy(&output)
                ),
            };
            match frame {
                Message::Binary(bytes) => {
                    output.extend_from_slice(&bytes);
                    let text = String::from_utf8_lossy(&output);
                    if text.contains("30 100") && text.contains("WEB_TERM_xterm-256color") {
                        break;
                    }
                }
                Message::Text(text) if text.contains("\"type\":\"exit\"") => {
                    panic!("shell exited before the check: {text}");
                }
                Message::Ping(_) | Message::Pong(_) | Message::Text(_) => {}
                other => panic!("unexpected websocket frame: {other:?}"),
            }
        }

        ws.send(Message::text(
            json!({"type": "input", "data": "exit\r"}).to_string(),
        ))
        .await
        .expect("send exit");
        loop {
            let frame = tokio::time::timeout_at(deadline, ws.next())
                .await
                .expect("exit frame timed out")
                .expect("websocket closed before exit status")
                .expect("websocket frame");
            match frame {
                Message::Text(text) if text.contains("\"type\":\"exit\"") => {
                    let exit: Value = serde_json::from_str(&text).unwrap();
                    assert_eq!(exit["code"], 0);
                    break;
                }
                Message::Binary(_) | Message::Text(_) | Message::Ping(_) | Message::Pong(_) => {}
                Message::Close(_) => panic!("closed before reporting the exit status"),
                other => panic!("unexpected websocket frame: {other:?}"),
            }
        }

        // Disconnecting mid-command cleans up the PTY shell. `exec` keeps the
        // shell pid so the test can check that the process disappears.
        let mut request = url.as_str().into_client_request().expect("ws request");
        request.headers_mut().insert(
            "Cookie",
            HeaderValue::from_str(&cookie).expect("cookie header"),
        );
        request.headers_mut().insert(
            "Origin",
            HeaderValue::from_static("https://eikasia.example.test"),
        );
        let (mut ws, _) = tokio::time::timeout(Duration::from_secs(5), connect_async(request))
            .await
            .expect("websocket handshake timed out")
            .expect("websocket handshake");
        let ready = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("ready frame timed out")
            .expect("websocket closed before ready")
            .expect("websocket frame");
        assert!(
            matches!(&ready, Message::Text(text) if text.contains("\"type\":\"ready\"")),
            "{ready:?}"
        );
        #[cfg(unix)]
        {
            let pid_path = daemon.dir.join("terminal.pid");
            ws.send(Message::text(
                json!({
                    "type": "input",
                    "data": format!("echo $$ > '{}'; exec sleep 5\r", pid_path.display()),
                })
                .to_string(),
            ))
            .await
            .expect("send long command");
            let mut pid = None;
            for _ in 0..100 {
                if let Ok(text) = std::fs::read_to_string(&pid_path) {
                    if let Ok(parsed) = text.trim().parse::<libc::pid_t>() {
                        if parsed > 1 {
                            pid = Some(parsed);
                            break;
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let pid = pid.expect("shell pid file");
            let mut gone = false;
            for _ in 0..100 {
                if unsafe { libc::kill(pid, 0) } != 0 {
                    gone = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            assert!(gone, "shell process {pid} survived terminal disconnect");
        }
    }

    #[cfg(not(unix))]
    #[tokio::test]
    async fn web_terminal_reports_unsupported_without_a_unix_pty() {
        let daemon = start_web_daemon("web-terminal-unsupported").await;
        let cookie = login_cookie(&daemon).await;
        let request = format!(
            "GET /web/terminal HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nConnection: close\r\n\r\n",
            daemon.port
        );
        let (status, _, body) = send_http(daemon.port, &request).await;
        assert_eq!(status, 501, "{body}");
        assert!(body.contains("unsupported"), "{body}");
    }

    #[tokio::test]
    async fn web_uploads_sniff_and_reject_non_images_and_remote_blob_prompts() {
        let daemon = start_web_daemon("web-upload").await;
        let cookie = login_cookie(&daemon).await;
        let upload = |bytes: &[u8], mime: &str| {
            let mut head = format!(
                "POST /web/uploads HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
                 X-Eikasia-Web: 1\r\nOrigin: https://eikasia.example.test\r\n\
                 Content-Type: {mime}\r\nX-Eikasia-Filename: pic.png\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n",
                daemon.port,
                bytes.len()
            )
            .into_bytes();
            head.extend_from_slice(bytes);
            head
        };
        let send_raw = |bytes: Vec<u8>| async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
                .await
                .expect("connect");
            stream.write_all(&bytes).await.expect("write");
            stream.flush().await.expect("flush");
            read_http_response(&mut stream).await
        };

        // Not an image: refused even with a PNG Content-Type.
        let (status, _, body) = send_raw(upload(b"<html>nope</html>", "image/png")).await;
        assert_eq!(status, 415, "{body}");

        // Valid PNG magic is accepted and returned as a content-addressed blob.
        let png = b"\x89PNG\r\n\x1a\nweb-upload-test";
        let (status, _, body) = send_raw(upload(png, "image/png")).await;
        assert_eq!(status, 201, "{body}");
        let upload: Value = serde_json::from_str(&body).unwrap();
        let blob = upload["blob"].as_str().expect("blob id").to_string();
        assert_eq!(upload["mime"], "image/png");
        assert_eq!(upload["name"], "pic.png");

        // Remote bearer cannot reference an upload blob as prompt input.
        let session_body = json!({"id":1,"method":"session.create","params":{"cwd": daemon.dir.to_string_lossy()}}).to_string();
        let bearer = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{session_body}",
            daemon.port,
            daemon.token,
            session_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &bearer).await;
        assert_eq!(status, 200, "{body}");
        let session_id = serde_json::from_str::<Value>(&body).unwrap()["result"]["session"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let prompt = json!({"id":2,"method":"prompt.submit","params":{
            "session_id": session_id, "text":"look", "images":[format!("blob:{blob}")]
        }})
        .to_string();
        let bearer_prompt = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{prompt}",
            daemon.port,
            daemon.token,
            prompt.len()
        );
        let (status, _, body) = send_http(daemon.port, &bearer_prompt).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"forbidden\""), "{body}");

        // A web cookie may reference the blob; for this provider-less daemon
        // the turn may fail afterwards, but validation itself must not reject it.
        let web_prompt = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{prompt}",
            daemon.port,
            prompt.len()
        );
        let (status, _, body) = send_http(daemon.port, &web_prompt).await;
        assert_eq!(status, 200, "{body}");
        assert!(!body.contains("web upload blobs can only"), "{body}");
    }

    #[tokio::test]
    async fn web_static_serving_has_security_headers_spa_fallback_and_traversal_guard() {
        let daemon = start_web_daemon("web-static").await;
        let req = |path: &str, accept: &str| {
            format!(
                "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: {accept}\r\n\
                 Connection: close\r\n\r\n",
                daemon.port
            )
        };
        // index with SPA CSP and no-cache.
        let (status, head, body) = send_http(daemon.port, &req("/", "text/html")).await;
        assert_eq!(status, 200, "{head}");
        assert!(body.contains("eikasia test"), "{body}");
        assert!(head.contains("Content-Security-Policy:"), "{head}");
        assert!(head.contains("X-Frame-Options: DENY"), "{head}");
        assert!(head.contains("X-Content-Type-Options: nosniff"), "{head}");
        assert!(head.contains("Cache-Control: no-cache"), "{head}");

        // hashed asset is immutable and typed.
        let (status, head, body) =
            send_http(daemon.port, &req("/assets/app-abc123.js", "*/*")).await;
        assert_eq!(status, 200, "{head}");
        assert!(body.contains("console.log"), "{body}");
        assert!(head.contains("text/javascript"), "{head}");
        assert!(head.contains("immutable"), "{head}");

        // unknown extension-less route falls back to index.html.
        let (status, head, body) = send_http(daemon.port, &req("/session/abc", "text/html")).await;
        assert_eq!(status, 200, "{head}");
        assert!(body.contains("eikasia test"), "{body}");

        // A missing asset with an extension is a real 404 even when the
        // browser asks for HTML; it must not be replaced by the SPA shell.
        let (status, head, body) =
            send_http(daemon.port, &req("/assets/missing.js", "text/html")).await;
        assert_eq!(status, 404, "{head}");
        assert!(!body.contains("eikasia test"), "{body}");

        // API paths are never swallowed by the SPA fallback.
        let (status, _, _) = send_http(daemon.port, &req("/api/v1/unknown", "*/*")).await;
        assert_eq!(status, 401);
        let (status, _, _) = send_http(daemon.port, &req("/web/nope", "*/*")).await;
        assert_eq!(status, 401);

        // traversal attempts are refused.
        for path in [
            "/%2e%2e/secret.txt",
            "/..%2fsecret.txt",
            "/assets/%2e%2e/%2e%2e/secret.txt",
        ] {
            let (status, _, body) = send_http(daemon.port, &req(path, "*/*")).await;
            assert_eq!(status, 404, "{path}: {body}");
            assert!(!body.contains("top secret"), "{path}: {body}");
        }

        // symlink escape is refused.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                daemon.dir.join("secret.txt"),
                daemon.dir.join("web").join("leak.txt"),
            )
            .expect("symlink");
            let (status, _, body) = send_http(daemon.port, &req("/leak.txt", "*/*")).await;
            assert_eq!(status, 404, "{body}");
            assert!(!body.contains("top secret"), "{body}");
        }
    }

    #[tokio::test]
    async fn web_static_supports_gzip_etag_304_and_head() {
        let daemon = start_web_daemon("web-gzip").await;
        let raw = |method: &str, path: &str, extra: &str| {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: */*\r\n\
                 Connection: close\r\n{extra}\r\n",
                daemon.port
            )
        };

        // Plain request: no Content-Encoding, ETag and Vary still present.
        let (status, head, body) =
            send_http(daemon.port, &raw("GET", "/assets/app-abc123.js", "")).await;
        assert_eq!(status, 200, "{head}");
        assert!(
            !head.to_ascii_lowercase().contains("content-encoding"),
            "{head}"
        );
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        assert!(body.contains("console.log"), "{body}");
        let etag = head
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("etag")
            .trim()
            .to_string();
        assert!(etag.starts_with('"') && etag.ends_with('"'), "{etag}");

        // gzip request with br absent: compressed bytes, declared encoding,
        // different tag. Brotli preference is covered by its own test.
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
            .await
            .expect("connect");
        let request = raw("GET", "/assets/app-abc123.js", "Accept-Encoding: gzip\r\n");
        stream
            .write_all(request.as_bytes())
            .await
            .expect("write request");
        stream.flush().await.expect("flush");
        let (status, head, body) = read_http_response_bytes(&mut stream).await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: gzip"), "{head}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        let gzip_tag = head
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("gzip etag")
            .trim()
            .to_string();
        assert_ne!(gzip_tag, etag, "gzip and identity must not share a tag");
        let declared: usize = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:"))
            .and_then(|value| value.trim().parse().ok())
            .expect("declared length");
        assert_eq!(declared, body.len(), "{head}");
        {
            use flate2::read::GzDecoder;
            use std::io::Read as _;
            let mut decoded = String::new();
            GzDecoder::new(body.as_slice())
                .read_to_string(&mut decoded)
                .expect("gzip body decodes");
            assert_eq!(decoded, "console.log('eikasia')");
        }

        // If-None-Match with the identity tag answers 304 and no body.
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
            .await
            .expect("connect");
        let conditional = raw(
            "GET",
            "/assets/app-abc123.js",
            &format!("If-None-Match: {etag}\r\n"),
        );
        stream
            .write_all(conditional.as_bytes())
            .await
            .expect("write conditional");
        stream.flush().await.expect("flush");
        let (status, head, body) = read_http_response_bytes(&mut stream).await;
        assert_eq!(status, 304, "{head}");
        assert!(body.is_empty(), "{body:?}");
        assert!(head.contains("ETag:"), "{head}");

        // A stale tag still yields the full body.
        let (status, _, _) = send_http(
            daemon.port,
            &raw(
                "GET",
                "/assets/app-abc123.js",
                "If-None-Match: \"stale\"\r\n",
            ),
        )
        .await;
        assert_eq!(status, 200);

        // HEAD carries headers and a length but no body bytes.
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
            .await
            .expect("connect");
        let head_request = raw("HEAD", "/", "");
        stream
            .write_all(head_request.as_bytes())
            .await
            .expect("write head");
        stream.flush().await.expect("flush");
        let (status, head, body) = read_http_response_head(&mut stream).await;
        assert_eq!(status, 200, "{head}");
        assert!(body.is_empty(), "{body:?}");
        assert!(
            head.to_ascii_lowercase().contains("content-length:"),
            "{head}"
        );
    }

    #[test]
    fn static_encoding_negotiation_handles_q_values_wildcards_and_case() {
        // No header means identity: compression is opt-in.
        assert_eq!(negotiated_encoding(None), StaticEncoding::Identity);
        assert_eq!(negotiated_encoding(Some("")), StaticEncoding::Identity);
        assert_eq!(
            negotiated_encoding(Some("gzip, deflate, br")),
            StaticEncoding::Brotli
        );
        // Brotli wins on equal weight and loses only when gzip is strictly
        // heavier or br is refused.
        assert_eq!(
            negotiated_encoding(Some("br, gzip")),
            StaticEncoding::Brotli
        );
        assert_eq!(
            negotiated_encoding(Some("BR;q=0.8, gzip;q=0.5")),
            StaticEncoding::Brotli
        );
        assert_eq!(
            negotiated_encoding(Some("br;q=0, gzip")),
            StaticEncoding::Gzip
        );
        assert_eq!(
            negotiated_encoding(Some("br;q=0, gzip;q=0")),
            StaticEncoding::Identity
        );
        assert_eq!(
            negotiated_encoding(Some("x-gzip;q=1, br;q=0.5")),
            StaticEncoding::Gzip
        );
        assert_eq!(negotiated_encoding(Some("gzip")), StaticEncoding::Gzip);
        // A wildcard covers unnamed codings, but an explicit refusal beats it.
        assert_eq!(negotiated_encoding(Some("*")), StaticEncoding::Brotli);
        assert_eq!(negotiated_encoding(Some("br;q=0, *")), StaticEncoding::Gzip);
        assert_eq!(
            negotiated_encoding(Some("br;q=0, gzip;q=0, *")),
            StaticEncoding::Identity
        );
        // Unknown codings and a garbage q leave identity as the fallback.
        assert_eq!(
            negotiated_encoding(Some("deflate, zstd")),
            StaticEncoding::Identity
        );
        assert_eq!(
            negotiated_encoding(Some("br;q=not-a-number, gzip")),
            StaticEncoding::Gzip
        );
        // Explicit identity outranks a lower-weighted coding.
        assert_eq!(
            negotiated_encoding(Some("br;q=0.5, identity;q=0.9")),
            StaticEncoding::Identity
        );
    }

    #[test]
    fn static_compressible_includes_wasm_and_text_but_skips_pressed_formats() {
        for mime in [
            "text/html; charset=utf-8",
            "text/javascript; charset=utf-8",
            "text/css; charset=utf-8",
            "application/json",
            "application/wasm",
            "image/svg+xml",
            "application/xml",
            "application/manifest+json",
        ] {
            assert!(static_compressible(mime), "{mime}");
        }
        for mime in [
            "image/png",
            "image/jpeg",
            "image/webp",
            "image/gif",
            "font/woff",
            "font/woff2",
            "application/octet-stream",
        ] {
            assert!(!static_compressible(mime), "{mime}");
        }
    }

    #[test]
    fn cached_static_reuses_compressed_variants_and_keeps_tags_distinct() {
        // Repetitive text compresses; the exact payload must round-trip.
        let payload = "eikasia wasm and js module payload; "
            .repeat(512)
            .into_bytes();
        let entry = CachedStatic {
            len: payload.len() as u64,
            modified: None,
            data: Arc::new(payload.clone()),
            gzip: OnceLock::new(),
            brotli: OnceLock::new(),
            etag: static_etag(&payload),
        };
        let br_first = entry.brotli_data().expect("brotli variant").to_vec();
        let br_second = entry.brotli_data().expect("brotli variant").to_vec();
        assert_eq!(br_first, br_second, "brotli result is memoised as-is");
        assert!(
            br_first.len() < payload.len(),
            "brotli must shrink repetitive text"
        );
        let gz = entry.gzip_data().expect("gzip variant");
        assert!(gz.len() < payload.len());
        let mut decoded = Vec::new();
        brotli::BrotliDecompress(&mut br_first.as_slice(), &mut decoded).expect("brotli decodes");
        assert_eq!(decoded, payload);
        assert!(
            br_first.len() <= gz.len(),
            "brotli should not lose to gzip on text: {} vs {}",
            br_first.len(),
            gz.len()
        );
        // Each representation must carry a distinct strong validator.
        let identity_tag = entry.etag_for(StaticEncoding::Identity);
        let gzip_tag = entry.etag_for(StaticEncoding::Gzip);
        let brotli_tag = entry.etag_for(StaticEncoding::Brotli);
        assert_ne!(identity_tag, gzip_tag);
        assert_ne!(identity_tag, brotli_tag);
        assert_ne!(gzip_tag, brotli_tag);
        assert!(brotli_tag.ends_with("-br\"") && brotli_tag.starts_with('"'));
        assert!(gzip_tag.ends_with("-gz\"") && gzip_tag.starts_with('"'));
        // Both variants come from the same raw file, so both tags share the
        // same digest prefix.
        assert_eq!(
            brotli_tag.trim_end_matches("-br\""),
            gzip_tag.trim_end_matches("-gz\"")
        );
    }

    #[tokio::test]
    async fn web_static_negotiates_brotli_over_gzip_and_isolates_variants() {
        let daemon = start_web_daemon("web-br").await;
        let port = daemon.port;
        let raw = |method: &str, path: &str, extra: &str| {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: */*\r\n\
                 Connection: close\r\n{extra}\r\n",
                port
            )
        };
        let send_bytes = |request: String| async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("connect");
            stream.write_all(request.as_bytes()).await.expect("write");
            stream.flush().await.expect("flush");
            read_http_response_bytes(&mut stream).await
        };
        let send_head = |request: String| async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("connect");
            stream.write_all(request.as_bytes()).await.expect("write");
            stream.flush().await.expect("flush");
            read_http_response_head(&mut stream).await
        };

        let (status, head, body) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            "Accept-Encoding: gzip, deflate, br\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: br"), "{head}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        let br_tag = head
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("br etag")
            .trim()
            .to_string();
        assert!(br_tag.ends_with("-br\""), "{br_tag}");
        let declared: usize = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:"))
            .and_then(|value| value.trim().parse().ok())
            .expect("declared length");
        assert_eq!(declared, body.len(), "{head}");
        let decoded = brotli_decode(&body);
        assert_eq!(decoded, b"console.log('eikasia')");

        // gzip must remain available for clients without br.
        let (status, head, body) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            "Accept-Encoding: gzip\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: gzip"), "{head}");
        assert!(!head.contains("Content-Encoding: br"), "{head}");
        let gzip_tag = head
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("gzip etag")
            .trim()
            .to_string();
        assert_ne!(gzip_tag, br_tag);
        use std::io::Read as _;
        let mut decoded = String::new();
        flate2::read::GzDecoder::new(body.as_slice())
            .read_to_string(&mut decoded)
            .expect("gzip body decodes");
        assert_eq!(decoded, "console.log('eikasia')");

        // identity tag stays separate, and a refused br falls back to gzip.
        let (status, head, body) = send_bytes(raw("GET", "/assets/app-abc123.js", "")).await;
        assert_eq!(status, 200, "{head}");
        assert!(
            !head.to_ascii_lowercase().contains("content-encoding"),
            "{head}"
        );
        let identity_tag = head
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("identity etag")
            .trim()
            .to_string();
        assert_ne!(identity_tag, br_tag);
        assert_ne!(identity_tag, gzip_tag);
        assert_eq!(body, b"console.log('eikasia')");

        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            "Accept-Encoding: br;q=0, gzip;q=0.6\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: gzip"), "{head}");

        // A wildcard offers br, and q=0 on both leaves identity.
        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            "Accept-Encoding: *\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: br"), "{head}");
        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            "Accept-Encoding: br;q=0, gzip;q=0\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(
            !head.to_ascii_lowercase().contains("content-encoding"),
            "{head}"
        );

        // 304 must only answer for the representation that was requested.
        let (status, head, body) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            &format!("Accept-Encoding: br\r\nIf-None-Match: {br_tag}\r\n"),
        ))
        .await;
        assert_eq!(status, 304, "{head}");
        assert!(body.is_empty(), "{body:?}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        // The identity tag must not 304 a br response (or the reverse).
        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            &format!("Accept-Encoding: br\r\nIf-None-Match: {identity_tag}\r\n"),
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: br"), "{head}");
        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/app-abc123.js",
            &format!("If-None-Match: {gzip_tag}\r\n"),
        ))
        .await;
        assert_eq!(status, 200, "{head}");

        // HEAD with br carries the compressed length and no body bytes.
        let (status, head, body) = send_head(raw(
            "HEAD",
            "/assets/app-abc123.js",
            "Accept-Encoding: br\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Encoding: br"), "{head}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        assert!(body.is_empty(), "{body:?}");
        let head_len: usize = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:"))
            .and_then(|value| value.trim().parse().ok())
            .expect("head length");
        assert!(head_len > 0, "{head}");

        // application/wasm is compressible and served with its own type.
        let (status, head, body) = send_bytes(raw(
            "GET",
            "/assets/module-abc123.wasm",
            "Accept-Encoding: br\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Type: application/wasm"), "{head}");
        assert!(head.contains("Content-Encoding: br"), "{head}");
        let wasm = brotli_decode(&body);
        assert!(wasm.starts_with(b"\0asm"), "{wasm:?}");

        // Already-compressed formats stay identity even when br is accepted.
        let (status, head, _) = send_bytes(raw(
            "GET",
            "/assets/pic-abc123.png",
            "Accept-Encoding: br, gzip\r\n",
        ))
        .await;
        assert_eq!(status, 200, "{head}");
        assert!(head.contains("Content-Type: image/png"), "{head}");
        assert!(
            !head.to_ascii_lowercase().contains("content-encoding"),
            "{head}"
        );
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
    }

    #[tokio::test]
    async fn web_workspace_round_trips_through_the_shared_file() {
        let daemon = start_web_daemon("web-workspace").await;
        let cookie = login_cookie(&daemon).await;
        let cwd = daemon.dir.to_string_lossy().to_string();
        let set_body = json!({"id":1,"method":"workspace.set","params":{
            "cwd": cwd, "sessions":["s1","s2","s1"], "focused":"s2", "layout":"dwindle"
        }})
        .to_string();
        let set = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{set_body}",
            daemon.port,
            set_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &set).await;
        assert_eq!(status, 200, "{body}");
        let value: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["result"]["sessions"], json!(["s1", "s2"]));
        assert_eq!(value["result"]["focused"], "s2");
        assert_eq!(value["result"]["layout"], "fibonacci-diagonal");

        let get_body = json!({"id":2,"method":"workspace.get","params":{"cwd": cwd}}).to_string();
        let get = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{get_body}",
            daemon.port,
            get_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &get).await;
        assert_eq!(status, 200, "{body}");
        let value: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["result"]["layout"], "fibonacci-diagonal");
        assert!(daemon.dir.join("data/workspaces.json").is_file());

        // Empty sessions clears the workspace row.
        let clear_body = json!({"id":3,"method":"workspace.set","params":{
            "cwd": cwd, "sessions":[]
        }})
        .to_string();
        let clear = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\n\
             Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{clear_body}",
            daemon.port,
            clear_body.len()
        );
        let (status, _, body) = send_http(daemon.port, &clear).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap()["result"]["sessions"],
            json!([])
        );
    }

    #[test]
    fn events_filter_only_allows_unfiltered_streams_for_full_scope() {
        let filter: HashSet<String> = HashSet::from(["s1".to_string()]);
        assert!(events_filter_allowed(TokenScope::Full, None));
        assert!(events_filter_allowed(TokenScope::Full, Some(&filter)));
        for scope in [TokenScope::Read, TokenScope::Submit, TokenScope::Approve] {
            assert!(!events_filter_allowed(scope, None));
            assert!(events_filter_allowed(scope, Some(&filter)));
        }
    }

    #[test]
    fn web_origin_requires_matching_scheme_host_and_port() {
        let req = |origin: &str, host: Option<&str>| RequestHeaders {
            origin: Some(origin.to_string()),
            host: host.map(str::to_string),
            ..RequestHeaders::default()
        };
        let public = Some("https://eikasia.example.test");
        assert!(web_origin_allowed(
            &req("https://eikasia.example.test", Some("127.0.0.1:7421")),
            public
        ));
        // Default port is equivalent to the omitted port.
        assert!(web_origin_allowed(
            &req("https://eikasia.example.test:443", Some("127.0.0.1")),
            public
        ));
        // Cross-scheme and cross-port are different origins.
        assert!(!web_origin_allowed(
            &req("http://eikasia.example.test", Some("127.0.0.1:7421")),
            public
        ));
        assert!(!web_origin_allowed(
            &req("https://eikasia.example.test:8443", Some("127.0.0.1:7421")),
            public
        ));

        let local = Some("http://127.0.0.1:7421");
        assert!(web_origin_allowed(
            &req("http://127.0.0.1:7421", Some("127.0.0.1:7421")),
            local
        ));
        assert!(!web_origin_allowed(
            &req("http://127.0.0.1:7422", Some("127.0.0.1:7421")),
            local
        ));
        assert!(!web_origin_allowed(
            &req("https://127.0.0.1:7421", Some("127.0.0.1:7421")),
            local
        ));
    }

    #[tokio::test]
    async fn head_before_any_compressed_variant_skips_compression() {
        let daemon = start_web_daemon("web-head-skip").await;
        let head_request = format!(
            "HEAD /assets/app-abc123.js HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Accept: */*\r\nAccept-Encoding: br\r\nConnection: close\r\n\r\n",
            daemon.port
        );
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
            .await
            .expect("connect");
        stream
            .write_all(head_request.as_bytes())
            .await
            .expect("write");
        stream.flush().await.expect("flush");
        let (status, head, body) = read_http_response_head(&mut stream).await;
        assert_eq!(status, 200, "{head}");
        assert!(body.is_empty(), "{body:?}");
        // No variant exists yet, so HEAD answers the identity representation
        // rather than paying for compression it cannot send.
        assert!(
            !head.to_ascii_lowercase().contains("content-encoding"),
            "{head}"
        );
        assert!(head.contains("Content-Length: 22"), "{head}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
    }

    async fn read_sse_until(client: &mut tokio::net::TcpStream, needle: &str, buf: &mut Vec<u8>) {
        use tokio::io::AsyncReadExt as _;
        let mut chunk = [0u8; 1024];
        let start = std::time::Instant::now();
        while !String::from_utf8_lossy(buf).contains(needle) {
            assert!(
                start.elapsed() < Duration::from_millis(2000),
                "never saw {needle}: {:?}",
                String::from_utf8_lossy(buf)
            );
            let n = tokio::time::timeout(Duration::from_millis(500), client.read(&mut chunk))
                .await
                .expect("read timeout")
                .expect("read");
            assert!(n > 0, "stream closed before {needle}");
            buf.extend_from_slice(&chunk[..n]);
        }
    }

    #[tokio::test]
    async fn sse_sends_heartbeat_and_lagged_frame_even_when_filtered() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let client =
            tokio::spawn(async move { tokio::net::TcpStream::connect(addr).await.unwrap() });
        let (server, _) = listener.accept().await.unwrap();
        let mut client = client.await.unwrap();
        let (_read, mut write) = server.into_split();

        let (tx, rx) = tokio::sync::broadcast::channel(1);
        let filter: HashSet<String> = HashSet::from(["s1".to_string()]);
        let task = tokio::spawn(async move {
            stream_events(rx, &mut write, Some(filter), Duration::from_millis(40)).await
        });

        let mut got = Vec::new();
        read_sse_until(&mut client, ": ping\n\n", &mut got).await;

        // Overflow the capacity-1 channel while the stream is idle; the lag
        // notice must reach even a session-filtered connection.
        let note = Notification::new("session.event", json!({"session_id": "s2"}));
        tx.send(note.clone()).unwrap();
        tx.send(note).unwrap();
        read_sse_until(&mut client, "stream.lagged", &mut got).await;
        assert!(String::from_utf8_lossy(&got).contains("\"skipped\":1"));

        drop(tx);
        let outcome = tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .expect("stream loop exits after bus closes")
            .expect("join");
        assert!(outcome.is_ok(), "{outcome:?}");
    }

    #[tokio::test]
    async fn over_limit_expect_continue_closes_without_a_second_response() {
        let daemon = start_web_daemon("http-expect").await;
        let cookie = login_cookie(&daemon).await;
        let cases = [
            (
                "rpc",
                format!(
                    "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
                     Content-Type: application/json\r\nContent-Length: 9000000\r\n\
                     Expect: 100-continue\r\n\r\n",
                    daemon.port, daemon.token
                ),
            ),
            (
                "web-login",
                format!(
                    "POST /web/login HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
                     Origin: https://eikasia.example.test\r\nContent-Type: application/json\r\n\
                     Content-Length: 9000000\r\nExpect: 100-continue\r\n\r\n",
                    daemon.port
                ),
            ),
            (
                "web-uploads",
                format!(
                    "POST /web/uploads HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {}\r\n\
                     Origin: https://eikasia.example.test\r\nX-Eikasia-Web: 1\r\n\
                     Content-Type: image/png\r\nContent-Length: 70000000\r\n\
                     Expect: 100-continue\r\n\r\n",
                    daemon.port, cookie
                ),
            ),
        ];
        for (label, head) in cases {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", daemon.port))
                .await
                .expect("connect");
            // Pipeline a second request after the oversized declared body.
            stream
                .write_all(
                    format!("{head}GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes(),
                )
                .await
                .expect("write");
            stream.flush().await.expect("flush");
            let (status, response_head, _) = read_http_response_bytes(&mut stream).await;
            assert_eq!(status, 413, "{label}: {response_head}");
            assert!(
                response_head.contains("Connection: close"),
                "{label}: {response_head}"
            );
            assert!(
                !response_head.contains("100 Continue"),
                "{label}: {response_head}"
            );
            let mut extra = Vec::new();
            let mut buf = [0u8; 64];
            loop {
                match tokio::time::timeout(Duration::from_millis(500), stream.read(&mut buf)).await
                {
                    Ok(Ok(0)) | Err(_) => break,
                    Ok(Ok(n)) => extra.extend_from_slice(&buf[..n]),
                    Ok(Err(_)) => break,
                }
            }
            assert!(
                extra.is_empty(),
                "{label}: pipelined bytes answered: {extra:?}"
            );
        }
    }
}
