# Process: from issue to production

What has to be true before a change moves to the next stage. The gate is what makes it move. The team skills in `.claude/skills/` run these stages in order: `/team-plan`, `/team-work`, `/team-ship`, `/team-babysit`.

## Risky paths

Some stages ask for more when a change touches a risky path (G6). The list lives in `.github/CODEOWNERS`; in words:

- **Money and payments**: `src/server/payments`, `src/server/pricing`, `src/server/charges`, `src/server/order`, payment webhooks.
- **Auth and staff access**: `src/server/auth`, `src/server/staff`, `src/server/platform`.
- **Data**: `db/migrations`, `src/server/db`.
- **POS**: `src/server/pos` (the ESB push).
- **AI seam**: `src/server/ai`.
- **Delivery**: `.github/workflows`, `Dockerfile`, `scripts/deploy-coolify.sh`.

## Stages

| Stage | Standard | Gate |
| --- | --- | --- |
| **Issue** | A GitHub issue states the problem, acceptance criteria and area (money, auth, data, POS, AI, UI). Dependencies are linked as other issues, not only described. Assigned to the owner. | The issue exists and is assigned. |
| **Plan** | Required for a change over about 300 lines, one that touches a risky path, or one that spans Order, Studio and Counter. Research with file and line evidence, units, Definition of Done, verification and rollout (`docs/plans/TEMPLATE.md`). One review pass of the plan, findings applied. | Plan committed in `docs/plans/`. |
| **Build** | Work unit by unit. Find the existing tests first. Every unit leaves evidence. Code meets `code.md` and `testing.md`. | The plan's verification passes locally (`npm run check` at minimum for product code). |
| **Review** | Hermes applies `review.md`: correctness, the plan's Definition of Done, the `CLAUDE.md` rules the diff touches. Findings are blocking, should-fix or note. The author answers every Hermes and Codex finding. | The latest Hermes review is APPROVED (`review:approved`, `servana-reviewer` green on the head), with no open blocking finding (ADR-060). |
| **Merge** | Automatic (git.md P6, ADR-060): `CI Report`, `PR hygiene` and `servana-reviewer` green on the head, no merge conflict. PR template complete, manual steps included. A risky path's owner approval is advisory and does not gate the merge (owner decision, 2026-10-18, #266). | The `Auto merge` workflow (branch protection is not enforced on this plan). |
| **Release** | A merge to `main` builds, deploys and verifies the app (ADR-032); the deploy refuses a PR labelled `review:re-requested` or `review:changes-requested`. Manual steps are checked off by their owner. Production migrations run on start (ADR-031), so their order is the file order. | Merging is the release approval: the owner, or a thread under the merge rule in `git.md`. |
| **Operate** | Check the change on https://servana.jamalullail.id and in Sentry after the deploy. Roll back by reverting the PR through a new PR, which redeploys. A migration is never reverted by editing it; write a new forward migration. | No regression after release. |
| **Learn** | Anything a green suite missed becomes a guard test where possible, otherwise a lesson in `docs/solutions/` or a rule in `CLAUDE.md`. | Recorded in the PR template's Lesson section, or in the fix PR for an incident. |

## Size

Keep a PR under about 1,000 changed lines, not counting `package-lock.json`, `docs/plans/`, `src/server/db/types.ts` and screenshots. Split larger work into PRs that each target `main`, one unit of the plan each, opened one after another; stacked PRs are not allowed (`git.md` P4). CI warns above the limit and does not fail.
