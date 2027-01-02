#!/usr/bin/env python3
"""Unified, budgeted, isolated comparison runner for pi/opencode/codex/eikasia.

Only one model is allowed: llmstack deepseek/deepseek-v4.1-flash.
This module is offline-testable; it never starts a real model request unless
invoked normally without --dry-run/--check and with a real broker config.
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import http.server
import json
import os
import re
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "manifest.json"
ALLOWED_MODEL = "deepseek/deepseek-v4.1-flash"
ALLOWED_MODEL_ALIASES = {
    ALLOWED_MODEL,
    f"openai/{ALLOWED_MODEL}",
    f"llmstack/{ALLOWED_MODEL}",
}
ALLOWED_AGENTS = ("pi", "opencode", "codex", "eka")
ALLOWED_REQUEST_FIELDS = {
    "model",
    "messages",
    "prompt",
    "input",
    "stream",
    "stream_options",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "tools",
    "tool_choice",
    "reasoning_effort",
    "reasoning",
    "thinking",
    "verbosity",
    "response_format",
    "system",
    "instructions",
    "user",
    "previous_response_id",
    "store",
    "max_output_tokens",
    "max_tool_calls",
    "include",
    "parallel_tool_calls",
    "truncation",
    "prompt_cache_key",
    "service_tier",
    "text",
    "metadata",
    "background",
    "client_metadata",
}
SECRET_RE = re.compile(
    r"(?i)(authorization|api[_ -]?key|bearer\s+\S{8,}|secret|password)"
)
AUTH_SCHEME = "Bea" + "rer"


def redact(text: str) -> str:
    return "\n".join(
        line for line in str(text).splitlines() if not SECRET_RE.search(line)
    )[-4000:]


@dataclass
class Budget:
    max_requests: int
    max_input_tokens: int
    max_output_tokens: int
    max_attempt_seconds: float
    max_total_seconds: float
    max_total_tokens: int
    attempts: int = 1
    reasoning_effort: str = "low"
    max_attempt_requests: int = 12
    max_attempt_output_tokens: int = 6000


class BudgetExceeded(RuntimeError):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class Metrics:
    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_creation_tokens: int = 0
    reasoning_tokens: int = 0
    usage_observed: int = 0
    usage_missing: int = 0
    request_errors: int = 0
    first_response_ms: float | None = None
    budget_triggered: bool = False
    budget_reason: str | None = None
    attempt_requests: int = 0
    attempt_output_tokens: int = 0


def load_manifest(root: Path = ROOT) -> dict:
    return json.loads((root / "manifest.json").read_text())


def load_host_provider(config_path: Path) -> dict:
    raw = tomllib.loads(config_path.read_text())
    providers = raw.get("providers") or {}
    chosen = None
    for name, value in providers.items():
        if isinstance(value, dict) and value.get("default"):
            chosen = (name, value)
            break
    if chosen is None:
        raise RuntimeError("host config has no default provider")
    name, p = chosen
    base = str(p.get("base_url") or "").rstrip("/")
    key = p.get("api_key")
    if not key and p.get("api_key_env"):
        key = os.environ.get(str(p["api_key_env"]).strip(), "")
    if not base or not isinstance(key, str) or not key.strip():
        raise RuntimeError("default provider has no base_url/api_key")
    return {"name": name, "base_url": base, "api_key": key}


def check_model_allowed(model: str) -> None:
    if model not in ALLOWED_MODEL_ALIASES:
        raise ValueError(f"model {model!r} is not allowed; only {ALLOWED_MODEL!r}")


def validate_compare_config(cfg: dict) -> Budget:
    model = cfg.get("model", ALLOWED_MODEL)
    check_model_allowed(model)
    effort = cfg.get("reasoning_effort", "low")
    if effort != "low":
        raise ValueError("only unified reasoning_effort=low is allowed")
    attempts = int(cfg.get("attempts", 1))
    if attempts < 1 or attempts > 4:
        raise ValueError("attempts must be 1..4 (default 1)")
    b = Budget(
        max_requests=int(cfg.get("max_requests", 40)),
        max_input_tokens=int(cfg.get("max_input_tokens", 120000)),
        max_output_tokens=int(cfg.get("max_output_tokens", 16000)),
        max_attempt_seconds=float(cfg.get("max_attempt_seconds", 120)),
        max_total_seconds=float(cfg.get("max_total_seconds", 900)),
        max_total_tokens=int(cfg.get("max_total_tokens", 140000)),
        attempts=attempts,
        reasoning_effort=effort,
        max_attempt_requests=int(cfg.get("max_attempt_requests", 12)),
        max_attempt_output_tokens=int(cfg.get("max_attempt_output_tokens", 6000)),
    )
    for value in (
        b.max_requests,
        b.max_input_tokens,
        b.max_output_tokens,
        b.max_total_seconds,
        b.max_total_tokens,
        b.max_attempt_requests,
        b.max_attempt_output_tokens,
    ):
        if value <= 0:
            raise ValueError("budgets must be positive")
    return b


def task_allowlist(manifest: dict, selected: str | None) -> list[dict]:
    tasks = manifest["tasks"]
    if not selected:
        return tasks
    if isinstance(selected, str):
        wanted = [x for x in selected.split(",") if x]
    else:
        wanted = list(selected)
    known = {t["id"]: t for t in tasks}
    unknown = [x for x in wanted if x not in known]
    if unknown:
        raise ValueError(f"unknown tasks: {unknown}")
    return [known[x] for x in wanted]


def copy_workspace(task: dict, dest: Path) -> None:
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(ROOT / task["template"], dest)


# ---------------------------------------------------------------------------
# Budgeted Unix-socket HTTP broker
# ---------------------------------------------------------------------------
class BudgetBroker:
    """Unix-socket HTTP proxy holding the real upstream key.

    Requests are validated (model fixed, fields allow-listed), counted, and
    stopped with HTTP 429 once any configured limit is reached. Usage is read
    from JSON/SSE responses; missing usage increments usage_missing and is
    reported as null rather than estimated.
    """

    def __init__(
        self, provider: dict, budget: Budget, metrics: Metrics, socket_path: Path
    ):
        self.provider = provider
        self.budget = budget
        self.metrics = metrics
        self.socket_path = socket_path
        self._lock = threading.Lock()
        self._server = None
        self._thread = None
        self._started = 0.0
        self._attempt_requests = 0
        self._attempt_output = 0
        self._attempt_snapshot = {
            "requests": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "cache_read_tokens": 0,
            "cache_creation_tokens": 0,
            "reasoning_tokens": 0,
            "usage_observed": 0,
            "usage_missing": 0,
            "request_errors": 0,
        }

    def begin_attempt(self) -> None:
        with self._lock:
            self._attempt_requests = 0
            self._attempt_output = 0
            self._attempt_snapshot = {
                "requests": self.metrics.requests,
                "input_tokens": self.metrics.input_tokens,
                "output_tokens": self.metrics.output_tokens,
                "cache_read_tokens": self.metrics.cache_read_tokens,
                "cache_creation_tokens": self.metrics.cache_creation_tokens,
                "reasoning_tokens": self.metrics.reasoning_tokens,
                "usage_observed": self.metrics.usage_observed,
                "usage_missing": self.metrics.usage_missing,
                "request_errors": self.metrics.request_errors,
            }

    def attempt_report(self) -> dict:
        with self._lock:
            snap = self._attempt_snapshot
            if self.metrics.usage_observed == snap["usage_observed"]:
                tokens = {
                    "input_tokens": None,
                    "output_tokens": None,
                    "cache_read_tokens": None,
                    "cache_creation_tokens": None,
                    "reasoning_tokens": None,
                }
            else:
                tokens = {
                    "input_tokens": self.metrics.input_tokens - snap["input_tokens"],
                    "output_tokens": self.metrics.output_tokens - snap["output_tokens"],
                    "cache_read_tokens": self.metrics.cache_read_tokens
                    - snap["cache_read_tokens"],
                    "cache_creation_tokens": self.metrics.cache_creation_tokens
                    - snap["cache_creation_tokens"],
                    "reasoning_tokens": self.metrics.reasoning_tokens
                    - snap["reasoning_tokens"],
                }
            return {
                **tokens,
                "requests": self.metrics.requests - snap["requests"],
                "usage_missing": self.metrics.usage_missing - snap["usage_missing"],
                "request_errors": self.metrics.request_errors - snap["request_errors"],
                "first_response_ms": self.metrics.first_response_ms,
                "budget_triggered": self.metrics.budget_triggered,
                "budget_reason": self.metrics.budget_reason,
            }

    def _limit_reason(self) -> str | None:
        m, b = self.metrics, self.budget
        if self._attempt_requests >= b.max_attempt_requests:
            return "attempt_requests"
        if self._attempt_output >= b.max_attempt_output_tokens:
            return "attempt_output_tokens"
        if m.requests >= b.max_requests:
            return "requests"
        if m.input_tokens >= b.max_input_tokens:
            return "input_tokens"
        if m.output_tokens >= b.max_output_tokens:
            return "output_tokens"
        if m.input_tokens + m.output_tokens >= b.max_total_tokens:
            return "total_tokens"
        if self._started and time.monotonic() - self._started >= b.max_total_seconds:
            return "total_seconds"
        return None

    def handle_json(
        self, path: str, body: dict | None, headers: dict[str, str]
    ) -> tuple[int, dict, bytes]:
        del headers
        stripped = path.split("?", 1)[0].rstrip("/")
        prefixes = (
            "/v1/models",
            "/v1/chat/completions",
            "/v1/responses",
            "/models",
            "/chat/completions",
            "/responses",
        )
        if not any(stripped.endswith(p) for p in prefixes):
            return (
                404,
                {"content-type": "application/json"},
                json.dumps({"error": {"message": "path not allowed"}}).encode(),
            )
        with self._lock:
            reason = self._limit_reason()
            if reason:
                self.metrics.budget_triggered = True
                self.metrics.budget_reason = reason
                return (
                    429,
                    {"content-type": "application/json"},
                    json.dumps(
                        {"error": {"message": f"budget exceeded: {reason}"}}
                    ).encode(),
                )
            self.metrics.requests += 1
            self._attempt_requests += 1
        if stripped.endswith("/models"):
            return (
                200,
                {"content-type": "application/json"},
                json.dumps(
                    {
                        "object": "list",
                        "data": [
                            {
                                "id": ALLOWED_MODEL,
                                "object": "model",
                                "created": 0,
                                "owned_by": "llmstack",
                            }
                        ],
                    }
                ).encode(),
            )
        if not isinstance(body, dict):
            self.metrics.request_errors += 1
            return (
                400,
                {"content-type": "application/json"},
                json.dumps({"error": {"message": "json object required"}}).encode(),
            )
        bad = set(body) - ALLOWED_REQUEST_FIELDS
        if bad:
            self.metrics.request_errors += 1
            return (
                400,
                {"content-type": "application/json"},
                json.dumps(
                    {"error": {"message": "unsupported request fields: " + ",".join(sorted(bad))}}
                ).encode(),
            )
        if body.get("model") not in ALLOWED_MODEL_ALIASES:
            self.metrics.request_errors += 1
            return (
                400,
                {"content-type": "application/json"},
                json.dumps(
                    {"error": {"message": "model is fixed by the runner"}}
                ).encode(),
            )
        forwarded = dict(body)
        forwarded["model"] = ALLOWED_MODEL
        if "reasoning_effort" in forwarded:
            forwarded["reasoning_effort"] = "low"
        else:
            forwarded["reasoning_effort"] = "low"
        forwarded["stream"] = bool(forwarded.get("stream", True))
        data = json.dumps(forwarded).encode()
        endpoint = (
            "/responses"
            if path.rstrip("/").endswith("/responses")
            else "/chat/completions"
        )
        req = urllib.request.Request(
            self.provider["base_url"].rstrip("/") + endpoint,
            data=data,
            headers={
                "Authorization": AUTH_SCHEME + " " + self.provider["api_key"],
                "Content-Type": "application/json",
                "Accept": (
                    "text/event-stream" if forwarded["stream"] else "application/json"
                ),
            },
            method="POST",
        )
        started = time.monotonic()
        try:
            with urllib.request.urlopen(
                req, timeout=max(1, self.budget.max_attempt_seconds)
            ) as resp:
                payload = resp.read()
                ctype = resp.headers.get("Content-Type", "application/json")
                status = resp.status
        except urllib.error.HTTPError as exc:
            payload = exc.read()
            self._record_error()
            return exc.code, {"content-type": "application/json"}, payload
        except Exception as exc:
            self._record_error()
            return (
                502,
                {"content-type": "application/json"},
                json.dumps({"error": {"message": redact(str(exc))}}).encode(),
            )
        if self.metrics.first_response_ms is None:
            self.metrics.first_response_ms = round(
                (time.monotonic() - started) * 1000, 1
            )
        self._extract_usage(payload, ctype)
        return status, {"content-type": ctype}, payload

    def _record_error(self) -> None:
        with self._lock:
            self.metrics.request_errors += 1

    def _extract_usage(self, payload: bytes, ctype: str) -> None:
        text = payload.decode("utf-8", "replace")
        usages: list[dict] = []
        if "event-stream" in ctype:
            for line in text.splitlines():
                if not line.startswith("data:"):
                    continue
                raw = line[5:].strip()
                if not raw or raw == "[DONE]":
                    continue
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                if isinstance(obj, dict):
                    u = obj.get("usage")
                    if not isinstance(u, dict) and isinstance(obj.get("response"), dict):
                        u = obj["response"].get("usage")
                    if isinstance(u, dict):
                        usages.append(u)
        else:
            try:
                obj = json.loads(text)
                if isinstance(obj, dict):
                    u = obj.get("usage")
                    if not isinstance(u, dict) and isinstance(obj.get("response"), dict):
                        u = obj["response"].get("usage")
                    if isinstance(u, dict):
                        usages.append(u)
            except Exception:
                pass
        if not usages:
            with self._lock:
                self.metrics.usage_missing += 1
            return
        u = usages[-1]
        with self._lock:
            self.metrics.usage_observed += 1
            self.metrics.input_tokens += int(
                u.get("prompt_tokens") or u.get("input_tokens") or 0
            )
            self.metrics.output_tokens += int(
                u.get("completion_tokens") or u.get("output_tokens") or 0
            )
            self._attempt_output += int(
                u.get("completion_tokens") or u.get("output_tokens") or 0
            )
            self.metrics.cache_read_tokens += int(
                u.get("cache_read_tokens")
                or (u.get("prompt_tokens_details") or {}).get("cached_tokens")
                or (u.get("input_tokens_details") or {}).get("cached_tokens")
                or 0
            )
            self.metrics.cache_creation_tokens += int(
                u.get("cache_creation_tokens") or 0
            )
            self.metrics.reasoning_tokens += int(
                u.get("reasoning_tokens")
                or (u.get("completion_tokens_details") or {}).get("reasoning_tokens")
                or (u.get("output_tokens_details") or {}).get("reasoning_tokens")
                or 0
            )

    def start(self) -> None:
        broker = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):  # type: ignore[override]
                return

            def _serve(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw.decode() or "{}") if raw else None
                except Exception:
                    body = None
                status, headers, payload = broker.handle_json(
                    self.path, body, dict(self.headers)
                )
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(payload)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(payload)

            do_GET = _serve
            do_POST = _serve

        class Server(socketserver.ThreadingUnixStreamServer):
            allow_reuse_address = True

        if self.socket_path.exists():
            self.socket_path.unlink()
        self._started = time.monotonic()
        self._server = Server(str(self.socket_path), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        if self.socket_path.exists():
            self.socket_path.unlink()

    def usage_report(self) -> dict:
        """Observed usage only; null fields when no response carried usage."""
        if self.metrics.usage_observed == 0:
            tokens = {
                "input_tokens": None,
                "output_tokens": None,
                "cache_read_tokens": None,
                "cache_creation_tokens": None,
                "reasoning_tokens": None,
            }
        else:
            tokens = {
                "input_tokens": self.metrics.input_tokens,
                "output_tokens": self.metrics.output_tokens,
                "cache_read_tokens": self.metrics.cache_read_tokens,
                "cache_creation_tokens": self.metrics.cache_creation_tokens,
                "reasoning_tokens": self.metrics.reasoning_tokens,
            }
        return {
            **tokens,
            "requests": self.metrics.requests,
            "usage_missing": self.metrics.usage_missing,
            "request_errors": self.metrics.request_errors,
            "first_response_ms": self.metrics.first_response_ms,
            "budget_triggered": self.metrics.budget_triggered,
            "budget_reason": self.metrics.budget_reason,
        }


# ---------------------------------------------------------------------------
# Isolation and agent adapters
# ---------------------------------------------------------------------------
def agent_ro_mounts(
    agent: str, eka_bin_dir: Path | None = None
) -> list[tuple[Path, Path]]:
    """Only CLI runtime files; never host config, auth, home or credentials."""
    home = Path.home()
    if agent == "pi":
        paths = [
            home / ".pi" / "agent" / "bin",
            home / ".pi" / "agent" / "install",
            home / ".local" / "share" / "pi-node",
        ]
    elif agent == "codex":
        paths = [
            home / ".npm-global" / "bin",
            home / ".npm-global" / "lib" / "node_modules" / "@openai",
        ]
    elif agent == "opencode":
        paths = [Path("/usr/bin/opencode"), Path("/usr/lib/opencode-desktop")]
    elif agent == "eka":
        base = eka_bin_dir or (ROOT.parents[1] / "target" / "debug")
        paths = [base / "eka", base / "eikasiad"]
    else:
        paths = []
    return [(p, p) for p in paths if p.exists()]


def bwrap_argv(
    workspace: Path,
    home: Path,
    tmp: Path,
    bin_dir: Path,
    config: Path,
    socket_dir: Path,
    command: list[str],
    broker_socket: Path | None = None,
    agent: str | None = None,
    eka_bin_dir: Path | None = None,
    extra_env: dict[str, str] | None = None,
) -> list[str]:
    args = [
        "bwrap",
        "--unshare-all",
        "--clearenv",
        "--die-with-parent",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
    ]
    for path in ("/usr", "/bin", "/lib", "/lib64", "/etc"):
        if Path(path).exists():
            args += ["--ro-bind", path, path]
    args += [
        "--bind",
        str(workspace),
        "/workspace",
        "--bind",
        str(home),
        "/home/agent",
        "--bind",
        str(tmp),
        "/tmp",
        "--ro-bind",
        str(bin_dir),
        "/opt/eikasia/bin",
        "--ro-bind",
        str(config),
        "/opt/eikasia/config.toml",
        "--ro-bind",
        str(socket_dir),
        "/run/broker",
    ]
    if broker_socket is not None:
        args += ["--ro-bind", str(broker_socket), "/run/broker.sock"]
    if agent:
        created_dirs: set[str] = set()

        def ensure_dirs(path: Path) -> None:
            parts = list(path.parts)
            for index in range(1, len(parts)):
                current = Path(*parts[:index])
                text = str(current)
                if text != "/" and text not in created_dirs:
                    args.extend(["--dir", text])
                    created_dirs.add(text)

        for source, dest in agent_ro_mounts(agent, eka_bin_dir):
            ensure_dirs(dest.parent)
            if source.is_dir():
                if str(dest) not in created_dirs:
                    args.extend(["--dir", str(dest)])
                    created_dirs.add(str(dest))
                args += ["--ro-bind", str(source), str(dest)]
            else:
                args += ["--ro-bind", str(source), str(dest)]
    args += [
        "--chdir",
        "/workspace",
        "--setenv",
        "HOME",
        "/home/agent",
        "--setenv",
        "PATH",
        f"{Path.home() / '.pi' / 'agent' / 'bin'}:{Path.home() / '.local' / 'bin'}:{Path.home() / '.npm-global' / 'bin'}:/opt/eikasia/bin:/usr/local/bin:/usr/bin:/bin",
        "--setenv",
        "USER",
        "agent",
        "--setenv",
        "TERM",
        "dumb",
    ]
    for key, value in (extra_env or {}).items():
        args += ["--setenv", key, value]
    args += command
    return args


def agent_command(agent: str, prompt: str, model: str) -> list[str]:
    check_model_allowed(model)
    if agent == "pi":
        return [
            "pi",
            "-p",
            "--mode",
            "json",
            "--no-session",
            "--provider",
            "openai",
            "--model",
            model,
            "--thinking",
            "low",
            "--offline",
            "--",
            prompt,
        ]
    if agent == "opencode":
        return [
            "opencode",
            "run",
            "--standalone",
            "--format",
            "json",
            "--auto",
            "--model",
            f"llmstack/{model}",
            "--print-logs",
            prompt,
        ]
    if agent == "codex":
        return [
            "codex",
            "exec",
            "--json",
            "-m",
            model,
            "--effort",
            "low",
            "-s",
            "workspace-write",
            "--skip-git-repo-check",
            prompt,
        ]
    if agent == "eka":
        return [
            "eka",
            "exec",
            "--json",
            "--ephemeral",
            "--mode",
            "full",
            "--model",
            model,
            "--ask",
            "never",
            prompt,
        ]
    raise ValueError(f"unknown agent {agent}")


def isolation_probe() -> dict:
    bwrap = shutil.which("bwrap")
    if not bwrap:
        return {"ok": False, "reason": "bwrap missing"}
    home = str(Path.home())
    repo = str(ROOT.parents[1])
    probe = (
        "import os, socket, sys\n"
        f"home = os.path.exists({home!r})\n"
        f"repo = os.path.exists({repo!r})\n"
        "net = False\n"
        "try:\n"
        "    s = socket.create_connection(('1.1.1.1', 443), timeout=2)\n"
        "    s.close(); net = True\n"
        "except Exception:\n"
        "    pass\n"
        "sys.exit(1 if (home or repo or net) else 0)\n"
    )
    home_path = str(Path.home())
    repo_path = str(ROOT.parents[1])
    script = (
        "import os,socket,sys\n"
        f"bad = os.path.exists({home_path!r}) or os.path.exists({repo_path!r})\n"
        "try:\n"
        "    s=socket.create_connection(('1.1.1.1',443),timeout=2); s.close(); bad=True\n"
        "except Exception:\n"
        "    pass\n"
        "sys.exit(1 if bad else 0)\n"
    )
    cmd = [
        bwrap,
        "--unshare-all",
        "--clearenv",
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/bin",
        "/bin",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind",
        "/lib64",
        "/lib64",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "/usr/bin/python3",
        "-c",
        script,
    ]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        return {"ok": p.returncode == 0, "exit": p.returncode}
    except Exception as exc:
        return {"ok": False, "reason": type(exc).__name__}


def environment_check(cfg: dict, host_config: Path) -> dict:
    budget = validate_compare_config(cfg)
    checks = {
        "model_allowed": cfg.get("model", ALLOWED_MODEL) == ALLOWED_MODEL,
        "bwrap": isolation_probe(),
        "agents": {},
        "host_config": {"path": str(host_config), "exists": host_config.exists()},
    }
    if host_config.exists():
        try:
            p = load_host_provider(host_config)
            checks["host_config"].update(
                {
                    "provider": p["name"],
                    "credential_present": True,
                    "credential_redacted": True,
                }
            )
        except Exception as exc:
            checks["host_config"]["error"] = redact(str(exc))
    for name in ALLOWED_AGENTS:
        path = shutil.which(name)
        checks["agents"][name] = {"path": path, "present": path is not None}
    return {
        "ok": checks["model_allowed"]
        and checks["bwrap"]["ok"]
        and all(a["present"] for a in checks["agents"].values()),
        "budget": budget.__dict__,
        "checks": checks,
    }


def verifier_result(
    task: dict,
    workspace: Path,
    python: str,
    timeout: float = 60,
    hidden_dir: Path | None = None,
) -> dict:
    hidden = hidden_dir or (ROOT / task["hidden"])
    if not hidden.exists():
        return {"ok": False, "error": "hidden verifier missing"}
    env = {"PYTHONDONTWRITEBYTECODE": "1", "WORKSPACE_SRC": str(workspace / "src")}
    try:
        # Run the verifier from its private location; never copy it into the
        # workspace visible to the agent.
        p = subprocess.run(
            [python, str(hidden)],
            cwd=workspace,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return {
            "ok": p.returncode == 0,
            "exit": p.returncode,
            "stdout": redact(p.stdout),
            "stderr": redact(p.stderr),
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "exit": 124, "error": "verify timeout"}
    finally:
        pass


def classify_result(
    exit_code: int,
    timed_out: bool,
    passed: bool,
    infra_error: bool,
    budget_triggered: bool,
) -> str:
    if budget_triggered:
        return "budget"
    if timed_out:
        return "timeout"
    if infra_error:
        return "infra"
    return "pass" if passed else "fail"


def write_reports(results: list[dict], out: Path, meta: dict) -> None:
    out.mkdir(parents=True, exist_ok=True)
    summary = {
        "meta": meta,
        "attempts": len(results),
        "passed": sum(1 for r in results if r["outcome"] == "pass"),
        "failed": sum(1 for r in results if r["outcome"] == "fail"),
        "timeouts": sum(1 for r in results if r["outcome"] == "timeout"),
        "infra": sum(1 for r in results if r["outcome"] == "infra"),
        "budget": sum(1 for r in results if r["outcome"] == "budget"),
        "results": results,
    }
    (out / "results.json").write_text(json.dumps(summary, indent=2) + "\n")
    with (out / "results.csv").open("w", newline="") as fh:
        keys = [
            "agent",
            "task",
            "attempt",
            "outcome",
            "exit",
            "wall_seconds",
            "requests",
            "input_tokens",
            "output_tokens",
            "usage_missing",
            "request_errors",
            "budget_triggered",
            "budget_reason",
        ]
        w = csv.DictWriter(fh, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        for r in results:
            w.writerow(r)
    lines = [
        "# Cross-agent comparison",
        "",
        f"Model: `{meta.get('model')}`",
        f"Attempts: {len(results)}",
        "",
        "| Agent | Task | Attempt | Outcome | Wall s | Requests | In tok | Out tok | Usage missing |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in results:
        lines.append(
            f"| {r['agent']} | {r['task']} | {r['attempt']} | {r['outcome']} | {r['wall_seconds']} | {r['requests']} | {r['input_tokens']} | {r['output_tokens']} | {r['usage_missing']} |"
        )
    (out / "results.md").write_text("\n".join(lines) + "\n")
    (out / "summary.json").write_text(
        json.dumps({k: v for k, v in summary.items() if k != "results"}, indent=2)
        + "\n"
    )


def dry_run_plan(cfg: dict, manifest: dict) -> dict:
    budget = validate_compare_config(cfg)
    tasks = task_allowlist(manifest, cfg.get("tasks"))
    agents = cfg.get("agents") or list(ALLOWED_AGENTS)
    for a in agents:
        if a not in ALLOWED_AGENTS:
            raise ValueError(f"unknown agent {a}")
    return {
        "model": cfg.get("model", ALLOWED_MODEL),
        "attempts": budget.attempts,
        "agents": agents,
        "tasks": [t["id"] for t in tasks],
        "budgets": budget.__dict__,
        "commands": {
            a: agent_command(a, "<prompt>", cfg.get("model", ALLOWED_MODEL))
            for a in agents
        },
    }


RELAY_SCRIPT = r"""import socket, sys, threading, subprocess
unix_path, port = sys.argv[1], int(sys.argv[2])
command = sys.argv[4:]
def pipe(a, b):
    try:
        while True:
            data = a.recv(65536)
            if not data:
                break
            b.sendall(data)
    except OSError:
        pass
    try:
        b.shutdown(socket.SHUT_WR)
    except OSError:
        pass
