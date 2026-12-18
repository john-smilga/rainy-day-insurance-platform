#!/bin/sh
# Prints the path of a working Codex CLI, or exits 1 with a message.
# Set CODEX_CLI to point at a Codex binary that lives somewhere unusual.
for candidate in \
  "${CODEX_CLI:-}" \
  "$(command -v codex 2>/dev/null)" \
  "$HOME/.local/bin/codex" \
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
  "/Applications/ChatGPT.app/Contents/Resources/codex"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ] && "$candidate" --version >/dev/null 2>&1; then
    echo "$candidate"
    exit 0
  fi
done
echo "Codex CLI not found. Install it (npm install -g @openai/codex) or set CODEX_CLI to its path." >&2
exit 1
