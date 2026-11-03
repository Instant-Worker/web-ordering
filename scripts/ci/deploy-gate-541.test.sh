#!/usr/bin/env bash
# Fixtures for issue #541: Deploy gate and merge gate disagree on a stale review:changes-requested
# that rides into main after the PR merges on an approved head.
# The deploy gate must clear the block when the PR is merged AND the head is approved.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
for fn in deploy_block review_verdict; do
  eval "$(sed -n "/^          ${fn}() {/,/^          }/p" "${here}/.github/workflows/ci.yml")"
  declare -F "${fn}" >/dev/null || { echo "${fn} not found in ci.yml"; exit 1; }
done
fail=0
block() {
  local got; got="$(deploy_block "$2" "$(printf '%s\n' $3)" "$4")"
  if [ "${got}" = "$5" ]; then echo "ok   $1 -> '${got}'"; else echo "FAIL $1 -> '${got}', want '$5'"; fail=1; fi
}
verdict() {
  local got; got="$(review_verdict "$2" <<<"$3")"
  if [ "${got}" = "$4" ]; then echo "ok   $1 -> ${got}"; else echo "FAIL $1 -> ${got}, want $4"; fail=1; fi
}
REVIEWER_LOGIN=jamalbaharun
r() { printf '{"user":{"login":"%s"},"state":"%s","commit_id":"%s","submitted_at":"%s"}' "$1" "$2" "$3" "$4"; }

# --- #541 core case: stale review:changes-requested on merged PR with approved head ---
# Before fix: this would FAIL (deploy gate blocks, merge gate approves)
# After fix: deploy_block returns empty (clears block for merged + approved head)
block "merged, stale changes-requested, head approved" closed "review:changes-requested" approved ""

# Also verify the verdict logic matches
verdict "head approved after changes" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z),$(r jamalbaharun CHANGES_REQUESTED h1 2026-10-20T17:05:00Z),$(r jamalbaharun APPROVED h1 2026-10-20T17:10:00Z)]" approved

exit "${fail}"
