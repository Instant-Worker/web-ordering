# Data, money and security

The product rules for payments, ordering and ESB are in `CLAUDE.md` ("Required implementation defaults" and "Ordering rules") and `AGENTS.md` ("Safe integration rules"). They are part of this standard; this file adds how changes to these areas are made.

**D1. Every merchant-owned query scopes by `merchant_id`**, and by `store_id` where relevant. A query that reads across merchants lives in `src/server/platform` and checks platform-admin access (ADR-033).
Enforced by: review; database tests with two merchants.

**D2. Migrations are forward-only.** Never edit an applied migration; add a new one in `db/migrations`, then run `npm run db:types`. The migration number comes from the coordinator (next free number in project memory). Production applies migrations on start (ADR-031), so a migration must be safe while the previous app version is still serving.
Enforced by: `tests/db-migrations.test.ts` (checksums); `CODEOWNERS`.

**D3. Money is integer rupiah.** Convert to a provider's format only at the integration boundary.
Enforced by: tests for each conversion; review.

**D4. Payment state comes only from the server.** An authenticated Midtrans notification or a server-to-server status check, verified for order ID, gross amount, transaction status and fraud status. Never from a browser callback.
Enforced by: payment verification tests; `CODEOWNERS`.

**D5. Idempotency keys on every retryable external call.** Payment creation, payment webhooks, pushing orders and menus to ESB.
Enforced by: idempotency tests; review.

**D6. Secrets never reach git, the browser, logs or project memory.** Server keys, API tokens, customer payment details, raw authorization headers. New env vars go in `.env.example` with a placeholder and in the PR's manual steps.
Enforced by: review; the Hermes reviewer.

**D7. Unknown third-party details stay marked as assumptions.** Do not invent ESB endpoints, webhook formats or credentials.
Enforced by: review only.

**D8. Raw external events are kept for audit, secrets redacted.**
Enforced by: review only.

**D9. A migration changes defaults, not what an existing merchant's guests already see.** Changing a settings default sets the column default for new merchants only; it never rewrites an existing merchant's settings. If a setting must change for existing merchants, the merchant decides, in Studio or by an explicit owner decision named in the migration.
Enforced by: review; migration tests. (Lesson from 0053, restored by 0054.)
