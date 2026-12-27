# Harbor adapter for eikasia

`EikasiaAgent` installs the prebuilt `target/local/e` and `target/local/eikasiad`
binaries into a task container, writes a provider config pointing at Harbor's
resolved model connection, and drives one session (`eka new` then `eka send`).

## Run one task

```sh
cargo build --profile local
PYTHONPATH=. harbor run \
  -d frontier-harness-eval/frontier-harness-eval@v1.1.0 \
  -a evals.harbor.eikasia_agent:EikasiaAgent \
  -m openai/<model> -l 1 --jobs-dir ./jobs
```

`-m` takes Harbor's `provider/model` form; eikasia talks OpenAI-compatible chat
completions. Credentials come from Harbor's normal resolution: an ambient
`OPENAI_API_KEY` (or `--ae OPENAI_API_KEY=...`), and `--base-url` /
`OPENAI_BASE_URL` for a non-OpenAI endpoint.

Useful `--ak` options: `eikasia_bin_dir=<path>` (default `target/local`),
`eikasia_mode=full`, `eikasia_timeout_sec=3600`. Env `--ae` are forwarded to the run.

## Notes

- The uploaded binaries are dynamically linked against glibc; a musl/Alpine
  task image cannot run them. `install()` fails loudly when `eka --version`
  cannot start in the container.
- The adapter runs eikasia with `--mode full` and no sandbox inside the container.
- Dry-run without docker: add `--dry-run`.

## Tests

```sh
PYTHONPATH=. python3 -m unittest evals.harbor.test_eikasia_agent -v
```
