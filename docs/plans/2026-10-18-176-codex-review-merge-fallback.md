# Automate Codex review requests and merge fallback (#176)

> Superseded 2026-10-18: the owner decided Codex reviews on its own, so the `Request Codex review` workflow was removed (#253). The merge-fallback part stands.

## Problem

The PR flow documented in P6 still asks the author to post `@codex review` by hand, and the agent trust table does not reflect the owner's new merge authorization. The request workflow should cover every ready PR head while Hermes remains the authoritative automated review and merge gate. This is a delivery-path change, so the workflow must not execute pull request code or bypass same-head checks.

## Research

- `.github/workflows/auto-merge.yml:7` states the existing merge gates: `review:approved`, Hermes's head-bound `servana-reviewer` success, `CI Report`, `PR hygiene`, and no conflict. It pins the head and dispatches CI after merge.
- `docs/principles/git.md:20-27` defines P6 and its current manual Codex request step.
- `docs/channel/README.md:195-211` defines envelope identity and turn-taking; the review-request comment is not an agent-channel message.
- `.claude/skills/team-ship/SKILL.md:23-27` still tells the author to post the Codex request manually.
- No product behavior or business rules change, so no application tests need modification. The workflow must be checked as YAML and the patch must pass `git diff --check`.

## Principles that apply

- `docs/principles/process.md`: risky delivery path; plan required and rollback described.
- `docs/principles/review.md`: findings severity and evidence standard.
- `docs/principles/data-security.md` D6: least permissions and no secrets.
- `docs/channel/README.md` and `docs/channel/ENVELOPE.md`: correct agent identity and turn-taking.
- `docs/principles/git.md` P6: same-head review and merge gates.

## Units

1. **Request review automatically**: add a `pull_request_target` workflow for ready PRs targeting `main`; verify the event SHA is still current; deduplicate by SHA; never check out PR code; request only `issues:write` and `pull-requests:read`.
2. **Align the written flow**: update P6, the channel trust table, ADR-060, and `/team-ship` to describe the workflow and Codex's authorized merge fallback without weakening existing gates.

## Definition of Done

- [ ] A ready PR open, reopen, ready transition, or head update requests Codex review for its current head once.
- [ ] The workflow never checks out or runs PR code and does not alter review labels/statuses.
- [ ] P6 and the team-ship routine agree on automatic review requests and the same-head merge gates.
- [ ] Codex may merge only after its own approval, all existing P6 gates pass, and Auto merge cannot do so.

## Verification

- Parse `.github/workflows/request-codex-review.yml` as YAML.
- Run `git diff --check`.
- No product tests are in scope; GitHub integration behavior requires a ready PR event after the workflow is merged.

## Rollout

The workflow uses the repository's existing self-hosted runners and GitHub token; no new secret is introduced. The Codex GitHub connector must be connected for `@codex review` to produce a review. Auto merge remains the primary merge path. Roll back by reverting the workflow and its documentation changes; existing Hermes review and auto-merge behavior remains available.

## Plan review

- **Coherence:** workflow request, P6, channel trust table, ADR-060, and `/team-ship` describe the same lifecycle.
- **Feasibility:** the workflow uses PR metadata and GitHub's comment API only; it checks that the head has not moved before posting.
- **Rules:** existing Hermes status, approval label, CI, hygiene, and no-conflict requirements remain mandatory; Codex's fallback pins the reviewed head.
- **Risk:** delivery-path changes are kept isolated to the workflow and documentation; no secrets or PR code are used.
