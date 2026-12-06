#!/usr/bin/env bash
#
# Add this repository's scripts directory to PATH for the current user, so the
# `FoolCode` command is available in new shells (Linux / macOS / WSL / Git Bash).
#
# Usage:
#   bash scripts/install-foolcode-shim.sh
#   bash scripts/install-foolcode-shim.sh --uninstall
#
# Idempotent: the PATH line is only added once. Only the user's shell profile is
# modified; no system files.
set -euo pipefail

SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATH_LINE="export PATH=\"$SCRIPTS_DIR:\$PATH\""

case "${SHELL:-}" in
  *zsh)
    PROFILE="$HOME/.zshrc"
    ;;
  *bash)
    PROFILE="$HOME/.bashrc"
    ;;
  *)
    PROFILE="$HOME/.profile"
    ;;
esac

if [[ "${1:-}" == "--uninstall" ]]; then
  if [[ -f "$PROFILE" ]] && grep -Fq "$PATH_LINE" "$PROFILE"; then
    tmp="$(mktemp)"
    grep -vF "$PATH_LINE" "$PROFILE" >"$tmp" || true
    cat "$tmp" >"$PROFILE"
    rm -f "$tmp"
    echo "Removed the FoolCode PATH entry from $PROFILE"
  else
    echo "No FoolCode PATH entry found in $PROFILE"
  fi
  exit 0
fi

chmod +x "$SCRIPTS_DIR/FoolCode" 2>/dev/null || true

if [[ -f "$PROFILE" ]] && grep -Fq "$PATH_LINE" "$PROFILE"; then
  echo "Already on PATH via $PROFILE"
else
  mkdir -p "$(dirname "$PROFILE")"
  printf '\n# FoolCode\n%s\n' "$PATH_LINE" >>"$PROFILE"
  echo "Added FoolCode to $PROFILE:"
  echo "  $PATH_LINE"
fi

if [[ -x "$HOME/.bun/bin/bun" ]]; then
  echo "Bun: $HOME/.bun/bin/bun"
elif command -v bun >/dev/null 2>&1; then
  echo "Bun: $(command -v bun)"
else
  echo "Warning: Bun was not found."
  echo "  Install it with: curl -fsSL https://bun.sh/install | bash"
fi

cat <<EOF

Open a new shell, or load the profile now:
  source "$PROFILE"

Then verify:
  FoolCode --version

The launcher needs dependencies installed once:
  cd "$(dirname "$SCRIPTS_DIR")" && bun install
EOF
