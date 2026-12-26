"""Pure-logic tests for the Harbor eikasia adapter (no Harbor, no docker)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from evals.harbor import eikasia_agent  # noqa: E402


class RenderConfigTests(unittest.TestCase):
    def test_config_has_provider_and_runtime_tables(self) -> None:
        config = eikasia_agent.render_config(
            base_url="http://127.0.0.1:3210/v1",
            api_key_env="OPENAI_API_KEY",
            model="deepseek/deepseek-v4.1-flash",
            timeout_secs=30,
        )
        self.assertEqual(
            config,
            "[providers.openai]\n"
            "default = true\n"
            'base_url = "http://127.0.0.1:3210/v1"\n'
            'model = "deepseek/deepseek-v4.1-flash"\n'
            'api_key_env = "OPENAI_API_KEY"\n'
            "\n[provider_runtime]\n"
            "timeout_secs = 30\n",
        )

    def test_quotes_in_values_are_escaped(self) -> None:
        config = eikasia_agent.render_config(
            base_url='http://h/"x"',
            api_key_env="K",
            model="m",
        )
        self.assertIn('base_url = "http://h/\\"x\\""', config)


class SessionScriptTests(unittest.TestCase):
    def test_script_starts_daemon_creates_session_and_sends_prompt(self) -> None:
        script = eikasia_agent.eikasia_session_script(
            logs_dir="/logs/agent", mode="full", timeout_sec=120
        )
        self.assertIn("/opt/eikasia/bin/eikasiad", script)
        self.assertIn("EIKASIA_SOCKET", script)
        self.assertIn("--socket", script)
        self.assertIn("/opt/eikasia/config/config.toml", script)
        self.assertIn('new --shared --mode full --cwd "$PWD"', script)
        self.assertIn('send "$EIKASIA_INSTRUCTION"', script)
        self.assertIn("/logs/agent/stdout.log", script)
        self.assertIn("timeout 120", script)
        self.assertIn("trap 'kill $EIKASIAD_PID", script)

    def test_prompt_is_not_interpolated_into_script(self) -> None:
        script = eikasia_agent.eikasia_session_script()
        # The forced command reads the prompt from the environment, so the
        # script text itself carries no instruction payload.
        self.assertIn('"$EIKASIA_INSTRUCTION"', script)
        self.assertNotIn("UNIQUE_PROMPT_SENTINEL", script)


class AgentIdentityTests(unittest.TestCase):
    def test_name_is_eikasia(self) -> None:
        self.assertEqual(eikasia_agent.EikasiaAgent.name(), "eikasia")

    def test_model_connection_uses_openai_chat_completions(self) -> None:
        if not eikasia_agent.HARBOR_AVAILABLE:
            self.skipTest("harbor not installed")
        spec = eikasia_agent.EikasiaAgent.MODEL_CONNECTION
        self.assertEqual(spec.default_provider, "openai")
        self.assertIn(
            eikasia_agent.ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
            spec.supported_api_formats,
        )
        self.assertEqual(
            spec.agent_provider_access.api_key_candidate_names, ["OPENAI_API_KEY"]
        )
        self.assertTrue(eikasia_agent.EikasiaAgent.capabilities.base_url)


if __name__ == "__main__":
    unittest.main()
