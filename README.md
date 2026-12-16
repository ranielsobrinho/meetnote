# Meetnote

Local, privacy-first meeting recorder for [Omarchy](https://omarchy.org)
(Arch + Hyprland + PipeWire). Records **your mic** and **system audio**
separately, transcribes live with whisper.cpp, summarizes with a local LLM
(Ollama), and never sends a byte to the cloud.

- Control: `meetnote` CLI · **SUPER+M** keybind · Waybar module · local web UI
- Storage: SQLite on your disk (`~/.local/share/meetnote/`)
- Inspired by Meetily

## Install

### AUR package (planned)

Meetnote is not published in the AUR yet. AUR installation instructions will be
added here when the package is available. For now, install from source below.

### From source

```bash
git clone https://github.com/ranielsobrinho/meetnote.git
cd meetnote
./packaging/install.sh
```

You also need a whisper model and (optionally) an LLM:

```bash
mkdir -p ~/.local/share/meetnote/models
curl -L -o ~/.local/share/meetnote/models/ggml-small.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
ollama pull llama3.1:8b
```

GPU users: prefer the Vulkan/CUDA whisper.cpp build from the AUR
(`whisper-cpp-vulkan`, `whisper-cpp-cuda`) — set `whisper.binary` in the config
if the binary name differs.

## Use

```bash
meetnote toggle              # start/stop (SUPER+M runs this)
meetnote status --json       # waybar module
meetnote list                # recent meetings
meetnote show <id>           # transcript + summaries
meetnote summarize <id>      # (re)generate a summary
meetnote export <id> --format md
meetnote retranscribe <id>   # re-run STT from the saved WAVs
meetnote doctor              # check PipeWire, whisper, Ollama
```

Open the UI: `chromium --app=http://127.0.0.1:8916` (or add a Hyprland rule).
Live transcript, meeting search (FTS5), streaming summaries, Markdown/HTML export.

## Desktop integration

- **Keybind** — `~/.config/hypr/bindings.conf`:
  `bind = SUPER, M, exec, meetnote toggle`
- **Waybar** — add the `custom/meetnote` module from
  `packaging/waybar-module.json`; styles in `packaging/waybar-style.css`.
  Red dot while recording, click to toggle.
- **Notifications** — start / stop / summary-ready via `notify-send`.

## Configuration

`~/.config/meetnote/config.toml` — see `packaging/config.example.toml` for all
keys and defaults (devices, model paths, language, LLM model, data folder,
audio retention). The UI at Settings shows the effective values.

## Privacy & consent

- Everything is local: audio, transcripts and summaries never leave the machine.
- Audio backups (`mic.wav`, `sys.wav`) are kept per meeting; set
  `storage.delete_audio_after = "after_transcription"` or `"days:30"` to have
  them removed automatically.
- **Recording consent:** laws differ by jurisdiction and by whether participants
  are in one-party or all-party consent regions. Meetnote shows a recording
  indicator the whole time it is active — make sure everyone in the call knows
  they are being recorded.

## Troubleshooting

| Symptom                                  | Fix                                                                                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cannot reach daemon`                    | `systemctl --user status meetnote` · `journalctl --user -u meetnote -f`                                                                                                      |
| No system audio                          | Check the default sink: `pactl get-default-sink`; use headphones to avoid mic echo; re-plug and the daemon re-resolves devices automatically; check `pactl list short sinks` |
| High latency / `degraded`                | Smaller model (`base`), `whisper.threads`, or a GPU build of whisper.cpp                                                                                                     |
| Whisper thanks-for-watching spam         | VAD chunker + blocklist already filter most; lower `silenceRms` in code or use a smaller chunk                                                                               |
| Summaries fail                           | `ollama pull llama3.1:8b`; `meetnote doctor`                                                                                                                                 |
| After crash, meeting shows `interrupted` | `meetnote retranscribe <id>` rebuilds the transcript from the WAVs                                                                                                           |

## Development

```bash
npm ci && npm test               # vitest (unit + integration)
npm run dev                      # tsx watch (daemon on :8916 + socket)
cd ui && npm run dev             # vite dev server with proxy
MEETNOTE_E2E=1 npm test          # + real whisper/ollama tests
```

Architecture: hexagonal (ports & adapters) — see `PLAN.md`. See `RELEASE.md` for
the manual QA checklist, package build, GitHub release, and AUR submission steps.

## License

MIT
