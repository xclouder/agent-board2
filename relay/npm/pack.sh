#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <mix-release-directory> <output-directory>" >&2
  exit 1
fi

relay=$(realpath "$(dirname "$0")/..")
release=$(realpath "$1")
mkdir -p "$2"
output=$(realpath "$2")
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

test -x "$release/bin/agentboard2_relay"
cp "$relay/npm/package.json" "$relay/npm/bin.sh" "$relay/README.md" "$relay/LICENSE" "$stage/"
cp "$relay/../THIRD_PARTY.md" "$stage/"
cp -a "$release" "$stage/runtime"
rm -f "$stage/runtime/releases/COOKIE"
chmod +x "$stage/bin.sh"
(cd "$stage" && npm pack --pack-destination "$output")
