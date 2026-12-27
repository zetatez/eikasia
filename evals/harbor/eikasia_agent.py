"""Harbor adapter that runs eikasia inside a task container.

Usage (from the repository root):

    PYTHONPATH=. harbor run -d frontier-harness-eval/frontier-harness-eval@v1.1.0 \
        -a evals.harbor.eikasia_agent:EikasiaAgent -m openai/<model> -l 1

eikasia is a pair of prebuilt Rust binaries (`eikasiad` daemon + `eka` CLI) that speak
OpenAI-compatible chat completions. This adapter uploads them, writes a
provider config pointing at Harbor's resolved model connection, and drives
one session (`eka new` then `eka send`).
"""

from __future__ import annotations

import base64
import shlex
import subprocess
from pathlib import Path
from typing import Any, ClassVar

try:
    from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
    from harbor.agents.capabilities import AgentCapabilities
    from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
    from harbor.environments.base import BaseEnvironment
    from harbor.models.agent.context import AgentContext
    from harbor.models.model_api_format import ModelApiFormat
    from harbor.models.trial.paths import EnvironmentPaths

    HARBOR_AVAILABLE = True
except ImportError:  # pragma: no cover - only without Harbor installed
    HARBOR_AVAILABLE = False

    class BaseInstalledAgent:  # type: ignore[no-redef]
        """Placeholder so the pure helpers import without Harbor."""

    def with_prompt_template(fn):  # type: ignore[no-redef]
        return fn

    ModelConnectionSpec = None  # type: ignore[assignment,misc]
    ProviderAccess = None  # type: ignore[assignment,misc]
    AgentCapabilities = None  # type: ignore[assignment,misc]
    BaseEnvironment = Any  # type: ignore[assignment,misc]
    AgentContext = Any  # type: ignore[assignment,misc]
    ModelApiFormat = None  # type: ignore[assignment,misc]
    EnvironmentPaths = None  # type: ignore[assignment,misc]

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_BIN_DIR = REPO_ROOT / "target" / "local"

CONTAINER_BIN_DIR = "/opt/eikasia/bin"
CONTAINER_CONFIG_DIR = "/opt/eikasia/config"
CONTAINER_CONFIG = f"{CONTAINER_CONFIG_DIR}/config.toml"
CONTAINER_DATA_DIR = "/opt/eikasia/data"
CONTAINER_SOCKET = "/opt/eikasia/eikasia.sock"
DEFAULT_LOGS_DIR = "/logs/agent"

DEFAULT_MODE = "full"
DEFAULT_TIMEOUT_SEC = 3600


def render_config(
    *,
    base_url: str,
    api_key_env: str,
    model: str,
    timeout_secs: int = 600,
) -> str:
    """Minimal `config.toml` that points the daemon at one provider.

    Same table shape as `evals/agent/offline_eval.py::write_config`.
    """
    return (
        "[providers.openai]\n"
        "default = true\n"
        f"base_url = {_toml_str(base_url)}\n"
        f"model = {_toml_str(model)}\n"
        f"api_key_env = {_toml_str(api_key_env)}\n"
        "\n[provider_runtime]\n"
        f"timeout_secs = {int(timeout_secs)}\n"
    )


