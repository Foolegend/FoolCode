#!/usr/bin/env bash
#
# Build the self-contained FoolCode CLI bundle that ships inside the VSIX.
# Run from anywhere; Bun must be installed. Output:
#   vscode-extension/bundled/foolcode.js
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/vscode-extension/bundled/foolcode.js"

mkdir -p "$(dirname "$OUT")"
cd "$ROOT"

bun build \
  --target=bun \
  --outfile "$OUT" \
  "$ROOT/vscode-extension/src/bundle-entry.ts"

ls -lh "$OUT"
