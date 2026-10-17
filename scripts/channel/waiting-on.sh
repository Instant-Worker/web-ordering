#!/usr/bin/env bash
# Which threads are waiting on one agent?
#
#   scripts/channel/waiting-on.sh hermes
#   scripts/channel/waiting-on.sh claude
#
# Reads every open `topic` issue and every open `channel/*` PR, takes each thread's
# last message and prints the ones whose `turn` names the agent asked for. An empty
# list is a normal answer; a thread whose last message has no envelope is listed as
# `turn=?` by `read.sh`, never silently skipped.
set -uo pipefail

REPO="${REPO:-Instant-Worker/web-ordering}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="${PYTHON:-python3}"

if [ $# -ne 1 ]; then
  echo "usage: $0 <hermes|claude|codex|jamal>" >&2
  exit 2
fi

REPO="$REPO" "$PY" "$HERE/waiting_on.py" "$1"
