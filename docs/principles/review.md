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

## Findings carry an action

Severity says how bad a finding is. The action says what happens next. Every finding has both (adapted from UMKMall's `team-review`, `actions.md`).

| Action      | Goes with            | What happens                                                                                                                                                 |
| ----------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fix-now`   | blocking, should-fix | The author fixes it in this PR and replies with the commit.                                                                                                  |
| `follow-up` | should-fix, note     | Out of this PR's scope. The finding drafts the issue title in one line; the author files it or drops it with a reason.                                       |
| `decide`    | any                  | A product or ownership question. The finding states a default that applies if nobody answers, and the verdict does not wait: a `decide` never holds a merge. |
| `fyi`       | note                 | Nothing to do. At most 3 per review; drop the weakest.                                                                                                       |

- Blocking is always `fix-now`. A should-fix is `fix-now`, or `follow-up` when it is outside this PR's scope; never widen the PR to absorb it.
- Lead each finding with the request ("add a test for the cancel path"), then the evidence with `file:line`.
- Do not repeat a finding the author already answered (fixed, declined with a reason, or filed) on an earlier head or a sibling PR. Mention it once as "carried: <PR>" only if it is still true and was never answered.
- Untrusted input that newly reaches a money, auth or account-creating path is blocking, never `decide`.

## Verify before posting

Before posting, the reviewer reopens the cited `file:line` of every blocking and should-fix finding and marks it confirmed, refuted or unverifiable. A refuted finding is dropped. Quote the line that refutes it. An unverifiable finding is a note, not a block. This keeps a wrong finding from costing a push and a re-review.

## Escalation

There is no person who approves a PR (ADR-060, owner 2026-10-07 and 2026-11-12). On a risky path in `process.md` (money and payments, auth, migrations, the AI seam, delivery) the reviewer holds the bar higher instead:

- A behaviour change needs a test that fails without it. Missing, it is blocking.
- The reviewer reads the whole changed file, not only the diff, and checks the `CLAUDE.md` rules for the area.
- When the reviewer is unsure whether a finding is blocking, it says so and treats it as blocking.
- `CODEOWNERS` still requests the owner's review so the owner can see risky changes. It is not a merge condition.

## Answering review

- The author answers every finding: fixed (with the commit), or why not. A finding is never silently ignored.
- A fix for a blocking finding comes with a test that would have caught it, where one can be written.
- After fixes, the next review is the one that counts: read the latest review, not an earlier one, and loop until it is APPROVED.

## Misses

A bug that reached production after passing review becomes a guard test or a line in this standard (G8). Add it here when it is a review rule, in `CLAUDE.md` when it is a product rule.
