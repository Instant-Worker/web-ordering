---
name: team-plan
description: Research a GitHub issue against the real code and commit a plan in docs/plans before building. Use at the start of any issue that needs a plan (over ~300 lines, a risky path, or spanning Order/Studio/Counter), or when asked to /team-plan an issue.
---

# /team-plan <issue>

First step of the team routine: plan, work, ship, babysit. The standard is `docs/principles/`; this skill links to it and does not repeat it.

## Read first

1. `docs/principles/process.md` (stages, risky paths, when a plan is required).
2. `docs/principles/general.md`.
3. Only the area files the issue touches (see the table in `docs/principles/README.md`). Never all of them.
4. `CLAUDE.md`, and any lesson in `docs/solutions/` for the area.

## Steps

1. **Read the issue.** `issue_read` on the GitHub issue. If there is no issue, create one (problem, acceptance criteria, area) and assign it to `jamalbaharun-umk`. If the plan is not required by `process.md`, say so and go straight to `/team-work` with a short unit list in the PR instead.
2. **Branch.** Work on the branch the session names; locally, a worktree per issue (`git worktree add ../wo-<issue> -b <branch> origin/main`). Always start from the latest `main`.
3. **Check the premise (G2).** For each claim in the issue, find the code that confirms or contradicts it, with `file:line`. Find the existing tests for the area before proposing any change. One research pass; do not fan out several agents.
4. **Claim numbers.** A migration or ADR number comes from the project coordinator (next free in project memory), never guessed.
5. **Write the plan.** Copy `docs/plans/TEMPLATE.md` to `docs/plans/YYYY-MM-DD-<issue>-<slug>.md` and fill every section. Under "Principles that apply", list the numbered principles (for example D2, D5, T3) the change must meet.
6. **Review the plan once.** A single pass with this checklist, findings written into the plan's "Plan review" section and applied:
   - Coherence: do the units add up to the Definition of Done?
   - Feasibility: does each unit fit the real code found in step 3?
   - Rules: which `CLAUDE.md` ordering, payment and data rules does it touch, and does each unit meet them?
   - Risk: does it touch a risky path? Then it needs failure-path tests (T3) and the higher bar in `review.md` Escalation (no person signs off, ADR-060).
7. **Commit the plan** on the branch before any code: `Plan #<issue>: <title>`.

## Output

Reply with the plan's path, the units in one line each, and anything only the owner can decide. Then hand over to `/team-work docs/plans/<file>`.

## Model

Default model. A stronger model is worth it for plans on money, auth, migrations or the ESB push.
