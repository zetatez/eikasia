---
name: eikasia-config-voice
description: Set up local eikasia /voice: helper, recorder, recognition runtime and verified model.
---

# Local voice setup

Use when configuring local dictation or fixing a missing voice dependency. Perform allowed setup
steps, not just print commands. Ask before elevation, conflicting changes or a microphone test.

## Detect

- Identify OS/architecture and client versus daemon host: capture runs in the client, recognition
  in the daemon. Check `eikasia-asr`, `sherpa-onnx-offline`, `whisper-cli` and recorder availability.
  `eikasia-asr --list-engines` lists supported names, not installed runtimes.
- Resolve config: `--config`/`EIKASIA_CONFIG`, then `EIKASIA_CONFIG_DIR/config.toml`, then
  `${XDG_CONFIG_HOME:-$HOME/.config}/eikasia/config.toml`. Never dump credentials.
- Resolve data: `EIKASIA_DATA_DIR`, otherwise platform local data directory plus `e`; Linux honours
  `XDG_DATA_HOME`, macOS uses `~/Library/Application Support/eikasia`. Substitute quoted absolute paths
  below; examples use Linux defaults. Check space and reuse working dependencies/models.

## Install missing pieces

1. Helper: from an official checkout inside the workspace, run `cargo build --release -p eikasia-asr`,
   create `~/.local/bin`, then install `target/release/eikasia-asr` there. `make install` excludes it.
   Without a checkout, use a matching official artifact if available; never replace e/eikasiad.
2. Runtime: prefer SenseVoice for Chinese. Verify wheel support first; this recipe is Linux-only:

```sh
python3 -m venv ~/.local/share/eikasia/sherpa-runtime
~/.local/share/eikasia/sherpa-runtime/bin/pip install sherpa-onnx-bin sherpa-onnx-core
mkdir -p ~/.local/lib/eikasia-asr ~/.local/bin
cp ~/.local/share/eikasia/sherpa-runtime/bin/sherpa-onnx-offline ~/.local/lib/eikasia-asr/
cp ~/.local/share/eikasia/sherpa-runtime/lib/python*/site-packages/sherpa_onnx/lib/libonnxruntime.so \
  ~/.local/lib/eikasia-asr/
ln -s ~/.local/lib/eikasia-asr/sherpa-onnx-offline ~/.local/bin/sherpa-onnx-offline
```

Copy/link only to absent destinations. Keep the library beside the binary for its `$ORIGIN` rpath.
On other platforms use the official runtime/library layout; no system-pip bypass or forced overwrite.
Verify the runtime runs and is visible to the daemon, not merely the interactive shell.

3. Model: announce the 239 MB download; reuse matching files, resume only known partial downloads:

```sh
mkdir -p ~/.local/share/eikasia/models/sense-voice
cd ~/.local/share/eikasia/models/sense-voice
B=https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main
curl -fL --retry 5 -C - -o model.int8.onnx "$B/model.int8.onnx"
curl -fL --retry 5 -C - -o tokens.txt "$B/tokens.txt"
sha256sum model.int8.onnx tokens.txt
```

Expected SHA-256: model `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51`
(239233841 bytes); tokens `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc`.
On macOS use `shasum -a 256`. A discovery size threshold is not an integrity check.
Whisper is an English-only alternative: verify official `whisper-cli` installation and a compatible
`ggml-*.bin`; ask before adding a second engine, since SenseVoice wins automatic selection.

4. Capture: Linux tries `parec`, `pw-record`, then `arecord`. Verify distro package candidates
   (`pulseaudio-utils`/`alsa-utils` on Debian, `libpulse`/`alsa-utils` on Arch); install only a missing
   recorder. Debian may need `python3-venv`. macOS needs an explicit capture command producing raw
   little-endian PCM16 mono 16 kHz on stdout; report unsupported capture rather than claiming success.

## Configure and verify

Back up and minimally merge the active config; preserve language, vocabulary and working overrides.
No duplicate tables. Explicit model paths must be absolute: `model_dir` does not expand `~`.
For fully local processing, disable chat-model refinement as well as choosing local recognition:

```toml
[voice]
enabled = true
backend = "local"

[voice.refine]
enabled = false
```

Use `/reload` after config changes; engine/model discovery runs afresh on every utterance.
Verify helper/runtime execution, checksums and recorder resolution, then an agreed `/voice` test:
level meter plus one real transcript. Audio bytes alone do not prove recognition. Report installed
pieces, changed keys and pending interactive checks. Never add cloud credentials, delete a working
model or claim dictation works without observing transcription.
