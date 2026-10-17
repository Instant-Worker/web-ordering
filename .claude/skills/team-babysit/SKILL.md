---
name: team-babysit
description: Drive a PR to mergeable - answer every Hermes finding, fix failing CI, merge main in, and merge only under the merge rule in docs/principles/git.md. Use after /team-ship, on PR activity events, or when asked to /team-babysit a PR.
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
2. **CI red.** Read the failing job's log (`CI Report`, `PR hygiene`). Reproduce it locally, fix the root cause, run the same check green, then push. "Flake" is not a cause. Never skip or disable a test.
3. **The latest Hermes review, and Codex's.** Always the newest one, not an earlier one. For every finding: fix it and reply with the commit, or reply with why not, citing the principle or rule. Blocking and should-fix findings are fixed in this PR; notes get a one-line answer. Resolve the threads you addressed.
4. **Ask for the re-review.** Once the fix is pushed and every finding of the latest review has a reply, remove `review:changes-requested` and add `review:re-requested` (git.md P6). Loop until the latest Hermes review is APPROVED with no open blocking finding.
5. **Ready.** A PR is opened ready (ADR-060); if an older one is still a draft, mark it ready.
6. **Escalate** instead of guessing only when a finding needs the owner's judgement (a product call); risky paths need no separate owner approval (ADR-060).
7. **Merge** only when P6 holds on the current head: `CI Report`, `PR hygiene` and `servana-reviewer` green, latest Hermes review APPROVED (`review:approved`), no conflict. The `Auto merge` workflow merges it; do not merge by hand. If it has not merged, read that workflow's last run: it prints why each PR is waiting. After the merge, check the `Deploy production` job, tick the manual steps you own, and ask the owner for the rest.
8. **Close the loop.** Comment on the issue with how it was fixed, then close it (P7).

## Pace

No tight polling loop. Wait for the next PR event, or check again on a long interval. Say nothing to the owner between events unless something needs them.

## Output

One reply when the PR is ready or merged, or when a blocker needs the owner. Progress between those goes in the status checklist.
