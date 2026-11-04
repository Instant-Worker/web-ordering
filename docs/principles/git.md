# Git, PRs and issues

**P1. One issue, one branch, one PR.** The PR body says `Closes #N` for the issue it finishes, or `Refs #N` when it is one step of a larger issue. Issues and PRs are assigned to the owner (`jamalbaharun-umk`) so Hermes reviews them.
Enforced by: the `PR hygiene` CI job checks that a referenced issue exists; `ticket:none` is the written override for a PR with no issue (say why in the PR).

**P2. Commit messages say what changed and why**, in a plain sentence (see `git log`). Commit at each logical boundary of the plan, not once at the end.
Enforced by: review only.

**P3. Fill in the PR template.** Issue, what changed, verification, rollout and migration order, manual steps after merge with an owner, rules checked, lesson.
Enforced by: `.github/pull_request_template.md`; Hermes (`review.md`).

**P4. Size, and every PR targets `main`.** Under about 1,000 changed lines (`process.md`, Size). Split larger work into PRs that each target `main`, one plan unit each: open the next unit when the one it depends on has merged, or make the units independent. Stacked PRs (a PR based on another feature branch) are not allowed (owner, 2026-10-18): #182 was merged into a feature branch and never reached production, and #192 was closed when its base branch was deleted. PR hygiene fails a PR whose base is not `main`. To fix one, retarget it to `main` and then close and reopen it: a retarget fires only `edited`, which does not start CI, so without the reopen the head never gets a `CI Report` and Auto merge waits forever. A stacked PR has no `CI Report` at all until it targets `main`. A branch built on another open PR's branch is stacked too, even when it targets `main`: merging it brings the other PR in unreviewed (#217 brought #203, #218 brought #201, #206, #207 and #209). Branch from `main`, and merge only `main` into your branch.
Enforced by: the `PR hygiene` CI job warns on size (it does not fail) and fails a base other than `main`. `Auto merge` does not merge a PR that carries commits of another open PR ranked before it (fewer commits, then lower number; `scripts/ci/auto-merge-carried.test.sh` pins the rule), or one labelled `do-not-merge`. Hermes or the owner adds `do-not-merge` to hold an approved PR for a risk they name, and removes it to release the hold. It is never added to wait for a QA smoke (owner, 2026-11-03): QA smokes on production after the merge and files findings as issues. There is no limit on open PRs. A PR merged by hand while it carries `do-not-merge`, or `review:changes-requested` on a head Hermes did not approve, gets a warning comment (`Merged while held` workflow). The deploy gate in `ci.yml` refuses production while any merged PR whose merge commit is in the tree being deployed still carries `do-not-merge`, however long ago it merged; `review:skip` does not lift it, and a PR closed without merging holds nothing (#515, #559, #570). A PR gabungan (several source PRs in one) follows the extra rules in `process.md`, "PR gabungan". It opens like any PR and merges on `CI Report` green plus Hermes's APPROVED verdict on the head; QA smokes any UI part on production after the deploy and files findings as issues.

**P5. Never rewrite someone else's branch.** No force-push, rebase or amend on a branch you did not create; merge `main` in instead. Never skip or disable a test to get green.
Enforced by: review only.

**P6. The PR flow is automatic (ADR-060).** No person has to act between open and merge.

1. **Open ready, not draft**, when the branch is finished and `npm run check` (or lint + typecheck for docs) passes. A draft is only for work you are still writing.
2. **On open:** `Closes #N`, assignee `jamalbaharun-umk`. No `@codex review` comment: Codex reviews on its own (owner, 2026-10-18).
3. **CI:** `CI Report` and `PR hygiene` run on every push.
4. **Review:** Hermes reviews every push and sets the `servana-reviewer` status on the head plus one label: `review:approved` or `review:changes-requested`. Codex reviews on its own; its findings are fixed or answered like Hermes's.
5. **Changes requested:** the author fixes or answers every Hermes and Codex finding (minor and nit included): a reply on each finding naming the fix commit, or why not. Then the author pushes and, in one step, swaps the label `review:changes-requested` for `review:re-requested`.
6. **Re-review:** Hermes's scanner picks up PRs labelled `review:re-requested`, reviews the new head, removes the label and sets `review:approved` or `review:changes-requested` again. Repeat until approved. A PR carries at most one of the three state labels (`review:changes-requested`, `review:re-requested`, `review:approved`) at a time.
7. **Merge right away** when all of these hold on the current head: `CI Report` and `PR hygiene` green, Hermes's approval of that head, no merge conflict, no `do-not-merge` label. Hermes's approval is either its latest verdict on the PR being APPROVED on the current head, or, when it has no verdict on the head (its own PRs, where GitHub refuses the review), `review:approved` with `servana-reviewer` green. A Hermes CHANGES_REQUESTED on the head blocks whatever the labels say (#511, #525), and so does a `review:re-requested` label added after the approval. The deploy gate in `ci.yml` reads the same verdict: `review:changes-requested` on a merged PR does not refuse the deploy when Hermes's latest verdict approved the head it merged at. The `Auto merge` workflow (`.github/workflows/auto-merge.yml`) merges it and dispatches `CI` on `main`. The approval must come from an agent that did not write the PR: Hermes never approves its own PR, which Claude or Codex reviews instead. This is a written rule, not checked by `Auto merge` (owner, 2026-10-18, #266 gap B). If that workflow cannot perform the merge, the owner authorizes Codex to merge a PR it has approved once every same-head gate above passes; Codex pins the reviewed head SHA and never bypasses a gate.
8. **After merge:** the merge deploys (ADR-032); the author checks `Deploy production` and the manual steps.

`review:skip` is the owner's override only, with the reason in a comment.

**P7. Keep issues in sync.** When a PR closes an issue, comment on the issue with how it was fixed, then close it.
Enforced by: review only.
