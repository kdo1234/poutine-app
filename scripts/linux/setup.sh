#!/usr/bin/env bash
# Sets up a Linux machine to build and test Poutine (docs/testing-strategy.md, "Setting up a Linux machine").
# Safe to run again: a finished step is skipped. Downloads are pinned by version and SHA-256.
#
#   scripts/linux/setup.sh                full setup
#   scripts/linux/setup.sh --tools-only   only the tools folder (nothing in the checkout)
#
# Everything goes to $POUTINE_TOOLS_DIR (default ~/.local/share/poutine-tools). Nothing needs sudo:
# the packages Swift needs from Ubuntu are unpacked there and mounted over /usr/lib and /usr/include
# only inside the private namespace of the commands started through bin/poutine-swift-env.
set -euo pipefail

NODE_VERSION=24.22.0
NODE_SHA256=cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008
SWIFT_VERSION=6.4.2
SWIFT_SHA256=ff69258a20ad7a70e31ec6bd983b4bcb241481001ebdbf5245150f7125f11e27
SWIFTLINT_VERSION=0.65.1
SWIFTLINT_SHA256=caeed6f4a679c35539ffaf124f6c4ab4a8416917f7d8796279dc52b74026059d
UV_VERSION=0.13.10
UV_SHA256=bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c
# SwiftLint's release links libxml2.so.2 and ICU 74, which Ubuntu 26.04 no longer ships: taken from 24.04.
# Ubuntu removes a replaced package from its pool; if one is gone, take the newer 24.04 build and update its hash.
LIBXML2_DEB=main/libx/libxml2/libxml2_2.9.14+dfsg-1.3ubuntu3.10_amd64.deb
LIBXML2_SHA256=c5a065f85c1e6f605741e365e40cad71c3ceb0e85e2791400bd35b8896e12ad1
LIBICU_DEB=main/i/icu/libicu74_74.2-1ubuntu3.1_amd64.deb
LIBICU_SHA256=c9a70989678660eed9a1e904c74fa043da8bec8e2036856fc16e31ced79b04f8
UBUNTU_MIRRORS=(https://archive.ubuntu.com/ubuntu/pool https://us.archive.ubuntu.com/ubuntu/pool https://mirrors.edge.kernel.org/ubuntu/pool)

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
tools=${POUTINE_TOOLS_DIR:-$HOME/.local/share/poutine-tools}
downloads=$tools/downloads
tools_only=0

say() { printf '== %s\n' "$*"; }
die() { printf 'setup: %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
  case $arg in
    --tools-only) tools_only=1 ;;
    *) die "unknown option $arg" ;;
  esac
done
[ "$(uname -sm)" = "Linux x86_64" ] || die "this script supports Linux x86_64 only"
# shellcheck disable=SC1091
. /etc/os-release
[ "${ID:-}-${VERSION_ID:-}" = "ubuntu-26.04" ] || die "this script is pinned to Ubuntu 26.04 (this is ${ID:-?} ${VERSION_ID:-?})"

listed() { grep -vE '^(#|$)' "$here/$1"; }
absent() {
  local name
  for name in $(listed "$1"); do
    [ "$(dpkg-query -W -f='${db:Status-Status}' "$name" 2>/dev/null || true)" = installed ] || printf '%s ' "$name"
  done
}

say "what the system itself must have"
missing=$(absent host-packages.txt)
[ -z "$missing" ] || die "this system lacks: ${missing% }. They cannot be installed into a user folder."
unshare -rm true || die "unprivileged user namespaces are off, so neither the sandbox nor the Swift setup can run"
bwrap --unshare-all --ro-bind / / true || die "bubblewrap cannot start a sandbox"
for command in curl tar xz python3 dpkg-deb apt-get sha256sum; do
  command -v "$command" >/dev/null || die "$command is not installed"
done

mkdir -p "$downloads" "$tools/bin"

verified() { [ -f "$1" ] && printf '%s  %s\n' "$2" "$1" | sha256sum -c --status; }

# fetch <file name> <sha256> <url>...: leaves a verified file in $downloads.
fetch() {
  local file=$downloads/$1 sum=$2 url
  shift 2
  verified "$file" "$sum" && return 0
  for url in "$@"; do
    if curl -fsSL --retry 3 -o "$file.part" "$url"; then
      verified "$file.part" "$sum" || die "$url does not match its pinned SHA-256; nothing was installed from it"
      mv "$file.part" "$file"
      return 0
    fi
  done
  die "could not download $(basename "$file")"
}

# A tool folder appears only when it is complete: it is built in a staging folder, then renamed.
staging=
trap '[ -z "$staging" ] || rm -rf "$staging"' EXIT
stage() { staging=$(mktemp -d "$tools/.staging.XXXXXX"); }
publish() { chmod 755 "$staging"; mv -T "$staging" "$1"; staging=; }

