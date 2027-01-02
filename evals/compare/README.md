# Cross-agent deterministic comparison suite

Offline, repeatable benchmark for comparing pi, opencode, codex and eikasia.
It uses only Python's standard library, small text fixtures, no network, no
external dependencies and no model calls.

## Layout

- `manifest.json` — fixed 8-task list with category, difficulty, prompt/template/
  hidden/solution paths, budgets and allowed edit paths.
- `schema.json` — manifest JSON schema.
- `cases/<id>/prompt.md` — fixed task statement for every Agent.
- `cases/<id>/template/` — minimal initial repository with public tests.
- `cases/<id>/hidden/test_hidden.py` — verifier-side tests, never copied into
  the initial workspace.
- `cases/<id>/solution/` — reference solution used only for self-checks.
- `verify_cases.py` — offline driver; each task is tested in a fresh temporary
  copy of the initial snapshot.

## Tasks

| id | category | difficulty | focus |
| --- | --- | --- | --- |
| `bug_median_even` | bugfix | easy | even-length median |
| `feature_cli_name` | feature | medium | add `--name` CLI parsing |
| `edge_slugify` | edge-case | medium | Unicode/separator runs |
| `multi_file_inventory` | multi-file | medium | parser + report modules |
| `existing_test_ranges` | test-repair | easy | empty/touching ranges |
| `cli_exit_codes` | cli | medium | exit code contract |
| `ring_buffer_zero` | edge-case | easy | zero capacity + eviction |
| `csv_quotes` | data-parsing | medium | quoted CSV fields |

Allowed edits are `src/` only; public tests, prompt and hidden tests are not
part of the editable surface. Every Agent receives the same template, prompt and
hidden verifier; hidden tests include fixed deterministic variants.

## Verify

```sh
python3 evals/compare/verify_cases.py --output evals/compare/results.json
```

Per task it checks: initial snapshot compiles and its public suite runs; the
initial/empty patch fails the hidden verifier; the reference solution passes
public and hidden tests; a synthetically broken patch fails. Exit codes: `0`
all self-checks pass, `1` some task failed, `2` manifest/schema error.

## Unified runner

`runner.py` drives `pi`, `opencode`, `codex` and `eka` on identical task copies
with one fixed model and hard budgets. Only `deepseek/deepseek-v4.1-flash` is
accepted (`openai/deepseek/deepseek-v4.1-flash` is the same model alias); any
other model or `reasoning_effort != low` is rejected before a run.

```sh
python3 evals/compare/runner.py --dry-run
python3 evals/compare/runner.py --check
COMPARE_OFFLINE_ONLY=1 python3 evals/compare/runner.py --run   # disabled
```

- `--dry-run` prints the fixed plan (model, attempts, agents, tasks, budgets,
  exact command per Agent) without execution.
- `--check` validates binaries, `bwrap`, model allowlist and that host config
  has a credential (redacted) without contacting the model.
- `--run` is gated: without `COMPARE_OFFLINE_ONLY=1` it requires an explicit
  authorized run. Real execution uses one `bwrap --unshare-all --clearenv`
  workspace/HOME per attempt and a host-side Unix-socket HTTP broker holding
  the real key; the sandbox gets a placeholder key. Hidden verifiers run after
  the agent phase and are never copied into the workspace.
- Budgets (`max_requests`, input/output/total token, per-attempt and total
  seconds) are enforced by the broker; reaching any limit returns HTTP 429,
  records `budget_triggered`/`budget_reason`, and stops the batch. Usage is
  read from responses and is `null` when absent; it is never estimated.
- Defaults: 1 attempt per task unless `attempts` is explicitly set, single
  fixed model, strict task allowlist, no automatic retries or backfills.
- Results are written as `results.json`, `results.csv`, `results.md` and
  `summary.json` under `--output` (default `target/agent-comparison`), keeping
  pass/fail/timeout/infra/budget outcomes and the attempts denominator.

Run the offline runner tests with:

```sh
python3 evals/compare/test_runner.py
```
