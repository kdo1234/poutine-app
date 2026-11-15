#!/bin/sh
# node-pin.sh - the one node the gates, hooks and dev tools run (NODE-PIN).
#   scripts/dev/node-pin.sh           installs the pinned node when it is missing, then prints its bin/node path
#   scripts/dev/node-pin.sh --path    prints the bin/node path; never downloads: when it is missing it exits 69
#                                     and names the install command (the hook, heavy-run.sh and the run tools use it)
#   scripts/dev/node-pin.sh --run <script.mjs> [args...]
#                                     runs the script on the pinned node with its bin dir first on PATH, so the
#                                     script's own node, npm and npx children are that node too (package.json's gate
#                                     scripts use it, so `npm run gate` runs the pinned node from any shell or hook)
# The version is the repo's .node-version: the node Electron bundles, so the tests run on the app's runtime.
# It lives in ${POUTINE_NODE_HOME:-~/.local/share/poutine-node}/<version>, outside Homebrew, so a `brew upgrade`
# that relinks or deletes Homebrew's node changes nothing here. scripts/lib/nodePin.mjs reads the same path.
# The install takes the official nodejs.org darwin-arm64 tarball, checks it against nodejs.org's SHASUMS256.txt
# before unpacking, unpacks it into a new empty directory and moves that into place in one rename. Nothing from
# the download runs before the check passes. POUTINE_NODE_DIST replaces https://nodejs.org/dist (tests only).
set -eu
die() { echo "node-pin: $*" >&2; exit 69; }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
version=$(tr -d ' \t\r\n' < "$repo/.node-version" 2>/dev/null) || die "no .node-version in $repo"
printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' || die ".node-version holds \"$version\", not an exact version like 24.22.0"
home=${POUTINE_NODE_HOME:-$HOME/.local/share/poutine-node}
dest=$home/$version
node=$dest/bin/node
installed() { [ -x "$node" ] && [ "$("$node" -v 2>/dev/null)" = "v$version" ]; }

case "${1:-}" in
  --path|--run)
    installed || die "node $version is not installed at $dest; install it with scripts/dev/node-pin.sh"
    [ "$1" = --path ] && { echo "$node"; exit 0; }
    shift
    [ "$#" -gt 0 ] || die "usage: scripts/dev/node-pin.sh --run <script.mjs> [args...]"
    PATH="$dest/bin:$PATH"; export PATH
    exec "$node" "$@" ;;
esac
[ "$#" -eq 0 ] || die "usage: scripts/dev/node-pin.sh [--path | --run <script.mjs> [args...]]"
if installed; then echo "$node"; exit 0; fi
[ ! -e "$dest" ] || die "$dest exists but holds no node $version; remove that directory by hand and run this again"
[ "$(uname -sm)" = "Darwin arm64" ] || die "the pinned node is the darwin-arm64 build; this machine is $(uname -sm)"

dist=${POUTINE_NODE_DIST:-https://nodejs.org/dist}
name=node-v$version-darwin-arm64
mkdir -p "$home"
work=$(mktemp -d "$home/.download-$version-XXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsSL --proto '=https,file' -o "$work/SHASUMS256.txt" "$dist/v$version/SHASUMS256.txt" || die "could not fetch $dist/v$version/SHASUMS256.txt"
curl -fsSL --proto '=https,file' -o "$work/$name.tar.gz" "$dist/v$version/$name.tar.gz" || die "could not fetch $dist/v$version/$name.tar.gz"
want=$(awk -v f="$name.tar.gz" '$2 == f { print $1 }' "$work/SHASUMS256.txt")
[ -n "$want" ] || die "SHASUMS256.txt lists no $name.tar.gz"
got=$(shasum -a 256 "$work/$name.tar.gz" | awk '{ print $1 }')
[ "$got" = "$want" ] || die "$name.tar.gz has sha256 $got, SHASUMS256.txt says $want; nothing was unpacked"
echo "node-pin: $name.tar.gz sha256 $got matches SHASUMS256.txt" >&2
mkdir "$work/unpack"
tar -xzf "$work/$name.tar.gz" -C "$work/unpack" --no-same-owner
[ -x "$work/unpack/$name/bin/node" ] || die "the tarball holds no $name/bin/node"
mv "$work/unpack/$name" "$dest"
installed || die "$node does not report v$version"
echo "node-pin: installed node $version at $dest" >&2
echo "$node"
