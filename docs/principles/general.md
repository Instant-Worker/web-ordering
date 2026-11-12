# General principles

These apply to every change. Enforcement is named for each; "review only" means Hermes and people check it and nothing automated does yet.

**G1. Every change starts from an issue.** The GitHub issue states the problem and what done looks like, and the PR says `Closes #N` (or `Refs #N`).
Why: work without a stated problem cannot be checked against one.
Enforced by: the `PR hygiene` CI job (the issue must exist) and the PR template.

**G2. Check the premise before building.** Research the issue's claims against the real code, with file and line evidence. A wrong premise costs least when caught in the plan.
Why: most wasted work in this repo came from building on an assumption about the code.
Enforced by: review only (the plan's Research section).

**G3. Evidence over assertion.** "It works" means a test, a command's output or a screenshot, named in the PR. A green suite proves only what it covers.
Why: the reviewer and the owner cannot rerun your head.
Enforced by: the PR template's Verification section; review.

**G4. Small, reversible steps.** Changes land in reviewable pieces, and every change knows how it would be rolled back.
Why: a PR over about 1,000 changed lines is hard for anyone to review properly.
Enforced by: the `PR hygiene` CI job warns on large diffs; the PR template's Rollout section.

**G5. The written standard is the bar, whoever reviews.** Hermes and people apply the same written rules. A rule that lives only in someone's head, or only in a reviewer prompt, is not a rule.
Why: an unwritten rule is applied unevenly and cannot be changed in a PR.
Enforced by: `review.md`; review.

**G6. Risk decides how much process.** Money and payments, auth, migrations, the ESB push and the AI seam get more: a plan, a second review pass, a higher bar in review (no person signs off, ADR-060). A copy change gets less.
Why: those paths fail in ways a guest or merchant pays for.
Enforced by: `review.md` escalation; `.github/CODEOWNERS` lists the paths.

**G7. Done includes production.** Merged is not done. Manual steps, env vars, production migrations and Coolify changes are part of the change, with an owner and a checkbox.
Why: a merge to `main` deploys itself (ADR-032), but nothing fails while a manual step is missing.
Enforced by: the PR template's "Manual steps after merge" section.

**G8. Every miss teaches once.** A bug the tests missed becomes a guard test where one can be written, otherwise a lesson in `docs/solutions/` or a rule in `CLAUDE.md`.
Why: the next person, or the next Claude thread, should not hit it again.
Enforced by: the PR template's Lesson section; `/team-ship`.
