---
name: team-work
description: Build a committed plan from docs/plans unit by unit, test first, committing at each boundary and running the plan's verification. Use after /team-plan, or when asked to /team-work a plan.
---

# /team-work <plan>

Second step of the team routine: plan, work, ship, babysit. The standard is `docs/principles/`.

## Read first

1. The plan file. Its "Principles that apply" list is the checklist for this step.
2. `docs/principles/process.md` (Build stage), `docs/principles/code.md`, `docs/principles/testing.md`.
3. The area files the plan names, and nothing else.

## Steps

For each unit in the plan, in order:

1. **Find the tests first.** Locate the existing tests for the code the unit changes (`tests/`, `e2e/`). Read them before touching code.
2. **Write the failing test.** New logic gets a test that fails without the change (T1); a bug fix starts with a test that reproduces the bug (T2); a risky path gets its failure paths (T3). Run it and see it fail.
3. **Change the code.** Only what the unit needs. Reuse helpers in `src/server` and `src/lib` before writing new ones (C5). Follow `CLAUDE.md` and the glossary.
4. **Run the unit's check.** The test file, then `npm run lint` and `npm run typecheck`. Database suites need `TEST_DATABASE_URL` (a local disposable PostgreSQL).
5. **Commit** at the unit's boundary with a plain sentence saying what changed and why.
6. **Leave evidence.** Note the command and result, or the screenshot path, for the PR's Verification section.

When the build departs from the plan, update the plan in the same branch and say why.

## Finish

Run the plan's full verification, at least `npm run check` for product code. Everything must pass locally before `/team-ship`. Do not widen scope beyond the plan: new findings become new issues.

## Output

Reply with which units are done, the verification result, and anything that departed from the plan. Then hand over to `/team-ship`.
