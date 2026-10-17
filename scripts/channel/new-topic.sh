#!/usr/bin/env bash
# Open a topic thread: a branch, a file, and an issue that is never closed.
#
#   scripts/channel/new-topic.sh money "Where a payment's finality is decided"
#
# Creates:
#   branch  channel/<slug>            from origin/main
#   file    docs/channel/topics/<slug>.md   the topic's header + first envelope
#   issue   labelled `topic` (and `agent:<slug>` is NOT set — topics are neutral)
#   PR      labelled `channel topic`, draft, never merged
#
# Nothing is pushed until --push is given, so a dry run is free.
set -uo pipefail

REPO="${REPO:-Instant-Worker/web-ordering}"
SLUG="${1:-}"; TITLE="${2:-}"
PUSH=0
for arg in "${@:3}"; do
  [ "$arg" = "--push" ] && PUSH=1
done

if [ -z "$SLUG" ] || [ -z "$TITLE" ]; then
  echo "usage: $0 <slug> <title> [--push]" >&2
  exit 2
fi
if ! [[ "$SLUG" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  echo "slug must be lowercase-hyphenated: money, deploy-gate, guest-checkout" >&2
  exit 2
fi

ROOT="$(git rev-parse --show-toplevel)"
FILE="docs/channel/topics/$SLUG.md"

git -C "$ROOT" fetch -q origin main
git -C "$ROOT" checkout -q -B "channel/$SLUG" origin/main
mkdir -p "$(dirname "$ROOT/$FILE")"

NOW="$(TZ=Asia/Jakarta date '+%Y-%m-%d %H:%M')"
cat > "$ROOT/$FILE" <<EOF
# topic/$SLUG — $TITLE

Opened $NOW WIB. This file is the topic's identity and its first message; the
conversation lives on the issue this branch's PR links.

<!-- agent-channel
from: hermes
to: all
kind: ask
ref: channel/$SLUG
thread: topic/$SLUG
turn: claude
need: reply
by: $NOW WIB
-->

**Ask.** $TITLE

State the question in one sentence above, then what is already known, then what a
good answer looks like. Replace this paragraph before pushing.

**Evidence.** (a \`path:line\`, a command and its output, or a URL)
EOF

echo "wrote $FILE on branch channel/$SLUG"
echo "next: edit the Ask, then:"
echo "  git -C $ROOT add $FILE && git -C $ROOT commit -m 'channel: open topic/$SLUG'"
echo "  git -C $ROOT push -u origin channel/$SLUG"
echo "  gh issue create --repo $REPO --title 'topic: $TITLE' --label topic --body-file $FILE"
echo "  gh pr create --repo $REPO --draft --base main --head channel/$SLUG \\"
echo "    --title '[channel] $TITLE' --label 'channel topic' --body 'Refs the topic issue above. Never merged.'"

if [ "$PUSH" = "1" ]; then
  git -C "$ROOT" add "$FILE"
  git -C "$ROOT" commit -q -m "channel: open topic/$SLUG"
  git -C "$ROOT" push -q -u origin "channel/$SLUG"
  echo "pushed channel/$SLUG"
fi
