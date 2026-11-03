#!/usr/bin/env bash
# Fixtures for the deploy gate in .github/workflows/ci.yml ("Refuse a deploy the reviewer blocked"):
# `deploy_block` (what a review label on a pull request in the window holds production with) and
# `dnm_holds` (whether a merged `do-not-merge` pull request holds it, judged by ancestry) and
# `was_merged` (whether a closed pull request merged at all).
# Runs the functions as written in the workflow, so the test and the gate cannot drift apart.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
for fn in deploy_block dnm_holds was_merged; do
  eval "$(sed -n "/^          ${fn}() {/,/^          }/p" "${here}/.github/workflows/ci.yml")"
  declare -F "${fn}" >/dev/null || { echo "${fn} not found in ci.yml"; exit 1; }
done
fail=0
block() {
  local got; got="$(deploy_block "$2" "$(printf '%s\n' $3)" "$4")"
  if [ "${got}" = "$5" ]; then echo "ok   $1 -> '${got}'"; else echo "FAIL $1 -> '${got}', want '$5'"; fail=1; fi
}
holds() {
  local got=clear; if dnm_holds "$2" "$3"; then got=held; fi
  if [ "${got}" = "$4" ]; then echo "ok   $1 -> ${got}"; else echo "FAIL $1 -> ${got}, want $4"; fail=1; fi
}

block "merged, changes requested"                closed "review:changes-requested"             none     "review:changes-requested"
block "merged, changes requested, head approved" closed "review:changes-requested"             approved ""
block "merged, both labels, head approved"      closed "review:approved review:changes-requested" approved ""
block "open, changes requested, head approved"   open   "review:changes-requested"             approved "review:changes-requested"
block "merged, changes requested + skip"         closed "review:changes-requested review:skip" none     ""
block "open, re-requested"                       open   "review:re-requested"                  none     "review:re-requested"
block "merged, re-requested is stale"            closed "review:re-requested"                  none     ""
block "do-not-merge is not a review block"       closed "do-not-merge"                         none     ""
block "approved"                                 closed "review:approved"                      none     ""

# do-not-merge, by ancestry: #559 in the tree, #360 far back in the tree, a PR closed unmerged.
holds "merged, merge commit behind the tip"      2026-10-21T03:05:56Z ahead     held
holds "merged, merge commit is the tip"          2026-10-21T03:05:56Z identical held
holds "merged long ago, still in the tree"       2026-10-19T04:54:26Z ahead     held
holds "merged on a line not deployed"            2026-10-21T03:05:56Z diverged  clear
holds "merge commit newer than the deployed tip" 2026-10-21T03:05:56Z behind clear
# review:skip cannot lift do-not-merge: dnm_holds is not given the labels at all.
holds "closed without merging"                   ""                   ahead     clear
holds "closed without merging (null)"            null                 ahead     clear

exit "${fail}"
