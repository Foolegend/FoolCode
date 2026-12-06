#!/usr/bin/env bash
#
# One-click build wrapper for Linux / macOS / WSL / Git Bash:
#   ./vscode-extension/scripts/package.sh
#   ./vscode-extension/scripts/package.sh --install
#
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "${FOOLCODE_BUN:-}" && -x "${FOOLCODE_BUN}" ]]; then
  BUN="$FOOLCODE_BUN"
elif command -v bun >/dev/null 2>&1; then
  BUN="$(command -v bun)"
elif [[ -x "$HOME/.bun/bin/bun" ]]; then
  BUN="$HOME/.bun/bin/bun"
else
  echo "[error] Bun not found. Install it from https://bun.sh" >&2
  exit 1
fi

exec "$BUN" "$SCRIPT_DIR/package.ts" "$@"
