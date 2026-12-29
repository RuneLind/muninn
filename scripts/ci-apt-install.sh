#!/usr/bin/env bash
# Installs apt packages on a CI runner without depending on the mirror's speed.
#
#   ci-apt-install.sh key <pkg>...                  cache key for the packages
#   ci-apt-install.sh install <deb-dir> <pkg>...    install, downloading only if needed
#
# Called by .github/actions/apt-install, which caches <deb-dir>. The Azure mirror
# is at times 200 to 1,800 times slower than normal: a 63 MB ffmpeg install that
# takes 17 s took 5, 13 and 39 minutes on 2026-12-28 and 29.
set -euo pipefail

# Seconds. A normal download takes a few; the first limit is what a slow mirror costs.
FIRST_LIMIT=${APT_FIRST_LIMIT:-60}
FALLBACK_LIMIT=${APT_FALLBACK_LIMIT:-300}
FALLBACK_HOST=${APT_FALLBACK_HOST:-archive.ubuntu.com}

# The .debs are what this package set lacks on top of what the image has
# installed, so the key hashes both, and this script.
key() {
  { dpkg-query -W; printf '%s\n' "$@"; cat "${BASH_SOURCE[0]}"; } | sha256sum | cut -c1-32
}

install_debs() {
  compgen -G "$dir/*.deb" > /dev/null || return 0 # everything was installed already
  # With no package lists apt can only take these files. With them it prefers the
  # mirror for a version that both have. It reads the files as root, because its
  # own user has no access to a runner's home directory.
  local lists
  lists=$(mktemp -d)
  sudo apt-get install -y --no-install-recommends \
    -o Dir::State::lists="$lists" -o APT::Sandbox::User=root "$dir"/*.deb
}

# A missing package would otherwise only skip the tests that need it.
all_installed() {
  local pkg
  for pkg in "$@"; do
    [ "$(dpkg-query -W -f '${db:Status-Status}' "$pkg" 2>/dev/null)" = installed ] \
      || { echo "not installed: $pkg"; return 1; }
  done
}

download() {
  local limit=$1; shift
  sudo timeout -k 10 "$limit" sh -c '
    dir=$1; shift
    apt-get update &&
    apt-get install -y --no-install-recommends --download-only -o Dir::Cache::archives="$dir" "$@"
  ' sh "$dir" "$@"
}

use_fallback_mirror() {
  sudo find /etc/apt -type f \( -name '*.list' -o -name '*.sources' -o -name 'apt-mirrors.txt' \) \
    -exec sed -i -E "s#https?://([a-z0-9-]+\.)+archive\.ubuntu\.com#http://$FALLBACK_HOST#g" {} +
}

install() {
  dir=$(realpath -m "$1"); shift
  if compgen -G "$dir/*.deb" > /dev/null; then
    if install_debs && all_installed "$@"; then return; fi
    echo "::warning::the cached .debs did not install; downloading them again. Delete the cache entry ${APT_CACHE_KEY:-} (gh cache delete), or every run does this"
    sudo rm -rf "$dir"
  fi
  mkdir -p "$dir/partial"

  # The image's Microsoft package source answers 403 at times, which fails any
  # `apt-get update`. No job installs from it.
  { sudo grep -rl packages.microsoft.com /etc/apt/sources.list.d || true; } | xargs -r sudo rm -v

  if ! download "$FIRST_LIMIT" "$@"; then
    echo "::warning::apt download failed or took over ${FIRST_LIMIT}s; trying $FALLBACK_HOST"
    use_fallback_mirror
    # The mirrors can list different versions; a mix of both would be installed.
    sudo rm -f "$dir"/*.deb
    download "$FALLBACK_LIMIT" "$@"
  fi
  sudo rm -rf "$dir/partial" "$dir/lock"
  sudo chown -R "$(id -u):$(id -g)" "$dir"
  install_debs
  all_installed "$@"
}

cmd=${1:?usage: ci-apt-install.sh key|install ...}; shift
case $cmd in
  key) key "$@" ;;
  install) install "$@" ;;
  *) echo "unknown command: $cmd" >&2; exit 2 ;;
esac
