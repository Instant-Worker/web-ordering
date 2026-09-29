# Git, PRs and issues

**P1. One issue, one branch, one PR.** The PR body says `Closes #N` for the issue it finishes, or `Refs #N` when it is one step of a larger issue. Issues and PRs are assigned to the owner (`jamalbaharun-umk`) so Hermes reviews them.
Enforced by: the `PR hygiene` CI job checks that a referenced issue exists; `ticket:none` is the written override for a PR with no issue (say why in the PR).

**P2. Commit messages say what changed and why**, in a plain sentence (see `git log`). Commit at each logical boundary of the plan, not once at the end.
Enforced by: review only.

**P3. Fill in the PR template.** Issue, what changed, verification, rollout and migration order, manual steps after merge with an owner, rules checked, lesson.
Enforced by: `.github/pull_request_template.md`; Hermes (`review.md`).

**P4. Size.** Under about 1,000 changed lines (`process.md`, Size). Split with stacked PRs.
Enforced by: the `PR hygiene` CI job warns; it does not fail.

**P5. Never rewrite someone else's branch.** No force-push, rebase or amend on a branch you did not create; merge `main` in instead. Never skip or disable a test to get green.
Enforced by: review only.

**P6. Merge rule.** A PR merges when all of these hold on its current head:

- `CI Report` is green and there is no merge conflict;
- the latest Hermes review is APPROVED, every finding answered;
- a risky path (`process.md`) has the code owner's approval.

The owner may merge, and a Claude thread may merge once the three hold. A merge deploys (ADR-032), so the thread then checks the deploy job and the manual steps.

**P7. Keep issues in sync.** When a PR closes an issue, comment on the issue with how it was fixed, then close it.
Enforced by: review only.