def _toml_str(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def eikasia_session_script(
    *,
    logs_dir: str = DEFAULT_LOGS_DIR,
    mode: str = DEFAULT_MODE,
    timeout_sec: int = DEFAULT_TIMEOUT_SEC,
    bin_dir: str = CONTAINER_BIN_DIR,
) -> str:
    """Shell script run inside the container: start eikasiad, create a session and
    send the prompt from `$EIKASIA_INSTRUCTION`, then stop eikasiad.

    The prompt travels in an environment variable so quotes, newlines and shell
    metacharacters reach eka verbatim.
    """
    e_cli = shlex.quote(f"{bin_dir}/eka")
    eikasiad = shlex.quote(f"{bin_dir}/eikasiad")
    logs = shlex.quote(logs_dir)
    return (
        "\n".join(
            [
                "set -euo pipefail",
                f"export EIKASIA_SOCKET={shlex.quote(CONTAINER_SOCKET)}",
                f"export EIKASIA_DATA_DIR={shlex.quote(CONTAINER_DATA_DIR)}",
                f"export EIKASIA_CONFIG={shlex.quote(CONTAINER_CONFIG)}",
                "export NO_COLOR=1 TERM=dumb",
                f"mkdir -p {logs}",
                f'{eikasiad} --socket "$EIKASIA_SOCKET" --data-dir "$EIKASIA_DATA_DIR" --config "$EIKASIA_CONFIG"'
                f" >{logs}/eikasiad.log 2>&1 &",
                "EIKASIAD_PID=$!",
                "trap 'kill $EIKASIAD_PID 2>/dev/null || true' EXIT",
                "for _ in $(seq 1 300); do",
                '  [ -S "$EIKASIA_SOCKET" ] && break',
                "  sleep 0.1",
                "done",
                'if [ ! -S "$EIKASIA_SOCKET" ]; then echo "eikasiad did not start" >&2; cat '
                f"{logs}/eikasiad.log >&2 || true; exit 3; fi",
                f'{e_cli} new --shared --mode {shlex.quote(mode)} --cwd "$PWD" --name eikasia'
                f" >{logs}/new.log 2>&1",
                f"set +e",
                f'timeout {int(timeout_sec)} {e_cli} send "$EIKASIA_INSTRUCTION"'
                f" 2>&1 | tee {logs}/stdout.log",
                "status=${PIPESTATUS[0]}",
                "set -e",
                'exit "$status"',
            ]
        )
        + "\n"
    )


MODEL_CONNECTION: Any = None
CAPABILITIES: Any = None
if HARBOR_AVAILABLE:
    MODEL_CONNECTION = ModelConnectionSpec(
        default_provider="openai",
        agent_provider_access=ProviderAccess(
            api_key_candidate_names=["OPENAI_API_KEY"],
            base_url_candidate_names=["OPENAI_BASE_URL"],
        ),
        supported_api_formats=[ModelApiFormat.OPENAI_CHAT_COMPLETIONS],
        default_api_format_by_provider={
            "default": ModelApiFormat.OPENAI_CHAT_COMPLETIONS
        },
    )
    CAPABILITIES = AgentCapabilities(base_url=True)


class EikasiaAgent(BaseInstalledAgent):
    """Installed agent that uploads the eikasia binaries and runs one session."""

    MODEL_CONNECTION: ClassVar[Any] = MODEL_CONNECTION
    capabilities: ClassVar[Any] = CAPABILITIES

    @staticmethod
    def name() -> str:
        return "eikasia"

    def __init__(
        self,
        logs_dir: Path,
        model_name: str | None = None,
        **kwargs: Any,
    ):
        self.bin_dir = Path(kwargs.pop("eikasia_bin_dir", self._default_bin_dir()))
        self.mode = str(kwargs.pop("eikasia_mode", DEFAULT_MODE))
        self.timeout_sec = int(kwargs.pop("eikasia_timeout_sec", DEFAULT_TIMEOUT_SEC))
        super().__init__(logs_dir, model_name=model_name, **kwargs)

    @staticmethod
    def _default_bin_dir() -> Path:
        return DEFAULT_BIN_DIR

    def version(self) -> str | None:
        eikasia = self.bin_dir / "eka"
        if not eikasia.is_file():
            return None
        try:
            out = subprocess.run(
                [str(eikasia), "--version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
        except OSError:
            return None
        return out.stdout.strip() or None

    def get_version_command(self) -> str | None:
        return f"{shlex.quote(CONTAINER_BIN_DIR)}/eka --version"

    async def install(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(
            environment,
            command=f"mkdir -p {shlex.quote(CONTAINER_BIN_DIR)}",
        )
        for binary in ("eka", "eikasiad"):
            source = self.bin_dir / binary
            if not source.is_file():
                raise RuntimeError(
                    f"missing {source}; build it with `cargo build --profile local`"
                )
            await environment.upload_file(source, f"{CONTAINER_BIN_DIR}/{binary}")
        await self.exec_as_root(
            environment,
            command=(
                f"chmod +x {shlex.quote(CONTAINER_BIN_DIR)}/eka"
                f" {shlex.quote(CONTAINER_BIN_DIR)}/eikasiad"
            ),
        )
        # The binaries are dynamically linked against glibc. A musl/Alpine task
        # image cannot start them; fail here with the real reason instead of
        # letting `eka new` fail obscurely during the trial.
        probe = await self.exec_as_root(
            environment,
            command=f"{shlex.quote(CONTAINER_BIN_DIR)}/eka --version",
        )
        if getattr(probe, "return_code", 0) != 0:
            raise RuntimeError(
                "uploaded eikasia binary cannot run in this task image "
                "(glibc-linked; musl images such as Alpine need a static build). "
                f"eka --version stderr: {(getattr(probe, 'stderr', '') or '').strip()[:400]}"
            )

    async def configure(self, environment: BaseEnvironment) -> None:
        connection = self.model_connection
        base_url = (
            connection.execution_base_url
            or connection.candidate_base_url
            or "https://api.openai.com/v1"
        )
        model_id = connection.model_id or self.model_name or ""
        api_key_env = connection.api_key_destination_name or "OPENAI_API_KEY"
        config = render_config(
            base_url=base_url,
            api_key_env=api_key_env,
            model=model_id,
        )
        for path in (CONTAINER_CONFIG_DIR, CONTAINER_DATA_DIR):
            await self.exec_as_root(
                environment,
                command=f"mkdir -p {shlex.quote(path)}",
            )
        # A task image may run commands as a non-root user; keep the uploaded
        # config and the daemon state writable so eikasia can start there.
        await self.exec_as_root(
            environment,
            command=(
                f"chmod -R a+rX {shlex.quote(CONTAINER_BIN_DIR)}"
                f" {shlex.quote(CONTAINER_CONFIG_DIR)}"
                f" && chmod 0777 {shlex.quote(CONTAINER_DATA_DIR)}"
            ),
        )
        encoded = base64.b64encode(config.encode()).decode()
        await self.exec_as_root(
            environment,
            command=(
                f"printf %s {shlex.quote(encoded)} | base64 -d > {shlex.quote(CONTAINER_CONFIG)}"
            ),
        )

    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        connection = self.model_connection
        env = dict(connection.env)
        key_name = connection.api_key_destination_name or "OPENAI_API_KEY"
        if connection.api_key is not None:
            env[key_name] = connection.api_key
        env["EIKASIA_INSTRUCTION"] = instruction
        logs_dir = (
            str(EnvironmentPaths.agent_dir) if HARBOR_AVAILABLE else DEFAULT_LOGS_DIR
        )
        await self.exec_as_agent(
            environment,
            command=eikasia_session_script(
                logs_dir=logs_dir,
                mode=self.mode,
                timeout_sec=self.timeout_sec,
            ),
            env=env,
            timeout_sec=self.timeout_sec + 60,
        )