node_dir=$tools/node-$NODE_VERSION
if [ ! -d "$node_dir" ]; then
  say "Node $NODE_VERSION"
  file=node-v$NODE_VERSION-linux-x64.tar.xz
  fetch "$file" $NODE_SHA256 "${POUTINE_NODE_DIST:-https://nodejs.org/dist}/v$NODE_VERSION/$file"
  stage; tar -xJf "$downloads/$file" -C "$staging" --strip-components=1; publish "$node_dir"
fi

swift_dir=$tools/swift-$SWIFT_VERSION
if [ ! -d "$swift_dir" ]; then
  say "Swift $SWIFT_VERSION (about 1.1 GB to download, 3.6 GB installed)"
  file=swift-$SWIFT_VERSION-RELEASE-ubuntu26.04.tar.gz
  fetch "$file" $SWIFT_SHA256 "https://download.swift.org/swift-$SWIFT_VERSION-release/ubuntu2604/swift-$SWIFT_VERSION-RELEASE/$file"
  stage; tar -xzf "$downloads/$file" -C "$staging" --strip-components=1; publish "$swift_dir"
fi

swiftlint_dir=$tools/swiftlint-$SWIFTLINT_VERSION
if [ ! -d "$swiftlint_dir" ]; then
  say "SwiftLint $SWIFTLINT_VERSION"
  fetch swiftlint-$SWIFTLINT_VERSION.zip $SWIFTLINT_SHA256 \
    "${POUTINE_GITHUB_BASE:-https://github.com}/realm/SwiftLint/releases/download/$SWIFTLINT_VERSION/swiftlint_linux_amd64.zip"
  fetch "$(basename $LIBXML2_DEB)" $LIBXML2_SHA256 "${UBUNTU_MIRRORS[@]/%//$LIBXML2_DEB}"
  fetch "$(basename $LIBICU_DEB)" $LIBICU_SHA256 "${UBUNTU_MIRRORS[@]/%//$LIBICU_DEB}"
  stage
  python3 -I -m zipfile -e "$downloads/swiftlint-$SWIFTLINT_VERSION.zip" "$staging/release"
  mkdir "$staging/lib" "$staging/deb"
  dpkg-deb -x "$downloads/$(basename $LIBXML2_DEB)" "$staging/deb"
  dpkg-deb -x "$downloads/$(basename $LIBICU_DEB)" "$staging/deb"
  cp -a "$staging"/deb/usr/lib/x86_64-linux-gnu/libxml2.so.2* "$staging"/deb/usr/lib/x86_64-linux-gnu/libicu*.so.74* "$staging/lib/"
  install -m 755 "$staging/release/swiftlint" "$staging/swiftlint"
  rm -rf "$staging/release" "$staging/deb"
  publish "$swiftlint_dir"
fi

uv_dir=$tools/uv-$UV_VERSION
if [ ! -d "$uv_dir" ]; then
  say "uv $UV_VERSION"
  file=uv-x86_64-unknown-linux-gnu.tar.gz
  fetch "uv-$UV_VERSION.tar.gz" $UV_SHA256 "${POUTINE_GITHUB_BASE:-https://github.com}/astral-sh/uv/releases/download/$UV_VERSION/$file"
  stage; tar -xzf "$downloads/uv-$UV_VERSION.tar.gz" -C "$staging" --strip-components=1; publish "$uv_dir"
fi

