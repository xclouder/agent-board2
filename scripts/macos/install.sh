#!/bin/sh
set -eu
umask 077
version='@VERSION@'
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) arch=arm64 ;;
  Darwin-x86_64) arch=x64 ;;
  *) echo "Requires macOS on Apple Silicon or Intel" >&2; exit 1 ;;
esac
if [ "$(id -u)" = 0 ]; then echo "Run as the logged-in user without sudo" >&2; exit 1; fi
if [ "$arch" = arm64 ]; then sha='@ARM64@'; else sha='@X64@'; fi
root="$HOME/.local/share/agentboard2-daemon"
if [ "${1:-}" = --update ] && [ -x "$root/current/bin/node" ]; then
  installed=$("$root/current/bin/node" "$root/current/manage.cjs" version)
  if [ "$installed" = "$version" ]; then echo "Already installed $version"; exit 0; fi
fi
mkdir -p "$root"
dir=$(mktemp -d "$root/$version.XXXXXXXX")
trap 'if ! [ "$root/current" -ef "$dir" ]; then rm -rf "$dir"; fi' EXIT
if [ "${1:-}" = --archive ]; then
  archive=$2
  shift 2
else
  archive="$dir/download.tgz"
  curl -fsSL --proto '=https' --retry 3 -o "$archive" \
    "https://github.com/xclouder/agent-board2/releases/download/v$version/AgentBoard2-daemon-macos-$arch-$version.tgz"
fi
actual=$(shasum -a 256 < "$archive")
if [ "${actual%% *}" != "$sha" ]; then echo "Daemon archive checksum mismatch" >&2; exit 1; fi
tar -xzf "$archive" -C "$dir"
rm -f "$dir/download.tgz"
chmod 700 "$dir/bin/node" "$dir/agentboard2-daemon" \
  "$dir/node_modules/node-pty/prebuilds/darwin-$arch/spawn-helper" \
  "$dir/node_modules/@vscode/ripgrep-universal/bin/darwin-$arch/rg"
"$dir/bin/node" "$dir/daemon.cjs" --version
"$dir/bin/node" "$dir/manage.cjs" install "$@"
