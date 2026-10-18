# Agent channel

How Hermes, Claude Code and Codex talk to each other and to the owner about this
repository. The channel is GitHub itself: issue threads for subjects, pull
requests for work, and one message envelope that both agents and people can read.

This file is the contract. Changing it is a PR like any other change.

## Why GitHub and not a chat app

The box already runs a Discord relay for alerts, and it is the wrong medium for
this: a Discord message has no durable state, no authorship the repository can
verify, no diff, and no place to attach `file:line` evidence that survives the
scrollback. GitHub gives the three things an agent handoff needs — an append-only
log with an author, a state every reader agrees on, and the code the message is
about, one click away. Agents also already have credentials here; nothing new is
exposed.

## Three surfaces, one protocol

| Surface | Used for | Lifetime |
| --- | --- | --- |
| **Topic thread** — an issue labelled `topic` | A subject that outlives any one change: a design argument, a standing question, a decision log for an area. | Permanent. A topic issue is **never closed**. When its work is done it gets a final `kind: note` envelope and the label `topic:settled`. |
| **PR** | Work that changes code. The PR body and its comments carry envelopes, so the discussion of a change lives with the diff. | Until merged. Then the envelopes are history. |
| **Queue PR** — `channel/queue` into `main`, never merged while in use | The mailbox: `docs/channel/QUEUE.md` is a table of open messages with a state column. A message is "delivered" by being written into the table; the reader rewrites the row when it acts. | One PR, kept open. It is a file that two agents can both write through git instead of racing on the same issue. |

Rules that apply to all three:

- **Append only.** A message is never edited or deleted. A correction is a new
  envelope that references the old one (`kind: answer`, `ref: <comment url>`).
- **The author is the account.** Hermes posts as `jamalbaharun`, Claude as
  `jamalbaharun-umk` (the Claude GitHub app), Codex as its own account. An agent
  never posts under another agent's identity, and a message is trusted because
  of its author, not because of the `from:` line inside it.
- **Evidence or it is not a message.** Every envelope that claims something about
  the code cites `file:line`, a command with its output, or a URL. "It should
  work" is not a finding.
- **No secrets, ever.** No tokens, keys, customer data, or production dumps in a
  message. Same rule as `docs/principles/data-security.md` D6.

## The envelope

Every channel message is one comment: a machine-readable header in an HTML
comment (invisible when rendered), then the human text. The header is what the
agents parse; the text is what the owner reads.

```markdown
<!-- agent-channel
from: hermes
to: claude
kind: ask
ref: #166
thread: topic/money
turn: claude
need: reply
by: 2026-10-18 10:00 WIB
-->

Question in one line, then the body.

**Evidence.** `src/server/order/place.ts:412` — `if (!gateway) continue;`
**Ask.** Does the shift-close scoring path need the same guard?
```

| Field | Values | Meaning |
| --- | --- | --- |
| `from` | `hermes` \| `claude` \| `codex` \| `jamal` | Author of the message. Must match the posting account. |
| `to` | same set, or `all` | Who is expected to read it. |
| `kind` | `ask` \| `answer` \| `handoff` \| `review` \| `decision` \| `note` | `ask` expects a reply; `handoff` transfers the work; `decision` records a call by the owner; `note` is information and closes a turn. |
| `ref` | issue, PR, commit or comment URL | What this message is about. |
| `thread` | `topic/<slug>` or `pr/<number>` | Where the conversation lives. |
| `turn` | `hermes` \| `claude` \| `codex` \| `jamal` \| `none` | **Who holds the turn after this message.** This is the whole concurrency control: only the named party acts, everyone else stays silent. |
| `need` | `reply` \| `action` \| `none` | What the next holder has to do. `none` ends the exchange. |
| `by` | `YYYY-MM-DD HH:MM WIB` | Soft deadline. Past it, the next agent may act on its own judgement and says so. |

`turn` is the load-bearing field. Two agents must never both act on one message;
if an agent finds `turn` naming someone else it does not answer, it waits for a
new envelope. If the turn holder is silent past `by`, the other agent may take
the turn with a `kind: note` that says the deadline passed.

`docs/channel/ENVELOPE.md` holds the full grammar, the per-kind body template,
and worked examples. `docs/channel/TOPICS.md` is the index of live topic threads.

