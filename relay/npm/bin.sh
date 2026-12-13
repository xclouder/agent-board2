#!/bin/sh
set -eu

directory=$(dirname "$(realpath "$0")")
export RELEASE_DISTRIBUTION="${RELEASE_DISTRIBUTION:-none}"
if [ "$RELEASE_DISTRIBUTION" != none ] && [ -z "${RELEASE_COOKIE:-}" ]; then
  echo "Set RELEASE_COOKIE explicitly when enabling distributed Erlang." >&2
  exit 1
fi
export RELEASE_COOKIE="${RELEASE_COOKIE:-unused}"
if [ "$#" -eq 0 ]; then
  set -- start
fi
exec "$directory/runtime/bin/agentboard2_relay" "$@"
