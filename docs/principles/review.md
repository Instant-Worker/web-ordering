# Review standard

What the reviewer (Hermes, a person, or `/team-ship`'s own pass) checks on every PR, and how the author answers. Hermes reads this file on every PR, so changing it here changes the review.

## What review checks

1. Correctness and regressions: does the diff do what the issue asks, and does anything that worked before break?
2. The plan's Definition of Done, when the PR links a plan in `docs/plans/`.
3. Every rule in `CLAUDE.md`, `AGENTS.md` and `docs/principles/` that the diff touches, including the ordering and payment rules.
4. Evidence: the Verification section names a test, output or screenshot for each claim (G3).
5. The PR template is complete, including manual steps after merge and the Lesson line.

## Severity

- **Blocking**: wrong behaviour, a broken `CLAUDE.md` rule, a security or money risk, missing tests for changed business rules, or a migration that edits an applied one. Blocks the merge. Each blocking finding cites `file:line` and quotes the line.
- **Should-fix**: a real problem that does not break behaviour (a misleading name, a missing edge-case test, duplicated logic). Fixed in this PR unless the author says why not.
- **Note**: style or an idea for later. The author may leave it, with a one-line reply.

Only blocking findings stop a merge. The review verdict is APPROVED only when no blocking finding is open.

## Escalation

The reviewer hands the PR to the code owner in `.github/CODEOWNERS` when:

- the diff touches a risky path in `process.md` (money and payments, auth, migrations, the ESB push, the AI seam, delivery), or
- the reviewer is unsure whether a finding is blocking.

That owner approves the PR itself, not only the release. **This approval is advisory, not a merge gate** (owner decision, 2026-10-18, #266). GitHub does not enforce it on this plan — branch protection and "Require review from Code Owners" are unavailable on a private repository here, and CODEOWNERS names the same login the owner's agent opens PRs with, so a code-owner approval can never satisfy "approved by someone other than the author". A PR that touches a risky path merges on `CI Report`, `PR hygiene` and `servana-reviewer` like any other; the owner's approval is the extra care that happens before it, not a check that blocks it.

What is *not* advisory is the reviewer's verdict: `servana-reviewer` on the head is the only independent signal in the flow, and a review from the same account that authored the PR is not a review.

## Answering review

- The author answers every finding: fixed (with the commit), or why not. A finding is never silently ignored.
- A fix for a blocking finding comes with a test that would have caught it, where one can be written.
- After fixes, the next review is the one that counts: read the latest review, not an earlier one, and loop until it is APPROVED.

## Misses

A bug that reached production after passing review becomes a guard test or a line in this standard (G8). Add it here when it is a review rule, in `CLAUDE.md` when it is a product rule.