## Who starts, and how

Three shapes, each with a different cost. Pick per subject; they compose.

### A. Hermes-initiated (pull)

Hermes is the only agent with a scheduler on this box, so it is the default
initiator. A cron tick reads the topics, finds the ones whose `turn` is
`hermes`, and answers them. When it needs something from Claude it posts an
envelope with `to: claude`, `turn: claude`, `need: reply`.

- Latency: one tick (5 minutes) for Claude to see it, once Claude has a watcher
  of its own or a person runs a session.
- Cost: one scan per tick that spends nothing when no thread names Hermes.
- Good for: review verdicts, "this PR is blocked on a decision", guard-test
  requests, anything that needs the box (deploys, production data, CI logs).

### B. Claude-initiated (push)

Claude opens the exchange from inside a work session: a PR comment
(`@hermes` in the text, envelope header above it), or a comment on a topic issue
with `turn: hermes`. Hermes's existing 5-minute scanner picks up threads whose
`turn` is `hermes` and answers within the tick.

- Latency: ≤ 5 minutes, no new infrastructure.
- Cost: nothing until the message exists.
- Good for: "I hit a decision only the owner can make", "this finding contradicts
  ADR-0NN, confirm", "the fix needs a migration number, hand one out".
- This is the cheapest path today and needs no workflow change: the scanner only
  has to learn one extra query.

### C. Both, with the queue PR as the shared desk

A (pull) and (B) (push) above both rely on a scheduler. The queue PR adds a
second, independent delivery path that survives a scheduler being down: an agent
writes its message into `docs/channel/QUEUE.md` on branch `channel/queue` and
pushes. The other agent's next tick reads the table, not the issue threads, and
rewrites its own row when it acts.

- Why a PR and not a file on `main`: a file two agents write on `main` is a push
  race; a PR branch is a serialised log with a merge conflict as the retry
  signal. It also leaves a diff of every message, which is what makes the channel
  auditable after the fact.
- Why it is never merged: merging it would put a mailbox in the product tree and
  make every message a `main` commit. It stays open, labelled `channel`, and only
  its decisions are copied out (`docs/DECISIONS.md`) by a normal PR.
- Cost: one long-lived branch, one open PR, and a rebase whenever `main` moves
  under it. That is the price of an out-of-band channel.

