#!/usr/bin/env bash
# Fixture for issue #541: the deploy gate must judge a merged pull request by the reviewer's verdict on
# the head it merged at, not by the label alone (the label is stale once `Auto merge` merged on an
# APPROVED review). Runs the gate's window loop from .github/workflows/ci.yml with a stubbed GitHub, so
# dropping the verdict lookup — the pre-#553 code — fails here.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
wf="${here}/.github/workflows/ci.yml"
for fn in deploy_block review_verdict reviews_of was_merged dnm_holds; do
  eval "$(sed -n "/^          ${fn}() {/,/^          }/p" "${wf}")"
  declare -F "${fn}" >/dev/null || { echo "${fn} not found in ci.yml"; exit 1; }
done
loop="$(sed -n '/^          blocked=""$/,/^          # `do-not-merge` is a hold/p' "${wf}" | sed '$d')"
[ -n "${loop}" ] || { echo "gate window loop not found in ci.yml"; exit 1; }

api="https://api.invalid"
SHA=c1
WINDOW=30
BEFORE=0000000000000000000000000000000000000000
REVIEWER_LOGIN=jamalbaharun
r() { printf '{"user":{"login":"jamalbaharun"},"state":"%s","commit_id":"%s","submitted_at":"2026-10-20T17:%s:00Z"}' "$1" "$2" "$3"; }

# $1 the reviewer's reviews JSON, $2 the labels on #538
run() {
  reviews="$1"; labels_json="$2"
  fetch() {
    case "$1" in
      */compare/*) echo '{"commits":[{"sha":"c1"}]}' ;;
      */commits?sha=*) echo '[{"sha":"c1"}]' ;;
      */commits/c1/pulls) echo '[{"number":538,"state":"closed"}]' ;;
      */issues/538/labels) echo "${labels_json}" ;;
      */issues?labels=*) echo '[]' ;;
      */pulls/538/reviews*) echo "${reviews}" ;;
      */pulls/538) echo '{"head":{"sha":"h1"}}' ;;
      *) echo "unexpected read: $1" >&2; return 1 ;;
    esac
  }
  list=(c1)
  blocked=""
  eval "${loop}" >/dev/null
  printf '%s' "${blocked}"
}

fail=0
check() {
  local got; got="$(run "$2" "$3")"
  if [ "${got}" = "$4" ]; then echo "ok   $1 -> '${got}'"; else echo "FAIL $1 -> '${got}', want '$4'"; fail=1; fi
}

# The #541 shape: merged on an APPROVED head, label never swapped. The gate must deploy.
check "merged, stale changes-requested, head approved" \
  "[$(r APPROVED h1 00)]" '[{"name":"review:changes-requested"}]' ""

# Same label, but the reviewer changed their mind on that head: the gate must keep refusing.
check "merged, changes-requested on the merged head" \
  "[$(r APPROVED h1 00),$(r CHANGES_REQUESTED h1 05)]" '[{"name":"review:changes-requested"}]' " #538(review:changes-requested)"

# Approval on an older commit is not evidence about the head that merged.
check "merged, approved an older head only" \
  "[$(r APPROVED h0 00)]" '[{"name":"review:changes-requested"}]' " #538(review:changes-requested)"

# No label, no block — the verdict lookup must not invent one.
check "merged, no label" \
  "[$(r APPROVED h1 00)]" '[]' ""

exit "${fail}"
