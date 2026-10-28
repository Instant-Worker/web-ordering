# Principles

One written standard for every change to this repository, whoever writes it and whatever tool they use. People, Claude threads and the Hermes reviewer read the same files (ADR-037).

Read `process.md` first, then only the area files your change touches:

| File | Read it when the change touches |
| --- | --- |
| [`general.md`](general.md) | Always. The eight principles behind everything else. |
| [`process.md`](process.md) | Always. Stages from issue to production and the gate for each. |
| [`review.md`](review.md) | You review a PR, or answer a review. |
| [`code.md`](code.md) | Any TypeScript. Types, lint, errors, size, comments. |
| [`testing.md`](testing.md) | Any logic, or a bug fix. |
| [`data-security.md`](data-security.md) | Money, payments, auth, migrations, merchant data, secrets, ESB. |
| [`frontend.md`](frontend.md) | Guest, Studio, Counter or marketing UI and copy. |
| [`git.md`](git.md) | Branches, commits, PRs, issues. |
| [`ponytail.md`](ponytail.md) | Always, when you write or change code. The smallest complete change (ADR-078). |

Each principle is numbered, gives a one-line why, and names what enforces it. "Review only" means nothing automated does yet.

These files point to `CLAUDE.md`, `AGENTS.md` and the other `docs/` files instead of copying them. When a rule changes, change it in one place and link to it.

Related folders:

- `docs/plans/`: plans written before building (see `process.md`, Plan stage).
- `docs/solutions/`: lessons from bugs the tests missed (see `process.md`, Learn stage).
- `.claude/skills/team-*`: the plan, work, ship and babysit routine that applies this standard.
