#!/bin/sh
set -eu
umask 077
dir="$HOME/.local/share/agentboard2-daemon/current"
if [ "${1:-}" = update ]; then
  tmp=$(mktemp)
  trap 'rm -f "$tmp"' EXIT
  curl -fsSL --proto '=https' --retry 3 -o "$tmp" \
    https://github.com/xclouder/agent-board2/releases/latest/download/install-agentboard2-daemon.sh
  /bin/sh "$tmp" --update
else
  exec "$dir/bin/node" "$dir/manage.cjs" "$@"
fi