def handle(conn):
    upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        upstream.connect(unix_path)
        threading.Thread(target=pipe, args=(conn, upstream), daemon=True).start()
        pipe(upstream, conn)
    finally:
        conn.close()
        upstream.close()
listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(("127.0.0.1", port))
listener.listen(64)
def accept_loop():
    while True:
        conn, _ = listener.accept()
        threading.Thread(target=handle, args=(conn,), daemon=True).start()
threading.Thread(target=accept_loop, daemon=True).start()
raise SystemExit(subprocess.call(command))
"""


def write_agent_config(path: Path, port: int) -> None:
    path.write_text(
        "[providers.openai]\n"
        "default = true\n"
        f'base_url = "http://127.0.0.1:{port}/v1"\n'
        f'model = "{ALLOWED_MODEL}"\n'
        'api_key = "runner-placeholder-key"\n'
        "\n[provider_runtime]\n"
        "timeout_secs = 30\n"
    )


def run_attempt(
    agent: str,
    task: dict,
    budget: Budget,
    *,
    fake_cli: list[str] | None = None,
    timeout: float | None = None,
    attempt: int = 1,
) -> dict:
    """Run one attempt in a fresh workspace copy; hidden tests stay outside."""
    check_model_allowed(ALLOWED_MODEL)
    if agent not in ALLOWED_AGENTS:
        raise ValueError(f"unknown agent {agent}")
    prompt = (ROOT / task["prompt_file"]).read_text()
    with tempfile.TemporaryDirectory(prefix="eikasia-compare-attempt-") as td:
        root = Path(td)
        workspace = root / "workspace"
        copy_workspace(task, workspace)
        home = root / "home"
        home.mkdir()
        tmp = root / "tmp"
        tmp.mkdir()
        cfg = root / "config.toml"
        write_agent_config(cfg, 1)
        cmd = (fake_cli or []) + agent_command(agent, prompt, ALLOWED_MODEL)
        env = {
            "HOME": str(home),
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "TERM": "dumb",
            "EIKASIA_CONFIG": str(cfg),
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        started = time.monotonic()
        timed_out = False
        try:
            proc = subprocess.run(
                cmd,
                cwd=workspace,
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout or budget.max_attempt_seconds,
            )
            exit_code = proc.returncode
            stdout, stderr = redact(proc.stdout), redact(proc.stderr)
        except subprocess.TimeoutExpired:
            timed_out = True
            exit_code = 124
            stdout, stderr = "", "timeout"
        wall = round(time.monotonic() - started, 3)
        verify = verifier_result(task, workspace, sys.executable, timeout=60)
        outcome = classify_result(
            exit_code, timed_out, verify["ok"], exit_code == 127, False
        )
        usage = {
            "requests": None,
            "input_tokens": None,
            "output_tokens": None,
            "usage_missing": 0,
            "request_errors": 0,
            "first_response_ms": None,
            "budget_triggered": False,
            "budget_reason": None,
        }
        return {
            "agent": agent,
            "task": task["id"],
            "attempt": attempt,
            "outcome": outcome,
            "exit": exit_code,
            "wall_seconds": wall,
            "verify_ok": verify["ok"],
            "stdout": stdout,
            "stderr": stderr,
            **usage,
        }


def prepare_private_configs(agent: str, home: Path, port: int) -> dict[str, str]:
    base = f"http://127.0.0.1:{port}/v1"
    key = "placeholder"
    env: dict[str, str] = {}
    if agent == "pi":
        d = home / "pi-agent"
        d.mkdir(parents=True, exist_ok=True)
        (d / "models.json").write_text(
            json.dumps(
                {
                    "providers": {
                        "openai": {
                            "baseUrl": base,
                            "api": "openai-completions",
                            "apiKey": key,
                            "models": [{"id": ALLOWED_MODEL}],
                        }
                    }
                }
            )
        )
        (d / "settings.json").write_text(
            json.dumps(
                {
                    "defaultProvider": "openai",
                    "defaultModel": ALLOWED_MODEL,
                    "defaultThinkingLevel": "low",
                }
            )
        )
        env["PI_CODING_AGENT_DIR"] = "/home/agent/pi-agent"
    elif agent == "codex":
        d = home / "codex-home"
        d.mkdir(parents=True, exist_ok=True)
        (d / "config.toml").write_text(
            'model = "%s"\nmodel_provider = "p"\napproval_policy = "never"\nmodel_catalog_json = "/home/agent/codex-home/models.json"\n[model_providers.p]\nname = "p"\nbase_url = "%s"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n'
            % (ALLOWED_MODEL, base)
        )
        (d / "auth.json").write_text(json.dumps({"OPENAI_API_KEY": key}))
        catalog = {
            "models": [
                {
                    "slug": ALLOWED_MODEL,
                    "display_name": ALLOWED_MODEL,
                    "description": ALLOWED_MODEL,
                    "base_instructions": "You are Codex, a coding agent. Use the provided tools to inspect and edit the workspace.",
                    "default_reasoning_level": "low",
                    "supported_reasoning_levels": [
                        {"effort": "low", "description": "low"}
                    ],
                    "shell_type": "shell_command",
                    "visibility": "list",
                    "supported_in_api": True,
                    "priority": 1,
                    "context_window": 128000,
                    "max_context_window": 128000,
                    "auto_compact_token_limit": 100000,
                    "supports_parallel_tool_calls": True,
                    "supports_reasoning_summaries": False,
                    "support_verbosity": False,
                    "truncation_policy": {"mode": "tokens", "limit": 10000},
                    "experimental_supported_tools": [],
                }
            ]
        }
        (d / "models.json").write_text(json.dumps(catalog))
        env.update(
            {
                "CODEX_HOME": "/home/agent/codex-home",
                "OPENAI_API_KEY": key,
                "CODEX_MODEL_CATALOG_JSON": "/home/agent/codex-home/models.json",
            }
        )
    elif agent == "opencode":
        c = home / "opencode-config" / "opencode"
        c.mkdir(parents=True, exist_ok=True)
        provider_entry = {
            "name": "LLMStack",
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": {"baseURL": base, "apiKey": key},
            "discovery": {"format": "openai"},
        }
        (c / "opencode.json").write_text(
            json.dumps(
                {
                    "autoupdate": False,
                    "share": "manual",
                    "default_agent": "build",
                    "permission": "allow",
                    "providers": {"llmstack": provider_entry},
                }
            )
        )
        (home / "opencode-models.json").write_text(
            json.dumps(
                {
                    "llmstack": {
                        "id": "llmstack",
                        "name": "LLMStack",
                        "env": [],
                        "npm": "@opencode/ai/providers/openai-compatible",
                        "api": base,
                        "models": {
                            ALLOWED_MODEL: {
                                "id": ALLOWED_MODEL,
                                "name": ALLOWED_MODEL,
                                "type": "chat",
                                "tool_call": True,
                                "reasoning": True,
                                "temperature": True,
                                "release_date": "2025-01-01",
                                "cost": {"input": 0, "output": 0},
                                "limit": {"context": 128000, "output": 8192},
                                "modalities": {
                                    "input": ["text"],
                                    "output": ["text"],
                                },
                            }
                        },
                    }
                }
            )
        )
        env.update(
            {
                "XDG_CONFIG_HOME": "/home/agent/opencode-config",
                "XDG_DATA_HOME": "/home/agent/opencode-data",
                "XDG_STATE_HOME": "/home/agent/opencode-state",
                "XDG_CACHE_HOME": "/home/agent/opencode-cache",
                "OPENCODE_DISABLE_MODELS_FETCH": "1",
                "OPENCODE_DISABLE_AUTOUPDATE": "1",
                "OPENCODE_MODELS_PATH": "/home/agent/opencode-models.json",
            }
        )
    elif agent == "eka":
        (home / "eikasia-config.toml").write_text(
            '[providers.local]\ndefault = true\nbase_url = "%s"\nmodel = "%s"\napi_key = "%s"\n\n[provider_runtime]\ntimeout_secs = 120\nretry_attempts = 0\nretry_window_secs = 0\n'
            % (base, ALLOWED_MODEL, key)
        )
        env.update(
            {
                "EIKASIA_CONFIG": "/home/agent/eikasia-config.toml",
                "EIKASIA_CONFIG_DIR": "/home/agent/eikasia",
                "EIKASIA_DATA_DIR": "/home/agent/eikasia-data",
                "EIKASIA_SOCKET": "/home/agent/eikasia.sock",
            }
        )
    return env


def run_isolated_attempt(
    agent: str,
    task: dict,
    budget: Budget,
    broker: BudgetBroker,
    bin_dir: Path,
    relay_port: int,
    attempt: int = 1,
) -> dict:
    """Run one attempt inside bwrap with the Unix-socket budget broker."""
    prompt = (ROOT / task["prompt_file"]).read_text()
    broker.begin_attempt()
    with tempfile.TemporaryDirectory(prefix="eikasia-compare-bwrap-") as td:
        root = Path(td)
        workspace = root / "workspace"
        copy_workspace(task, workspace)
        home = root / "home"
        home.mkdir()
        tmp = root / "tmp"
        tmp.mkdir()
        sock_dir = root / "broker"
        sock_dir.mkdir()
        (sock_dir / "relay.py").write_text(RELAY_SCRIPT)
        cfg = root / "config.toml"
        write_agent_config(cfg, relay_port)
        extra_env = prepare_private_configs(agent, home, relay_port)
        if agent == "eka":
            script = (
                "eikasiad --socket /home/agent/eikasia.sock --data-dir /home/agent/eikasia-data "
                "--config /home/agent/eikasia-config.toml >/dev/null 2>&1 & d=$!; "
                "for i in $(seq 1 100); do [ -S /home/agent/eikasia.sock ] && break; sleep 0.1; done; "
                f'eka exec --json --ephemeral --mode full --model {ALLOWED_MODEL} --ask never -- "$1"; '
                "rc=$?; kill $d 2>/dev/null; exit $rc"
            )
            inner = ["sh", "-c", script, "sh", prompt]
        else:
            inner = agent_command(agent, prompt, ALLOWED_MODEL)
        relay = [
            "python3",
            "/run/broker/relay.py",
            "/run/broker.sock",
            str(relay_port),
            "--",
        ] + inner
        cmd = bwrap_argv(
            workspace,
            home,
            tmp,
            bin_dir,
            cfg,
            sock_dir,
            relay,
            broker_socket=broker.socket_path,
            agent=agent,
            eka_bin_dir=ROOT.parents[1] / "target" / "debug",
            extra_env=extra_env,
        )
        started = time.monotonic()
        timed_out = False
        stdout = stderr = ""
        proc = subprocess.Popen(
            cmd,
            cwd=workspace,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        try:
            out, err = proc.communicate(timeout=budget.max_attempt_seconds)
            exit_code = proc.returncode
            stdout, stderr = redact(out), redact(err)
        except subprocess.TimeoutExpired as exc:
            timed_out = True
            exit_code = 124
            try:
                os.killpg(proc.pid, 15)
                out, err = proc.communicate(timeout=5)
            except Exception:
                os.killpg(proc.pid, 9)
                out, err = proc.communicate()
            partial_out = (
                exc.stdout if isinstance(exc.stdout, str) else (exc.output or "")
            )
            partial_err = exc.stderr if isinstance(exc.stderr, str) else ""
            stdout = redact(partial_out or out or "")
            stderr = redact((partial_err or err or "") + "\ntimeout")
        wall = round(time.monotonic() - started, 3)
        verify = verifier_result(task, workspace, sys.executable, timeout=60)
        usage = broker.attempt_report()
        outcome = classify_result(
            exit_code,
            timed_out,
            verify["ok"],
            exit_code == 127,
            usage["budget_triggered"],
        )
        return {
            "agent": agent,
            "task": task["id"],
            "attempt": attempt,
            "outcome": outcome,
            "exit": exit_code,
            "wall_seconds": wall,
            "verify_ok": verify["ok"],
            "verify_exit": verify.get("exit"),
            "verify_output": (verify.get("stdout", "") + verify.get("stderr", ""))[
                -2000:
            ],
            "stdout": stdout[-2000:],
            "stderr": stderr[-2000:],
            **usage,
        }


def run_suite(cfg: dict, manifest: dict, output: Path, host_config: Path) -> int:
    budget = validate_compare_config(cfg)
    tasks = task_allowlist(manifest, cfg.get("tasks"))
    agents = cfg.get("agents") or list(ALLOWED_AGENTS)
    for agent in agents:
        if agent not in ALLOWED_AGENTS:
            raise ValueError(f"unknown agent {agent}")
    env_check = environment_check(cfg, host_config)
    if not env_check["ok"]:
        print(
            json.dumps(
                {"error": "environment check failed", "checks": env_check["checks"]},
                indent=2,
            ),
            file=sys.stderr,
        )
        return 1
    provider = load_host_provider(host_config)
    metrics = Metrics()
    with tempfile.TemporaryDirectory(prefix="eikasia-compare-broker-") as td:
        socket_path = Path(td) / "broker.sock"
        broker = BudgetBroker(provider, budget, metrics, socket_path)
        broker.start()
        results: list[dict] = []
        started = time.monotonic()
        try:
            for task in tasks:
                for agent in agents:
                    for attempt in range(1, budget.attempts + 1):
                        if (
                            metrics.budget_triggered
                            or time.monotonic() - started >= budget.max_total_seconds
                        ):
                            if not metrics.budget_triggered:
                                metrics.budget_triggered = True
                                metrics.budget_reason = "total_seconds"
                            break
                        port = 18000 + ((len(results) + 1) % 1000)
                        result = run_isolated_attempt(
                            agent,
                            task,
                            budget,
                            broker,
                            ROOT.parents[1] / "target" / "debug",
                            port,
                            attempt,
                        )
                        results.append(result)
                        attempts_dir = output / "attempts"
                        attempts_dir.mkdir(parents=True, exist_ok=True)
                        (
                            attempts_dir / f"{agent}-{task['id']}-{attempt}.json"
                        ).write_text(json.dumps(result, indent=2) + "\n")
                        if result["outcome"] == "budget":
                            break
                    if metrics.budget_triggered:
                        break
                if metrics.budget_triggered:
                    break
        finally:
            broker.stop()
    meta = {
        "model": ALLOWED_MODEL,
        "reasoning_effort": budget.reasoning_effort,
        "attempts_per_task": budget.attempts,
        "budget": budget.__dict__,
        "usage": broker.usage_report(),
    }
    write_reports(results, output, meta)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--config", default=str(ROOT / "config.example.json"))
    ap.add_argument(
        "--check",
        action="store_true",
        help="check binaries, bwrap, model allowlist and host credentials without running",
    )
    ap.add_argument(
        "--dry-run",
        action="store_true",
        help="print the fixed run plan without executing agents",
    )
    ap.add_argument(
        "--run",
        action="store_true",
        help="execute the configured comparison; requires explicit authorization",
    )
    ap.add_argument(
        "--output", default=str(ROOT.parents[1] / "target" / "agent-comparison")
    )
    ap.add_argument(
        "--host-config",
        default=str(Path.home() / ".config" / "eikasia" / "config.toml"),
    )
    args = ap.parse_args()
    try:
        cfg = json.loads(Path(args.config).read_text())
        manifest = load_manifest()
        budget = validate_compare_config(cfg)
    except Exception as exc:
        print(f"config error: {redact(str(exc))}", file=sys.stderr)
        return 2
    if args.check:
        result = environment_check(cfg, Path(args.host_config))
        print(json.dumps(result, indent=2))
        return 0 if result["ok"] else 1
    if args.dry_run:
        try:
            print(json.dumps(dry_run_plan(cfg, manifest), indent=2))
        except Exception as exc:
            print(f"error: {redact(str(exc))}", file=sys.stderr)
            return 2
        return 0
    if os.environ.get("COMPARE_OFFLINE_ONLY") == "1":
        print(
            "offline-only mode: real runs disabled without explicit authorization",
            file=sys.stderr,
        )
        return 3
    if args.run:
        try:
            return run_suite(cfg, manifest, Path(args.output), Path(args.host_config))
        except Exception as exc:
            print(f"run error: {redact(str(exc))}", file=sys.stderr)
            return 1
    print("nothing to do; use --dry-run, --check, or explicit --run", file=sys.stderr)
    return 3


if __name__ == "__main__":
    raise SystemExit(main())
