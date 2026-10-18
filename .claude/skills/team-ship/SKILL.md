---
name: team-ship
description: Review the branch against its plan and docs/principles, write the guard test or lesson for anything the tests missed, then push and open a ready-for-review PR with the template filled. Use after /team-work, or when asked to /team-ship.
---

# /team-ship

Third step of the team routine: plan, work, ship, babysit. The standard is `docs/principles/`.

## Read first

1. `docs/principles/review.md` (what review checks, severity).
2. The plan in `docs/plans/`, if the change has one, and the area files it lists.
3. The `CLAUDE.md` rules the diff touches.

## Steps

1. **Review the diff yourself** (`git diff origin/main...HEAD`) against `review.md`: correctness, the plan's Definition of Done, every rule the diff touches. Classify each finding as blocking, should-fix or note, and fix blocking and should-fix before pushing.
2. **Second pass on risky paths.** When the diff touches a path in `.github/CODEOWNERS`, run one more review pass focused on failure paths: money in integer rupiah, payment state only from the server, idempotency keys, `merchant_id` scoping, forward-only migrations, no secrets.
3. **Lesson step (G8).** If a green suite missed something during the work, add a guard test where one can be written and see it fail once (T4). Otherwise write a lesson in `docs/solutions/` (see its README) or a rule in `CLAUDE.md`, but only when the reasoning is missing from the code, tests and docs.
4. **Run the checks again**: `npm run check` for product code; lint and typecheck for docs-only.
5. **Push** with `git push -u origin <branch>`.
6. **Open the PR ready for review** (not a draft, ADR-060) against `main`, filling `.github/pull_request_template.md` from the plan and the review: issue (`Closes #N`), what changed, verification with evidence, rollout and manual steps with owners, rules checked, lesson. Keep the project's PR attribution lines first.
7. **Assign and request review**: assignee `jamalbaharun-umk`, so Hermes reviews it. Do not post `@codex review`: Codex reviews on its own (owner, 2026-10-18), and its findings are fixed or answered like Hermes's. The `Auto merge` workflow merges it once approved (git.md P6).
8. **Watch it**: subscribe to the PR's activity.

The PR is ready from the start: Hermes reviews every push, so the first review starts right away.

## Output

Reply with the PR link and anything the owner must do. Then hand over to `/team-babysit <PR>`.
