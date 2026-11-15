#!/bin/bash
# Installs scripts/git-hooks/commit-msg as the shared commit-msg hook of this repo (all worktrees).
# Shows the diff against the installed hook, keeps the old one as commit-msg.pre-<date>, then copies.
# The repo owner runs this; agents never do. Usage: scripts/dev/install-commit-hook.sh [--yes]
set -euo pipefail
TOP=$(git rev-parse --show-toplevel)
COMMON=$(git rev-parse --path-format=absolute --git-common-dir)
SRC="$TOP/scripts/git-hooks/commit-msg"
DST="$COMMON/hooks/commit-msg"
[ -r "$SRC" ] || { echo "missing $SRC" >&2; exit 1; }
if [ -e "$DST" ]; then
  if cmp -s "$SRC" "$DST"; then echo "already installed"; exit 0; fi
  diff -u "$DST" "$SRC" || true
fi
if [ "${1:-}" != "--yes" ]; then
  read -r -p "Install this hook? [y/N] " a
  [ "$a" = y ] || [ "$a" = Y ] || { echo "not installed"; exit 1; }
fi
mkdir -p "$COMMON/hooks"
[ ! -e "$DST" ] || cp -p "$DST" "$DST.pre-$(date +%Y-%m-%d)"
# Atomic: a hook already running keeps reading the old file (an in-place cp broke a running commit).
TMP=$(mktemp "$COMMON/hooks/.commit-msg.XXXXXX")
trap 'rm -f "$TMP"' EXIT
cp "$SRC" "$TMP"
chmod +x "$TMP"
mv -f "$TMP" "$DST"
echo "installed $DST"
