---
name: team-babysit
description: Drive a PR to mergeable - answer every Hermes finding, fix failing CI, merge main in, mark it ready, and merge only under the merge rule in docs/principles/git.md. Use after /team-ship, on PR activity events, or when asked to /team-babysit a PR.
---

# /team-babysit <PR>

Last step of the team routine: plan, work, ship, babysit. The standard is `docs/principles/`; the merge rule is `docs/principles/git.md` P6.

## Read first

1. `docs/principles/review.md` (severity, answering review, escalation).
2. `docs/principles/git.md` (merge rule, never rewrite someone else's branch).
3. The plan and area files the PR touches, to cite when answering findings.

## On every event or check-in

Look at the whole PR on its current head, then work in this order:

1. **Merge conflict.** Merge `main` into the branch and resolve it. Regenerate `package-lock.json` or `src/server/db/types.ts` with their tools, never by hand.
2. **CI red.** Read the failing job's log (`CI Checks`, `PR hygiene`, `CI Report`). Reproduce it locally, fix the root cause, run the same check green, then push. "Flake" is not a cause. Never skip or disable a test.
3. **The latest Hermes review.** Always the newest one, not an earlier one. For every finding: fix it and reply with the commit, or reply with why not, citing the principle or rule. Blocking and should-fix findings are fixed in this PR; notes get a one-line answer. Resolve the threads you addressed.
4. **Loop** until the latest Hermes review is APPROVED with no open blocking finding. Each push asks Hermes to review again.
5. **Ready.** When CI is green and no blocking finding is open, mark the PR ready for review.
6. **Escalate** instead of guessing when a finding needs the owner's judgement, or when the PR touches a risky path in `.github/CODEOWNERS`: ask the owner for approval on the PR, in one line with what to look at.
7. **Merge** only when P6 holds on the current head: `CI Report` green, no conflict, latest Hermes review APPROVED, owner approval on risky paths. After the merge, check the `Deploy production` job, tick the manual steps you own, and ask the owner for the rest.
8. **Close the loop.** Comment on the issue with how it was fixed, then close it (P7).

## Pace

No tight polling loop. Wait for the next PR event, or check again on a long interval. Say nothing to the owner between events unless something needs them.

## Output

One reply when the PR is ready or merged, or when a blocker needs the owner. Progress between those goes in the status checklist.
