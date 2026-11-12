# Testing

Vitest runs `tests/**/*.test.ts`; database suites run against the disposable PostgreSQL in CI through `TEST_DATABASE_URL`. Playwright runs `e2e/`.

**T1. New logic ships with a test that fails if it breaks.** Not only a test that passes today.
Enforced by: review only.

**T2. A bug fix starts with a failing test.** Write the test that reproduces the bug, see it fail, then fix.
Enforced by: review only; the PR's Verification section names the test.

**T3. Risky paths need the failure paths tested.** Money, payments, auth, migrations and the ESB push need tests for rejection, retries, duplicates and bad input, not only the happy path. `CLAUDE.md` names the minimum: currency conversion, customization rules, idempotency, payment verification, ESB adapter mapping.
Enforced by: review (`review.md` escalation).

**T4. A guard test counts only once it has failed.** When a test guards a rule (an import boundary, a doc link, a schema constraint), break the rule on purpose once and see the test fail before relying on it. Say so in the PR.
Why: a guard that cannot fail protects nothing.
Enforced by: review only.

**T5. Test against realistic data.** Use the Nostro-shaped fixtures in `tests/fixtures` and the seeds in `db/seeds`, not one dish with one option.
Enforced by: review only.

**T6. Database suites run for real.** A suite that skips itself because no database is set is not a pass. CI fails when product code changed and a suite produced no result.
Enforced by: CI (`Verify suite coverage`).
