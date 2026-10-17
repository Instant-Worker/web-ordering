#!/usr/bin/env bash
# Post one agent-channel message. Validates the envelope before publishing.
#
#   scripts/channel/post.sh pr 166 --from hermes --to claude --kind ask \
#     --ref '#166' --turn claude --need reply --by '2026-10-18 10:00 WIB' \
#     --body-file /tmp/msg.md [--dry-run]
#
#   scripts/channel/post.sh issue 164 ...          # comment on an issue (a topic)
#   scripts/channel/post.sh pr 166 ...             # comment on a pull request
#   scripts/channel/post.sh queue ... --subject 'one line' --body-file /tmp/msg.md
#
# The body file holds the prose only; the header is generated from the flags, so a
# typo in a field cannot reach the thread. `--dry-run` prints the exact comment
# body and changes nothing.
set -uo pipefail

REPO="${REPO:-Instant-Worker/web-ordering}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="${PYTHON:-python3}"

usage() {
  sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

[ $# -ge 1 ] || usage
TARGET="$1"; shift
case "$TARGET" in
  pr|issue|queue) ;;
  *) echo "target must be pr, issue or queue" >&2; usage ;;
esac
# `queue` addresses no number: its message goes into docs/channel/QUEUE.md, not to an issue or PR.
if [ "$TARGET" = "queue" ]; then
  NUMBER=""
else
  [ $# -ge 1 ] || usage
  NUMBER="$1"; shift
  if ! [[ "$NUMBER" =~ ^[0-9]+$ ]]; then
    echo "a $TARGET number must be numeric" >&2
    exit 2
  fi
fi

FROM=""; TO=""; KIND=""; REF=""; THREAD=""; TURN=""; NEED=""; BY=""
BODY_FILE=""; SUBJECT=""; DRY_RUN=0; LINK=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --to) TO="$2"; shift 2 ;;
    --kind) KIND="$2"; shift 2 ;;
    --ref) REF="$2"; shift 2 ;;
    --thread) THREAD="$2"; shift 2 ;;
    --turn) TURN="$2"; shift 2 ;;
    --need) NEED="$2"; shift 2 ;;
    --by) BY="$2"; shift 2 ;;
    --body-file) BODY_FILE="$2"; shift 2 ;;
    --subject) SUBJECT="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --link) LINK="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done

[ -n "$BODY_FILE" ] && [ -f "$BODY_FILE" ] || { echo "--body-file is required and must exist" >&2; exit 2; }
# `queue` writes a row into QUEUE.md; it must name a subject, or the row says nothing.
if [ "$TARGET" = "queue" ] && [ -z "$SUBJECT" ]; then
  echo "--subject is required for the queue" >&2
  exit 2
fi

# Defaults that keep the common case short.
[ -n "$THREAD" ] || THREAD="$([ "$TARGET" = "queue" ] && echo "topic/agent-channel" || echo "$TARGET/$NUMBER")"
[ -n "$FROM" ] || FROM="${CHANNEL_FROM:-hermes}"
[ -n "$TO" ] || TO="all"

TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
{
  "$PY" "$HERE/envelope.py" header --from "$FROM" --to "$TO" --kind "$KIND" \
    --ref "$REF" --thread "$THREAD" --turn "$TURN" --need "$NEED" --by "$BY"
  echo
  cat "$BODY_FILE"
} > "$TMP"

if ! "$PY" "$HERE/envelope.py" check "$TMP"; then
  echo "refusing to post: the envelope is invalid" >&2
  exit 1
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "--- would post to $TARGET ${NUMBER:-queue} ---"
  cat "$TMP"
  exit 0
fi

case "$TARGET" in
  pr)
    gh pr comment "$NUMBER" --repo "$REPO" --body-file "$TMP"
    ;;
  issue)
    gh issue comment "$NUMBER" --repo "$REPO" --body-file "$TMP"
    ;;
  queue)
    [ -n "$SUBJECT" ] || { echo "--subject is required for the queue" >&2; exit 2; }
    # `queue_add.py` appends the row; the prose lives in the body file it writes into the row's link.
    "$PY" "$HERE/queue_add.py" --from "$FROM" --to "$TO" --kind "$KIND" --turn "$TURN" \
      --need "$NEED" --by "$BY" --subject "$SUBJECT" --link "${LINK:-$REF}" --body-file "$BODY_FILE"
    ;;
esac
