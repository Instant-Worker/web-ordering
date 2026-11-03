# <Short title> (#<issue>)

Copy this file to `docs/plans/YYYY-MM-DD-<issue>-<slug>.md`. Required for a change over about 300 lines, one that touches a risky path, or one that spans Order, Studio and Counter (`docs/principles/process.md`).

## Problem

What the issue asks, in one paragraph, and who notices when it is done.

## Research

What the code does today, with `file:line` evidence. Which of the issue's claims held and which did not (G2). Existing tests that cover this area.

## Principles that apply

The area files and numbered principles this change must meet (for example `data-security.md` D2, D5; `testing.md` T3). `/team-work` follows this list and `/team-ship` reviews against it.

## Desain (Figcraft)

Links to the design in Figcraft (https://figcraft.instantserver.dev/), one per screen where there is one. Write "no UI" when the plan changes no screen.

## Units

Each unit is one reviewable commit or one stacked PR.

1. **<Unit>**: what changes, which files, which test proves it.
2. ...

## Definition of Done

- [ ] Each acceptance criterion of the issue, restated so it can be checked.
- [ ] Tests named in the units exist and fail without the change.

## Verification

The commands and screenshots that prove it: `npm run check`, a specific test file, a database suite, a Playwright run, phone-width screenshots.

## Rollout

Migration order, env vars, Coolify changes, manual steps after merge and who does them. How to roll back.

## Plan review

One pass against coherence, feasibility and the `CLAUDE.md` rules it touches. Findings and what changed because of them.