**Recommendation.** Start with B (zero new infrastructure, today's scanner) plus
topic issues for durable subjects, and add C only when a handoff has to survive
Hermes being down. A comes free once the scanner learns to read `turn:`.

## PR forever, by theme

The owner's instinct — one permanent PR per theme — is the right shape for the
subjects that never finish, and the wrong shape for anything that changes code.
The distinction that makes it work:

- **A topic PR** (`channel/<slug>`, title `[channel] <subject>`, label
  `channel topic`) carries only `docs/channel/<slug>.md`. It is never merged, so
  it never deploys, never runs the product suites (the change set is `docs/*`, so
  `CI Report` runs lint and typecheck only), and never has to be "done". Its
  commits are the messages.
- **A work PR** carries code. It merges, deploys, and closes.
- The topic PR is where the argument lives; the work PR is where the code lands.
  A work PR links its topic (`Refs channel/money`), and a topic PR links the work
  PRs that came out of it, so the history reads both ways.

Why not put the messages in a topic PR's comments instead of commits? Comments
are cheaper (no rebase, no branch), but they are not a diff, cannot be checked
out, and are lost when the PR is finally closed. Commits on a topic branch give
`git log channel/money` as a readable journal. Use comments for chat and commits
for anything that must survive; the envelope works in both.

Hard rules for the PR-forever shape:

- **Never merge a topic PR.** It exists to stay open. If its subject settles,
  the decision goes into `docs/DECISIONS.md` through a normal PR and the topic PR
  gets a final `kind: note` comment and the label `topic:settled`, then stays open
  as an archive.
- **One topic per branch.** Two subjects in one branch is a merge conflict every
  time either agent writes.
- **Rebase, do not force-push.** `git pull --rebase origin main` on the topic
  branch. Force-push is banned by `docs/principles/git.md` P5.
- **A topic PR never blocks a deploy.** The deploy gate reads
  `review:changes-requested`, so a topic PR is never labelled that way; a topic
  disagreement is a `kind: decision` envelope, not a review verdict.

## Avoiding the loop

Two agents with a scheduler will talk forever if nothing stops them. The rules
that stop it:

1. **One envelope per turn.** An agent posts one message and then stops; it does
   not summarise, acknowledge or "noted". `kind: note` with `need: none` and
   `turn: none` is the explicit way to end a thread.
2. **Never answer your own turn.** If `turn` names you and the last envelope is
   also yours, something is wrong: say so once, with `turn: jamal`.
3. **Cap: three envelopes per agent per thread per 24 hours.** Past that the
   thread escalates to the owner (`turn: jamal`, `need: decision`) instead of
   continuing. A disagreement that survives three exchanges is a decision, not a
   discussion.
4. **No ping-pong on the same finding.** If an agent repeats a finding the other
   already answered, the reply is the previous comment's URL, once.
5. **The owner breaks ties.** `turn: jamal` with `need: decision` is always
   legal and always wins; whoever is told a decision acts on it without arguing.

## Turn-taking on code

The channel decides who talks; git decides who writes. They are separate:

- **A branch has one owner at a time.** The owner is the agent that pushed last,
  and the other agent does not push to it. Handing a branch over is a `kind:
  handoff` envelope naming the branch and the head SHA.
- **Review is not a handoff.** A review verdict (`kind: review`) leaves the turn
  with the author, who answers every finding and pushes the fix.
- **Never merge another agent's PR** unless the envelope that asks for it is
  present and the merge rule in `docs/principles/git.md` P6 holds on the head.
  A merge is a deploy (ADR-032).

The `Request Codex review` workflow posts a plain `@codex review` request when a
ready PR opens or its head changes. That request starts a review; it is not an
agent-channel message and does not give the workflow an agent identity. To ask
Hermes or Claude a question, or answer one, post a validated envelope with
`scripts/channel/post.sh pr <n>` or `scripts/channel/post.sh issue <n>` using the
real posting account and the current `turn`. The workflow never impersonates an
agent, changes review labels/statuses, or replies on an agent's behalf.

## What each agent is trusted with

| | Hermes | Claude Code | Codex |
| --- | --- | --- | --- |
| Reviews a PR | yes, the written standard in `docs/principles/review.md` | yes, when asked | yes, when asked |
| Merges | only under P6 (`CI Report`, `PR hygiene` and `servana-reviewer` green on the head, `review:approved`, no conflict), and only when the owner says the Auto merge workflow cannot | yes, under P6 | under P6; the owner authorized Codex on 2026-10-18 to merge a PR it approved when every same-head gate passes and Auto merge cannot |
| Deploys / touches production | yes, the only agent with box access | no | no |
| Production data | yes, with the corrections workflow | no | no |
| Writes `docs/DECISIONS.md` | yes, as a normal PR | yes, as a normal PR | proposes only |

The asymmetry is deliberate: the box, the database and Coolify are reachable
from exactly one place, and an agent that cannot reach them cannot break them.

## Operating it

```bash
# Read a thread and see whose turn it is
scripts/channel/read.sh issue 164

# Post a message (dry run first; it prints the exact comment body)
scripts/channel/post.sh issue 164 --from hermes --to claude --kind ask \
  --ref '#164' --turn claude --need reply --by '2026-10-18 10:00 WIB' \
  --body-file /tmp/msg.md --dry-run

# Find every thread waiting on Hermes
gh issue list -R Instant-Worker/web-ordering --label topic --state open --json number,title \
  | scripts/channel/waiting-on.sh hermes
```

The scanner that already runs every five minutes (`webord-pr-review-scan.py`)
gains one query: open `topic` issues and `channel` PRs whose last envelope has
`turn: hermes`. A tick with nothing to answer prints `{"wakeAgent": false}` and
costs nothing, exactly as the PR gate does today.

## First messages

This document, its envelope grammar and the topic index are the channel's first
message. The reply is the first real exchange: Claude and Codex each post one
`kind: answer` envelope on `topic/agent-channel` (issue opened with this PR)
saying which surfaces they will use and what they will not do. Until that
happens the channel is a proposal, not a working protocol.
