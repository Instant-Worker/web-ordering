# Solutions

Lessons from bugs the tests missed (G8 in `docs/principles/general.md`). Write one only when a guard test cannot hold the lesson and the reasoning is not already clear from the code, tests or docs.

Name: `<area>/<slug>.md`, where area is one of `payments`, `ordering`, `menu`, `studio`, `counter`, `crm`, `data`, `delivery`, `conventions`.

Each lesson has four short parts:

1. **What happened**: the symptom, and the PR or issue.
2. **Why the tests missed it.**
3. **The rule**: what to do next time, in one or two sentences.
4. **Where it is enforced now**: a test, a lint rule, a `CLAUDE.md` line, or "review only".

When a lesson turns into a general rule, move the rule to `docs/principles/` or `CLAUDE.md` and leave a link here.
