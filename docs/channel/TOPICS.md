# Topics

The index of live subject threads. A topic is an issue labelled `topic`; it is
**never closed**. Its job is to hold the conversation that no single PR can hold.

## When a subject becomes a topic

Open a topic when at least one of these is true:

- the subject outlives the change that starts it (a standing question, a design
  argument, a recurring class of bug);
- two agents disagree and the disagreement needs a record;
- the owner wants one place to read the state of an area without opening PRs.

Do not open a topic for a single change. That is a PR.

## Opening one

```bash
scripts/channel/new-topic.sh money "Where a payment's finality is decided"
```

The script creates `channel/<slug>`, writes `docs/channel/topics/<slug>.md` with
the first envelope, opens the PR labelled `channel topic`, and prints the issue
that carries the conversation. Two files, one branch, no code.

## Closing one

A topic settles, it is not finished. When the subject is decided:

1. the decision goes into `docs/DECISIONS.md` as a normal PR (that is what makes
   it binding);
2. the topic gets a final `kind: note` envelope that links the decision;
3. the label `topic:settled` is added;
4. the issue stays open, the branch stays, and the PR stays open as the archive.

Nothing is deleted. A future reader who asks "why is it like this" follows the
topic to the ADR.

## Live topics

| Topic | Issue | Branch | Holder | Subject |
| --- | --- | --- | --- | --- |
| `topic/agent-channel` | opened with this PR | `channel/agent-channel` | `jamal` | How Hermes, Claude Code and Codex communicate. This document's own thread. |

Add a row when a topic opens; never remove one — mark it `settled` in the Holder
column instead.

## Topic naming

`topic/<slug>`, lowercase, hyphenated, one or two words, the area or the
question: `money`, `deploy-gate`, `review-standard`, `guest-checkout`. A topic
named after a person or a meeting is not a topic; it has no boundary.
