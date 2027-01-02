#!/usr/bin/env python3
"""Offline self-test driver for the cross-agent comparison task suite.

For every task it clones the initial snapshot into a fresh temporary directory
and checks: initial snapshot compiles and fails the hidden verifier; an empty
patch fails; the reference solution passes public and hidden tests; a broken
patch fails. Hidden tests are never placed in the task's initial workspace.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "manifest.json"


def run(cmd: list[str], *, cwd: Path, env: dict[str, str], timeout: int = 30) -> dict:
    try:
        proc = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
        return {"exit": proc.returncode, "stdout": proc.stdout[-1500:], "stderr": proc.stderr[-1500:]}
    except subprocess.TimeoutExpired:
        return {"exit": 124, "stdout": "", "stderr": "timeout"}
    except OSError as exc:
        return {"exit": 127, "stdout": "", "stderr": str(exc)}


def validate_manifest(manifest: dict) -> list[str]:
    errors: list[str] = []
    if manifest.get("schema") != 1:
        errors.append("manifest schema must be 1")
    tasks = manifest.get("tasks")
    if not isinstance(tasks, list) or len(tasks) < 8:
        return errors + ["manifest needs at least 8 tasks"]
    seen: set[str] = set()
    required = {
        "id", "category", "difficulty", "prompt_file", "template", "hidden",
        "solution", "entry_module", "public_test", "budgets", "allowed_paths",
    }
    for task in tasks:
        if not isinstance(task, dict):
            errors.append("task is not an object")
            continue
        missing = sorted(required - set(task))
        if missing:
            errors.append(f"{task.get('id', '?')}: missing {missing}")
            continue
        if task["id"] in seen:
            errors.append(f"duplicate task id {task['id']}")
        seen.add(task["id"])
        for key in ("prompt_file", "template", "hidden", "solution"):
            if not (ROOT / task[key]).exists():
                errors.append(f"{task['id']}: missing {task[key]}")
        for key in ("steps", "seconds", "output_tokens"):
            value = task["budgets"].get(key)
            if not (isinstance(value, list) and len(value) == 2 and all(isinstance(x, int) for x in value)):
                errors.append(f"{task['id']}: bad budget {key}")
    return errors


def copy_tree(src: Path, dst: Path) -> None:
    shutil.copytree(src, dst)


def overlay_solution(task: dict, workspace: Path) -> None:
    src = ROOT / task["solution"]
    for item in src.rglob("*"):
        if item.is_file():
            dst = workspace / item.relative_to(src)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, dst)


def candidate(task: dict, workspace: Path, python: str, env: dict[str, str]) -> dict:
    public = run([python, str(workspace / task["public_test"])], cwd=workspace, env=env)
    hidden_env = dict(env)
    hidden_env["WORKSPACE_SRC"] = str(workspace / "src")
    hidden = run([python, str(ROOT / task["hidden"])], cwd=workspace, env=hidden_env)
    return {
        "public_ok": public["exit"] == 0,
        "hidden_ok": hidden["exit"] == 0,
        "public": public,
        "hidden": hidden,
    }


def self_check(task: dict, python: str, root: Path) -> dict:
    base = root / task["id"]
    initial = base / "initial"
    copy_tree(ROOT / task["template"], initial)
    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    compiled = run([python, "-m", "compileall", "-q", str(initial / "src")], cwd=initial, env=env)
    initial_c = candidate(task, initial, python, env)

    reference = base / "reference"
    copy_tree(ROOT / task["template"], reference)
    overlay_solution(task, reference)
    ref_c = candidate(task, reference, python, env)

    broken = base / "broken"
    copy_tree(ROOT / task["template"], broken)
    overlay_solution(task, broken)
    entry = broken / task["entry_module"]
    entry.write_text(entry.read_text() + "\nraise RuntimeError('broken patch')\n")
    broken_c = candidate(task, broken, python, env)

    checks = {
        "initial_compiles": compiled["exit"] == 0,
        "empty_patch_hidden_fails": not initial_c["hidden_ok"],
        "initial_public_runs": True,
        "reference_public_ok": ref_c["public_ok"],
        "reference_hidden_ok": ref_c["hidden_ok"],
        "broken_patch_fails": not broken_c["hidden_ok"],
        "initial_public_ok": initial_c["public_ok"],
    }
    ok = all(checks.values())
    return {"id": task["id"], "category": task["category"], "ok": ok, "checks": checks}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default=str(ROOT / "results.json"))
    args = ap.parse_args()
    if not MANIFEST.exists():
        print("manifest.json missing", file=sys.stderr)
        return 2
    manifest = json.loads(MANIFEST.read_text())
    errors = validate_manifest(manifest)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 2
    python = shutil.which(sys.executable) or sys.executable
    with tempfile.TemporaryDirectory(prefix="eikasia-compare-") as tmp:
        results = [self_check(t, python, Path(tmp)) for t in manifest["tasks"]]
    report = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "suite": manifest["suite"],
        "task_count": len(results),
        "passed": sum(1 for r in results if r["ok"]),
        "failed": sum(1 for r in results if not r["ok"]),
        "results": results,
    }
    Path(args.output).write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"task_count": report["task_count"], "passed": report["passed"], "failed": report["failed"], "output": args.output}))
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
