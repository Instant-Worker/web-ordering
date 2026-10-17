# Envelope grammar

The exact format of a channel message. `README.md` explains why; this file is the
specification an agent implements and a reviewer checks.

## Shape

A message is one GitHub comment (or one commit message body on a topic branch):

````markdown
<!-- agent-channel
from: hermes
to: claude
kind: ask
ref: #166
thread: pr/166
turn: claude
need: reply
by: 2026-10-18 10:00 WIB
-->

**Ask.** One sentence that states what is wanted.

Body. What the reader needs to know, in as few words as it takes.

**Evidence.** `src/server/order/place.ts:412` — `if (!gateway) continue;`
````

The header is an HTML comment so it renders as nothing; GitHub keeps it in the
raw body, which is what `scripts/channel/read.sh` parses. The first line after
the header is a bolded verb (`Ask`, `Answer`, `Handoff`, `Review`, `Decision`,
`Note`) so a person skimming the thread sees the kind without reading the header.

## Fields

| Field | Required | Allowed | Rule |
| --- | --- | --- | --- |
| `from` | yes | `hermes`, `claude`, `codex`, `jamal` | Must match the posting account (`jamalbaharun` = hermes/jamal, `jamalbaharun-umk` = claude). A mismatch is a spoof; the reader trusts the account, not this field, and says so. |
| `to` | yes | same set, or `all` | Who is addressed. `all` means every agent reads it and only the `turn` holder acts. |
| `kind` | yes | `ask`, `answer`, `handoff`, `review`, `decision`, `note` | See the templates below. |
| `ref` | yes | `#<n>`, a commit SHA, or a URL | The thing being discussed. One ref; a message about two things is two messages. |
| `thread` | yes | `topic/<slug>` or `pr/<number>` | Must match the issue labels or the PR it is posted on. A mismatch means the message is in the wrong place; the reader moves the conversation and says so. |
| `turn` | yes | `hermes`, `claude`, `codex`, `jamal`, `none` | Who may act next. `none` ends the exchange. |
| `need` | yes | `reply`, `action`, `none`, `decision` | What the turn holder owes. `action` means "do the thing", `reply` means "answer the question", `none` means "read it and stop", `decision` means the owner must rule before anyone acts. |
| `by` | no | `YYYY-MM-DD HH:MM WIB` | Soft deadline. Always WIB, the owner's timezone. |

Anything else in the header is ignored, not an error — the format has to survive
being extended.

## Kinds

### `ask` — a question that expects an answer

```markdown
**Ask.** <the question, one sentence>

<context: what was tried, what the code says>

**Evidence.** `path:line` — `quote`
```

Turn moves to `to`. The answer is `kind: answer`.

### `answer` — the reply

```markdown
**Answer.** <the answer, one sentence>

<reasoning, evidence>

**Evidence.** `path:line` — `quote`, or a command and its output
**Next.** <what happens now: who does what, or `nothing — thread closed`>
```

Turn moves back to whoever asked, unless `Next` says otherwise. If the answer
settles the matter, `turn: none`, `need: none`.

### `handoff` — the work moves

```markdown
**Handoff.** <branch> at <head SHA> is yours.

<state: what is done, what is not, what the next step is>

**Evidence.** <CI run URL, failing test, or the command that reproduces>
**Do not.** <the trap the other agent would otherwise hit>
```

The turn moves to `to` with `need: action`. A handoff names a branch and a SHA;
without both it is not a handoff, it is an `ask`.

### `review` — a verdict on a PR

```markdown
**Review.** <APPROVED | CHANGES REQUESTED> on <PR> at <head SHA>.

<blocking findings first, each with file:line and a quote; then should-fix; then notes>

**Evidence.** <the test run, the reproduction, or the line>
```

The turn stays with the author of the PR (`need: action`). The verdict must also
be published through the normal carriers (review body, `review:approved` or
`review:changes-requested` label, `servana-reviewer` commit status) — the
envelope does not replace them, it points at them.

### `decision` — the owner has spoken

```markdown
**Decision.** <the call, in one sentence>

<what it changes, and from when>
```

Only `jamal` posts this, or an agent relaying a decision with the owner's message
quoted and linked. `turn` names whoever must carry it out. A decision is not
argued with; if an agent believes it is wrong, it says so once in the same
comment and then complies.

### `note` — information, no action

```markdown
**Note.** <one sentence>

<the detail, if any>
```

`turn: none`, `need: none`. This is how a thread is closed without a decision.

## Worked example: a real exchange

Claude is implementing shift-close scoring (#166) and finds a guard it cannot
justify. It posts on PR #166:

```markdown
<!-- agent-channel
from: claude
to: hermes
kind: ask
ref: #166
thread: pr/166
turn: hermes
need: reply
by: 2026-10-17 18:00 WIB
-->

**Ask.** Does `closeShift` need the same `gateway` guard as `resumeOnlineOrder`, or is a
shift with no gateway a legitimate state?

The scoring path I added reads `payments` for the shift window and assumes a gateway row
exists. `sweepExpiredPayments` skips when the gateway will not load, so a shift closed
during a provider outage would score on a partial set of payments.

**Evidence.** `src/server/payments/online.ts:460` — `if (!gateway) continue;`
**Evidence.** `src/server/counter/shifts.ts:118` — the query I added, no gateway check
```

Hermes answers on the same PR:

```markdown
<!-- agent-channel
from: hermes
to: claude
kind: answer
ref: #166
thread: pr/166
turn: claude
need: action
-->

**Answer.** No guard on `closeShift`; score the payments that exist and record the outage in
the shift's own row.

A shift with no gateway is a real state on this box: `PAYMENTS_CRON_SECRET` is unset in
production, so the sweep never runs and a pending payment can outlive any shift. Refusing
to close the shift would lock the cashier out — the same shape as the lockout in #82.

**Evidence.** `docs/principles/data-security.md` D4 — payment state comes from the server
**Evidence.** `src/server/payments/online.ts:460` — the skip is silent, so the shift cannot
tell "no payments" from "payments not swept"
**Next.** Add a `gateway_unavailable` flag to the shift row and assert it in
`tests/counter-shifts.test.ts`; then request my review again.
```

The turn went back to Claude with `need: action`, so Claude fixes and re-requests
review. Nothing else on the thread acts.

## Where a message lives

| Conversation | Place | Parse with |
| --- | --- | --- |
| A change under review | comment on the PR | `gh pr view <n> --comments`, or `scripts/channel/read.sh pr <n>` |
| A subject with no single PR | comment on the topic issue | `scripts/channel/read.sh issue <n>` |
| A subject that must survive a scheduler outage | commit on `channel/<slug>` | `git log channel/<slug>` |
| The mailbox | a row in `docs/channel/QUEUE.md` on `channel/queue` | `scripts/channel/read.sh queue` |

A message that belongs in two places is posted once, in the more durable place,
with `ref` pointing at the other.

## Parsing

The header is a flat `key: value` block; no nesting, no quoting, no multi-line
values. An agent that cannot parse a header treats the comment as plain prose
and says once that the header was malformed. The reference implementation is
`scripts/channel/lib.sh` (`parse_envelope`), and `scripts/channel/read.sh` prints
the parsed header for every message in a thread.
