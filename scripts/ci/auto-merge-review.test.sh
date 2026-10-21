#!/usr/bin/env bash
# Fixtures for `review_verdict` in .github/workflows/auto-merge.yml (and its copies in ci.yml's deploy gate and merged-hold-warning.yml): does the reviewer's latest verdict approve the head.
# Runs the function as written in the workflow, so the test and the merge rule cannot drift apart.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
eval "$(sed -n '/^          review_verdict() {/,/^          }/p' "${here}/.github/workflows/auto-merge.yml")"
declare -F review_verdict >/dev/null || { echo "review_verdict not found in auto-merge.yml"; exit 1; }
# The deploy gate in ci.yml judges merged pull requests by the same rule; its copy must not drift.
merge_copy="$(sed -n '/^          review_verdict() {/,/^          }/p' "${here}/.github/workflows/auto-merge.yml")"
for wf in ci.yml merged-hold-warning.yml; do
  copy="$(sed -n '/^          review_verdict() {/,/^          }/p' "${here}/.github/workflows/${wf}")"
  if [ -z "${copy}" ] || [ "${merge_copy}" != "${copy}" ]; then
    echo "FAIL review_verdict in ${wf} differs from auto-merge.yml"; exit 1
  fi
  echo "ok   ${wf} and auto-merge.yml share review_verdict"
done
REVIEWER_LOGIN=jamalbaharun
fail=0
r() { printf '{"user":{"login":"%s"},"state":"%s","commit_id":"%s","submitted_at":"%s"}' "$1" "$2" "$3" "$4"; }
expect() {
  local got; got="$(review_verdict "$2" <<<"$3")"
  if [ "${got}" = "$4" ]; then echo "ok   $1 -> ${got}"; else echo "FAIL $1 -> ${got}, want $4"; fail=1; fi
}

expect "no reviews" h1 '[]' none
# The #511/#525 shape: APPROVED on the head, labels never set.
expect "approved on head" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z)]" approved
expect "approved an older commit" h2 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z)]" none
expect "changes requested on head" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z),$(r jamalbaharun CHANGES_REQUESTED h1 2026-10-20T17:05:00Z)]" changes
expect "approved after changes" h1 "[$(r jamalbaharun CHANGES_REQUESTED h1 2026-10-20T17:00:00Z),$(r jamalbaharun APPROVED h1 2026-10-20T17:05:00Z)]" approved
expect "a comment does not undo an approval" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z),$(r jamalbaharun COMMENTED h1 2026-10-20T17:05:00Z)]" approved
expect "dismissed approval" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z),$(r jamalbaharun DISMISSED h1 2026-10-20T17:05:00Z)]" none
expect "someone else's approval" h1 "[$(r codex-bot APPROVED h1 2026-10-20T17:00:00Z)]" none
expect "someone else's later changes do not block" h1 "[$(r jamalbaharun APPROVED h1 2026-10-20T17:00:00Z),$(r codex-bot CHANGES_REQUESTED h1 2026-10-20T17:05:00Z)]" approved

exit "${fail}"
