#!/usr/bin/env python3
"""Offline tests for the comparison runner: fake CLIs and local mock broker."""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("compare_runner", ROOT / "runner.py")
runner = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules[spec.name] = runner
spec.loader.exec_module(runner)

MANIFEST = runner.load_manifest()
TASK = MANIFEST["tasks"][0]  # bug_median_even


class FakeCLI:
    """Executable script that records argv/env and acts as pi/opencode/codex/eka."""

    def __init__(self, body: str):
        self.dir = Path(tempfile.mkdtemp(prefix="eikasia-fake-cli-"))
        self.path = self.dir / "fake_cli"
        self.path.write_text("#!/bin/sh\n" + body + "\n")
        self.path.chmod(0o755)

    def cleanup(self):
        shutil.rmtree(self.dir, ignore_errors=True)


class RunnerTests(unittest.TestCase):
    def test_model_allowlist_and_config(self):
        runner.check_model_allowed("deepseek/deepseek-v4.1-flash")
        runner.check_model_allowed("openai/deepseek/deepseek-v4.1-flash")
        for bad in ("gpt-5", "deepseek/deepseek-v4-flash", ""):
            with self.assertRaises(ValueError):
                runner.check_model_allowed(bad)
        cfg = json.loads((ROOT / "config.example.json").read_text())
        budget = runner.validate_compare_config(cfg)
        self.assertEqual(budget.attempts, 1)
        self.assertEqual(budget.reasoning_effort, "low")
        cfg["attempts"] = 3
        self.assertEqual(runner.validate_compare_config(cfg).attempts, 3)
        cfg["reasoning_effort"] = "high"
        with self.assertRaises(ValueError):
            runner.validate_compare_config(cfg)

    def test_task_allowlist_is_strict(self):
        ids = [
            t["id"]
            for t in runner.task_allowlist(MANIFEST, "bug_median_even,edge_slugify")
        ]
        self.assertEqual(ids, ["bug_median_even", "edge_slugify"])
        with self.assertRaises(ValueError):
            runner.task_allowlist(MANIFEST, "nope")

    def test_commands_have_no_invented_flags(self):
        prompt = "PROMPT"
        for agent in runner.ALLOWED_AGENTS:
            cmd = runner.agent_command(agent, prompt, runner.ALLOWED_MODEL)
            self.assertIn(
                runner.ALLOWED_MODEL,
                " ".join(cmd).replace("openai/" + runner.ALLOWED_MODEL, runner.ALLOWED_MODEL).replace("llmstack/" + runner.ALLOWED_MODEL, runner.ALLOWED_MODEL),
            )
            self.assertTrue(cmd[0] in ("pi", "opencode", "codex", "eka"))
            self.assertIn(prompt, cmd)
        with self.assertRaises(ValueError):
            runner.agent_command("pi", prompt, "other/model")

    def test_pi_command_is_offline_and_fixed_model(self):
        cmd = runner.agent_command("pi", "PROMPT", runner.ALLOWED_MODEL)
        self.assertIn("--offline", cmd)
        self.assertIn("-p", cmd)
        self.assertEqual(cmd[cmd.index("--model") + 1], runner.ALLOWED_MODEL)

    def test_opencode_command_matches_private_provider(self):
        cmd = runner.agent_command("opencode", "PROMPT", runner.ALLOWED_MODEL)
        self.assertIn(f"llmstack/{runner.ALLOWED_MODEL}", cmd)
        self.assertIn("--standalone", cmd)
        self.assertIn("--format", cmd)
        self.assertNotIn("openai/", " ".join(cmd))

    def test_opencode_private_config_uses_provider_key(self):
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            env = runner.prepare_private_configs("opencode", Path(td), 18001)
            cfg = json.loads((Path(td) / "opencode-config" / "opencode" / "opencode.json").read_text())
            self.assertIn("providers", cfg)
            self.assertIn("llmstack", cfg["providers"])
            self.assertNotIn("provider", cfg)
            self.assertEqual(cfg["providers"]["llmstack"]["package"], "@opencode/ai/providers/openai-compatible")
            self.assertEqual(cfg["providers"]["llmstack"]["discovery"], {"format": "openai"})
            self.assertIn("XDG_CONFIG_HOME", env)

    def test_dry_run_plan(self):
        cfg = json.loads((ROOT / "config.example.json").read_text())
        plan = runner.dry_run_plan(cfg, MANIFEST)
        self.assertEqual(plan["model"], runner.ALLOWED_MODEL)
        self.assertEqual(plan["attempts"], 1)
        self.assertIn("eka", plan["commands"])

    def test_fake_cli_success_and_hidden_isolation(self):
        fake = FakeCLI('echo \'{"type":"result"}\'\nexit 0')
        try:
            budget = runner.validate_compare_config({"max_attempt_seconds": 10})
            # Fake CLI does not fix the bug, so hidden verifier must fail.
            result = runner.run_attempt("pi", TASK, budget, fake_cli=[str(fake.path)])
            self.assertEqual(result["outcome"], "fail")
            self.assertEqual(result["exit"], 0)
            self.assertFalse(result["verify_ok"])
            # Hidden verifier must never be copied into the workspace visible to an agent.
            seen = Path(tempfile.mkdtemp(prefix="eikasia-hidden-check-")) / "workspace"
            try:
                runner.copy_workspace(TASK, seen)
                self.assertFalse((seen / "hidden").exists())
                self.assertFalse((seen / "test_hidden.py").exists())
            finally:
                shutil.rmtree(seen, ignore_errors=True)
        finally:
            fake.cleanup()

    def test_fake_cli_reference_solution_passes(self):
        sol = ROOT / TASK["solution"]
        code = (sol / "src/stats_tools.py").read_text()
        body = (
            "python3 - <<'EOF'\n"
            "from pathlib import Path\n"
            "src = Path('src/stats_tools.py')\n"
            f"src.write_text({code!r})\n"
            "EOF\n"
            "exit 0"
        )
        fake = FakeCLI(body)
        try:
            budget = runner.validate_compare_config({"max_attempt_seconds": 10})
            result = runner.run_attempt("pi", TASK, budget, fake_cli=[str(fake.path)])
            self.assertEqual(result["outcome"], "pass", result)
            self.assertTrue(result["verify_ok"])
        finally:
            fake.cleanup()

    def test_timeout_is_classified(self):
        fake = FakeCLI("sleep 2")
        try:
            budget = runner.validate_compare_config({"max_attempt_seconds": 1})
            result = runner.run_attempt(
                "eka", TASK, budget, fake_cli=[str(fake.path)], timeout=0.2
            )
            self.assertEqual(result["outcome"], "timeout")
            self.assertEqual(result["exit"], 124)
        finally:
            fake.cleanup()

    def test_budget_limits(self):
        budget = runner.Budget(
            max_requests=1,
            max_input_tokens=100,
            max_output_tokens=100,
            max_attempt_seconds=10,
            max_total_seconds=10,
            max_total_tokens=1000,
        )
        metrics = runner.Metrics()
        provider = {"name": "mock", "base_url": "http://127.0.0.1:1/v1", "api_key": "k"}
        b = runner.BudgetBroker(
            provider, budget, metrics, Path(tempfile.mkdtemp()) / "s.sock"
        )
        status, _, _ = b.handle_json("/v1/models", None, {})
        self.assertEqual(status, 200)
        status, _, payload = b.handle_json(
            "/v1/chat/completions", {"model": runner.ALLOWED_MODEL}, {}
        )
        self.assertEqual(status, 429)
        self.assertIn(b"budget exceeded", payload)
        self.assertTrue(metrics.budget_triggered)
        self.assertEqual(metrics.budget_reason, "requests")
        self.assertIsNone(b.usage_report()["input_tokens"])

    def test_mock_broker_records_usage_and_missing_usage(self):
        # tiny local HTTP upstream: returns one SSE response with usage and one without.
        import http.server

        class H(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            count = 0

            def log_message(self, format, *args):
                return

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                self.rfile.read(n)
                H.count += 1
                if H.count == 1:
                    body = b'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":12,"completion_tokens":3,"cache_read_tokens":2,"reasoning_tokens":1}}\n\ndata: [DONE]\n\n'
                else:
                    body = b'data: {"choices":[{"delta":{"content":"no usage"}}]}\n\ndata: [DONE]\n\n'
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        upstream = http.server.HTTPServer(("127.0.0.1", 0), H)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        try:
            budget = runner.Budget(
                max_requests=10,
                max_input_tokens=1000,
                max_output_tokens=1000,
                max_attempt_seconds=10,
                max_total_seconds=10,
                max_total_tokens=2000,
            )
            metrics = runner.Metrics()
            sock = Path(tempfile.mkdtemp()) / "broker.sock"
            b = runner.BudgetBroker(
                {
                    "name": "mock",
                    "base_url": f"http://127.0.0.1:{upstream.server_port}/v1",
                    "api_key": "test",
                },
                budget,
                metrics,
                sock,
            )
            b.start()
            try:
                for _ in range(2):
                    req = {
                        "model": runner.ALLOWED_MODEL,
                        "messages": [{"role": "user", "content": "hi"}],
                        "stream": True,
                    }
                    import urllib.request

                    status, headers, payload = b.handle_json(
                        "/v1/chat/completions", req, {}
                    )
                    self.assertEqual(status, 200)
            finally:
                b.stop()
                upstream.shutdown()
                upstream.server_close()
            report = b.usage_report()
            self.assertEqual(report["input_tokens"], 12)
            self.assertEqual(report["output_tokens"], 3)
            self.assertEqual(report["cache_read_tokens"], 2)
            self.assertEqual(report["reasoning_tokens"], 1)
            self.assertEqual(report["usage_missing"], 1)
            self.assertEqual(report["requests"], 2)
            self.assertIsNotNone(report["first_response_ms"])
        finally:
            upstream.server_close()

    def test_codex_command_and_private_config(self):
        cmd = runner.agent_command("codex", "PROMPT", runner.ALLOWED_MODEL)
        self.assertEqual(cmd[0], "codex")
        self.assertIn("--json", cmd)
        self.assertIn(runner.ALLOWED_MODEL, cmd)
        with tempfile.TemporaryDirectory() as td:
            env = runner.prepare_private_configs("codex", Path(td), 18001)
            cfg = (Path(td) / "codex-home" / "config.toml").read_text()
            self.assertIn('model_provider = "p"', cfg)
            self.assertIn('wire_api = "responses"', cfg)
            self.assertIn('approval_policy = "never"', cfg)
            self.assertIn('model_catalog_json = "/home/agent/codex-home/models.json"', cfg)
            catalog = json.loads((Path(td) / "codex-home" / "models.json").read_text())
            self.assertEqual(catalog["models"][0]["slug"], runner.ALLOWED_MODEL)
            self.assertEqual(env["CODEX_HOME"], "/home/agent/codex-home")

    def test_responses_usage_nested_is_extracted(self):
        budget = runner.Budget(
            max_requests=2, max_input_tokens=1000, max_output_tokens=1000,
            max_attempt_seconds=10, max_total_seconds=10, max_total_tokens=2000,
        )
        metrics = runner.Metrics()
        provider = {"name": "mock", "base_url": "http://127.0.0.1:1/v1", "api_key": "k"}
        b = runner.BudgetBroker(provider, budget, metrics, Path("/tmp/unused-codex-broker.sock"))
        sse = (
            'data: {"type":"response.completed","response":{"usage":{'
            '"input_tokens":10,"output_tokens":3,'
            '"input_tokens_details":{"cached_tokens":4},'
            '"output_tokens_details":{"reasoning_tokens":1}}}}\n\n'
        ).encode()
        b._extract_usage(sse, "text/event-stream")
        self.assertEqual(metrics.usage_missing, 0)
        self.assertEqual(metrics.input_tokens, 10)
        self.assertEqual(metrics.output_tokens, 3)
        self.assertEqual(metrics.cache_read_tokens, 4)
        self.assertEqual(metrics.reasoning_tokens, 1)

    def test_broker_models_response_is_openai_compatible(self):
        budget = runner.Budget(
            max_requests=2, max_input_tokens=100, max_output_tokens=100,
            max_attempt_seconds=10, max_total_seconds=10, max_total_tokens=1000,
        )
        metrics = runner.Metrics()
        provider = {"name": "mock", "base_url": "http://127.0.0.1:1/v1", "api_key": "k"}
        b = runner.BudgetBroker(provider, budget, metrics, __import__("pathlib").Path("/tmp/unused-broker.sock"))
        status, _, payload = b.handle_json("/v1/models", None, {})
        self.assertEqual(status, 200)
        body = json.loads(payload)
        self.assertEqual(body["object"], "list")
        self.assertEqual(body["data"][0]["id"], runner.ALLOWED_MODEL)
        self.assertEqual(body["data"][0]["object"], "model")

    def test_reports_keep_denominators(self):
        rows = [
            {
                "agent": "pi",
                "task": "t",
                "attempt": 1,
                "outcome": "pass",
                "exit": 0,
                "wall_seconds": 1,
                "requests": 2,
                "input_tokens": 10,
                "output_tokens": 2,
                "usage_missing": 0,
                "request_errors": 0,
                "budget_triggered": False,
                "budget_reason": None,
            },
            {
                "agent": "pi",
                "task": "t",
                "attempt": 2,
                "outcome": "timeout",
                "exit": 124,
                "wall_seconds": 3,
                "requests": 1,
                "input_tokens": None,
                "output_tokens": None,
                "usage_missing": 1,
                "request_errors": 0,
                "budget_triggered": False,
                "budget_reason": None,
            },
        ]
        out = Path(tempfile.mkdtemp(prefix="eikasia-report-"))
        runner.write_reports(rows, out, {"model": runner.ALLOWED_MODEL})
        summary = json.loads((out / "summary.json").read_text())
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["passed"], 1)
        self.assertEqual(summary["timeouts"], 1)
        self.assertTrue((out / "results.csv").exists())
        self.assertTrue((out / "results.md").exists())
        shutil.rmtree(out, ignore_errors=True)

    def test_strict_verifier_result_rejects_missing_hidden(self):
        bad_task = dict(TASK)
        bad_task["hidden"] = "cases/missing/hidden/test_hidden.py"
        res = runner.verifier_result(bad_task, Path(tempfile.mkdtemp()), sys.executable)
        self.assertFalse(res["ok"])

    def test_host_provider_reading_is_redacted(self):
        cfg = Path(tempfile.mkdtemp()) / "config.toml"
        cfg.write_text(
            '[providers.llmstack]\ndefault = true\nbase_url = "https://example.invalid/v1"\nmodel = "deepseek/deepseek-v4.1-flash"\napi_key = "sekrit-value"\n'
        )
        provider = runner.load_host_provider(cfg)
        self.assertEqual(provider["name"], "llmstack")
        self.assertEqual(provider["api_key"], "sekrit-value")
        self.assertNotIn(
            provider["api_key"],
            json.dumps(runner.environment_check({"model": runner.ALLOWED_MODEL}, cfg)),
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
