#!/usr/bin/env bash
# Meetnote installer (non-AUR). Run from the repo root: ./packaging/install.sh
set -euo pipefail

echo "==> Checking dependencies"
for cmd in node npm pactl parec notify-send; do
  command -v "$cmd" >/dev/null || { echo "missing: $cmd (pacman -S nodejs npm libnotify pipewire-pulse)"; exit 1; }
done
command -v whisper-server >/dev/null || echo "warning: whisper-server not found (AUR: whisper-cpp / whisper-cpp-vulkan / whisper-cpp-cuda)"
command -v ollama >/dev/null || echo "warning: ollama not found — summaries will be unavailable"

echo "==> Building"
npm ci
npm run build

echo "==> Installing to ~/.local"
install -dm755 ~/.local/lib/meetnote ~/.local/bin ~/.config/meetnote ~/.config/systemd/user
cp -r dist ui ~/.local/lib/meetnote/
ln -sf ~/.local/lib/meetnote/dist/interfaces/cli/meetnote.js ~/.local/bin/meetnote
chmod +x ~/.local/lib/meetnote/dist/interfaces/cli/meetnote.js

[ -f ~/.config/meetnote/config.toml ] || cp packaging/config.example.toml ~/.config/meetnote/config.toml
cp packaging/meetnote.service ~/.config/systemd/user/meetnote.service

# model download (idempotent)
MODEL_DIR=~/.local/share/meetnote/models
mkdir -p "$MODEL_DIR"
if [ ! -f "$MODEL_DIR/ggml-small.en.bin" ]; then
  echo "==> Downloading whisper model (small.en, ~466 MB)"
  curl -L -o "$MODEL_DIR/ggml-small.en.bin" \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
fi

echo "==> Enabling systemd user service"
systemctl --user daemon-reload
systemctl --user enable --now meetnote.service || true

echo "==> Running doctor"
meetnote doctor || true

cat << 'EOF'

Done. Next steps:
  meetnote toggle          # or SUPER+M after adding the keybind
  Add the waybar module:   see /usr/share/meetnote/waybar-module.json (or packaging/)
  Meeting consent:         recording laws vary — see README "Consent"
EOF