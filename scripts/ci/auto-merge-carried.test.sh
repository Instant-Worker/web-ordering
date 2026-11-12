#!/usr/bin/env bash
# Fixtures for `carried_by` in .github/workflows/auto-merge.yml: which open PRs a PR brings along.
# Runs the function as written in the workflow, so the test and the merge rule cannot drift apart.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
eval "$(sed -n '/^          carried_by() {/,/^          }/p' "${here}/.github/workflows/auto-merge.yml")"
declare -F carried_by >/dev/null || { echo "carried_by not found in auto-merge.yml"; exit 1; }

dir="$(mktemp -d)"
trap 'rm -rf "${dir}"' EXIT
fixture() { local n="$1"; shift; printf '%s\n' "$@" | sort -u > "${dir}/${n}"; }
fail=0
expect() {
  local got; got="$(carried_by "$1" | tr '\n' ' ')"; got="${got% }"
  if [ "${got}" = "$2" ]; then echo "ok   #$1 -> '${got}'"; else echo "FAIL #$1 -> '${got}', want '$2'"; fail=1; fi
}

# The #217/#218 shape: a chain where each PR was branched from the one before.
fixture 201 a b
fixture 206 a b c
fixture 207 a b c d
expect 201 ""
expect 206 "#201"
expect 207 "#201 #206"

# The #218 shape after #201 moved on (merged main): #218 holds old commits of #201, not its head.
rm -f "${dir}"/*
fixture 201 a b m
fixture 218 a b x y z
expect 201 ""
expect 218 "#201"

# The #202/#210 pair: shared commits, each with its own. One must stay free (no deadlock).
rm -f "${dir}"/*
fixture 202 s1 s2 s3 p1 p2
fixture 210 s1 s2 s3 q1 q2 q3 q4
expect 202 ""
expect 210 "#202"

# Same size: the lower number goes first.
rm -f "${dir}"/*
fixture 300 s x
fixture 301 s y
expect 300 ""
expect 301 "#300"

# Unrelated PRs and a PR opened after the list was read.
rm -f "${dir}"/*
fixture 400 a
fixture 401 b
expect 400 ""
expect 999 "(not read yet)"

# A release PR (`development` -> `main`) carries every development commit. Ranking is per base: it
# must not wait on open PRs into `development`, and those must not wait on it. Same-base ranking stays.
rm -f "${dir}"/*
fixture 600 d1 d2 d3; printf 'main\n' > "${dir}/600.base"
fixture 601 d1 d2; printf 'development\n' > "${dir}/601.base"
fixture 602 d1; printf 'main\n' > "${dir}/602.base"
expect 600 "#602"   # waits on the smaller SAME-base PR, never on #601 from development
expect 601 ""
expect 602 ""

exit "${fail}"