sysroot=$tools/sysroot
wanted=$(absent toolchain-packages.txt)
if [ -n "$wanted" ] && [ ! -d "$sysroot" ]; then
  say "Ubuntu packages for Swift, unpacked without root"
  # A package index of our own: refreshing the system's needs root.
  mkdir -p "$tools/apt/lists/partial" "$tools/apt/cache/archives/partial"
  apt_options=(-o "Dir::State::Lists=$tools/apt/lists" -o "Dir::Cache=$tools/apt/cache" -o Debug::NoLocking=1)
  apt-get "${apt_options[@]}" -qq update
  # "Inst name (version ...)" is a package the system lacks; "Inst name [old] (...)" is an upgrade, left alone.
  # shellcheck disable=SC2086
  plan=$(apt-get "${apt_options[@]}" --simulate --no-install-recommends install $wanted |
    sed -nE 's/^Inst ([^ ]+) \(([^ ]+) .*/\1=\2/p')
  [ -n "$plan" ] || die "apt found nothing to download for: $wanted"
  stage
  mkdir "$staging/debs" "$staging/root"
  # apt-get checks each download against the signed index.
  # shellcheck disable=SC2086
  (cd "$staging/debs" && apt-get "${apt_options[@]}" -qq download $plan)
  for deb in "$staging"/debs/*.deb; do dpkg-deb -x "$deb" "$staging/root"; done
  printf '%s\n' $plan > "$staging/versions.txt"
  rm -rf "$staging/debs"
  publish "$sysroot"
fi

if [ -d "$sysroot" ]; then
  cat > "$tools/bin/poutine-swift-env" <<WRAPPER
#!/bin/bash
# Written by scripts/linux/setup.sh. Runs a command that sees the unpacked packages in /usr/lib and
# /usr/include, in a private mount namespace: nothing changes outside it. They are real mounts, not
# links to somewhere else, so a sandbox started inside (bubblewrap) can bind /usr as usual.
export REAL_UID=\$(id -u) REAL_GID=\$(id -g) ADDED="$sysroot/root/usr" SWIFT_PATH="$swift_dir/usr/bin:$sysroot/root/usr/bin"
exec unshare -rm bash -c '
  set -e
  # /usr/lib has mounts of its own (WSL), which one overlay cannot cover: a new folder is put together
  # entry by entry, overlaying only the folders both have, then mounted over it. The system comes first.
  new=/tmp/poutine-swift-lib-\$REAL_UID
  mkdir -p \$new
  mount -t tmpfs tmpfs \$new
  shopt -s nullglob dotglob
  for path in /usr/lib/* \$ADDED/lib/*; do
    name=\${path##*/}
    system=/usr/lib/\$name added=\$ADDED/lib/\$name to=\$new/\$name
    if [ -e \$to ] || [ -L \$to ]; then continue; fi
    if [ -L \$path ]; then cp -P \$path \$to
    elif [ -d \$system ] && [ -d \$added ]; then mkdir \$to; mount -t overlay overlay -o lowerdir=\$system:\$added \$to
    elif [ -d \$path ]; then mkdir \$to; mount --rbind \$path \$to
    else : > \$to; mount --bind \$path \$to
    fi
  done
  mount -t overlay overlay -o lowerdir=/usr/include:\$ADDED/include /usr/include
  mount --rbind \$new /usr/lib
  export PATH="\$SWIFT_PATH:\$PATH"
  exec unshare -U --map-user=\$REAL_UID --map-group=\$REAL_GID "\$@"
' poutine-swift-env "\$@"
WRAPPER
else
  # The system has every package: Swift runs as it is.
  printf '#!/bin/sh\nexec "$@"\n' > "$tools/bin/poutine-swift-env"
fi
chmod 755 "$tools/bin/poutine-swift-env"

# The custom SwiftLint rules need the dynamic release and the toolchain's SourceKit.
cat > "$tools/bin/swiftlint" <<WRAPPER
#!/bin/sh
export LINUX_SOURCEKIT_LIB_PATH="\${LINUX_SOURCEKIT_LIB_PATH:-$swift_dir/usr/lib}"
export LD_LIBRARY_PATH="$swiftlint_dir/lib:$sysroot/root/usr/lib/x86_64-linux-gnu\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
exec "$swiftlint_dir/swiftlint" "\$@"
WRAPPER
chmod 755 "$tools/bin/swiftlint"
ln -sfn "$uv_dir/uv" "$tools/bin/uv"
ln -sfn "$uv_dir/uvx" "$tools/bin/uvx"

cat > "$tools/env.sh" <<ENV
# Written by scripts/linux/setup.sh. Use: . "$tools/env.sh"
export PATH="$tools/bin:$node_dir/bin:$swift_dir/usr/bin:\$PATH"
# Playwright has no Ubuntu 26.04 build of its own yet.
export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64
export POUTINE_SWIFT_WRAPPER="$tools/bin/poutine-swift-env"
ENV

if [ "$tools_only" = 0 ]; then
  # shellcheck disable=SC1091
  . "$tools/env.sh"
  cd "$repo"
  say "npm packages (from package-lock.json)"
  npm run setup
  say "Playwright browsers this system's suites use (the version package-lock.json pins)"
  npx playwright install $(node scripts/lib/playwrightBrowsers.mjs names)
  say "Python sandbox packages (from sandbox/uv.lock)"
  uv sync --project sandbox --locked
  say "Learn's Python files (checked against their hashes)"
  npm run learn:vendor
  say "the Git sync program the desktop app starts"
  "$tools/bin/poutine-swift-env" swift build --package-path swift/PoutineGitCore --product PoutineGitRemote -j 4
  say "Swift packages whose licence texts the notices check reads"
  # Once any package has a checkout, the check wants every pinned one, including those Linux never builds.
  dirs=$(node --input-type=module -e "import { swiftResolveDirs } from './scripts/lib/thirdPartyNotices.mjs'; console.log(swiftResolveDirs(process.cwd()).join('\n'))")
  while IFS= read -r dir; do
    [ -z "$dir" ] || "$tools/bin/poutine-swift-env" swift package --package-path "$dir" resolve </dev/null
  done <<<"$dirs"
fi

say "done. In each new shell: . \"$tools/env.sh\""
