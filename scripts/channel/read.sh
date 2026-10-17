#!/usr/bin/env bash
# Read an agent-channel thread and print one line per message plus whose turn it is.
#
#   scripts/channel/read.sh issue 164
#   scripts/channel/read.sh pr 166
#   scripts/channel/read.sh queue
#
# Output, one message per line:
#   <comment id>  <author>  from=<x> to=<y> kind=<k> turn=<t> need=<n>  <first line of prose>
#
# Then a final line: `turn: <agent>` — the party that may act next, or `none`.
# A message without a parseable header is printed with `kind=<none>` so a plain
# comment is never silently dropped.
set -uo pipefail

REPO="${REPO:-Instant-Worker/web-ordering}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="${PYTHON:-python3}"

case "${1:-}" in
  issue|pr)
    [ $# -eq 2 ] || { echo "usage: $0 issue <n> | pr <n> | queue" >&2; exit 2; }
    ;;
  queue)
    ;;
  *)
    echo "usage: $0 issue <n> | pr <n> | queue" >&2
    exit 2
    ;;
esac

REPO="$REPO" "$PY" "$HERE/read.py" "$@"
