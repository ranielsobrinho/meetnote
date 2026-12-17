#!/usr/bin/env bash
# Meetnote installer (non-AUR). Run from the repo root: ./packaging/install.sh
set -euo pipefail

echo "==> Checking dependencies"
for cmd in node npm pactl parec notify-send; do
  command -v "$cmd" >/dev/null || { echo "missing: $cmd (pacman -S nodejs npm libnotify pipewire-pulse)"; exit 1; }
done
NODE_BIN="$(command -v node)"
command -v whisper-server >/dev/null || echo "warning: whisper-server not found (AUR: whisper-cpp / whisper-cpp-vulkan / whisper-cpp-cuda)"
command -v ollama >/dev/null || echo "warning: ollama not found — summaries will be unavailable"

echo "==> Building"
npm ci
npm run build

echo "==> Installing to ~/.local"
APP_DIR="$HOME/.local/lib/meetnote"
BIN_DIR="$HOME/.local/bin"
SERVICE_DIR="$HOME/.config/systemd/user"
install -dm755 "$APP_DIR" "$BIN_DIR" "$HOME/.config/meetnote" "$SERVICE_DIR"
cp -r dist ui "$APP_DIR/"
cp package.json package-lock.json "$APP_DIR/"
npm ci --omit=dev --prefix "$APP_DIR"
ln -sf "$APP_DIR/dist/interfaces/cli/meetnote.js" "$BIN_DIR/meetnote"
chmod +x "$APP_DIR/dist/interfaces/cli/meetnote.js"

[ -f ~/.config/meetnote/config.toml ] || cp packaging/config.example.toml ~/.config/meetnote/config.toml
sed "s|^ExecStart=/usr/bin/node /usr/bin/meetnote daemon$|ExecStart=$NODE_BIN $APP_DIR/dist/interfaces/cli/meetnote.js daemon|" \
  packaging/meetnote.service > "$SERVICE_DIR/meetnote.service"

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
systemctl --user reset-failed meetnote.service
systemctl --user enable --now meetnote.service || true

echo "==> Running doctor"
meetnote doctor || true

cat << 'EOF'

Done. Next steps:
  meetnote toggle          # or SUPER+M after adding the keybind
  Add the waybar module:   see /usr/share/meetnote/waybar-module.json (or packaging/)
  Meeting consent:         recording laws vary — see README "Consent"
EOF
