# Data, money and security

The product rules for payments, ordering and ESB are in `CLAUDE.md` ("Required implementation defaults" and "Ordering rules") and `AGENTS.md` ("Safe integration rules"). They are part of this standard; this file adds how changes to these areas are made.

**D1. Every merchant-owned query scopes by `merchant_id`**, and by `store_id` where relevant. A query that reads across merchants lives in `src/server/platform` and checks platform-admin access (ADR-033).
Enforced by: review; database tests with two merchants.

**D2. Migrations are forward-only.** Never edit an applied migration; add a new one in `db/migrations`, then run `npm run db:types`. The migration number comes from the coordinator (next free number in project memory). Production applies migrations on start (ADR-031), so a migration must be safe while the previous app version is still serving. An index on a large table (`orders`, `order_items`, `payments`) is built `CONCURRENTLY` from a file whose first line is `-- servana:no-transaction`, and every statement in such a file must be safe to run again (ADR-031 amendment, issue #304).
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

**D10. The server action body limit is app-wide; actions open without a Studio session refuse large forms themselves.** `serverActions.bodySizeLimit` in `next.config.ts` (32 MB, since #263) applies to every server action, the unauthenticated ones included: `login` and `signup` (`src/app/admin/actions.ts`), password reset, both invite acceptances and the summary consent link. It is sized for the largest upload, a dish photo straight from a phone camera of about 24 MB. That photo has to reach the action's own 10 MB check (`PHOTO_MAX_BYTES`), which answers with a sentence instead of the framework's 500. What this means for the open actions:
- **Only the 32 MB limit bounds what an open action's request costs.** Next.js reads up to 32 MB of the body before any action runs. The per-IP sign-in and sign-up limits run inside the action, after the body is read. Whether the proxy in front of production caps request bodies is an assumption to check (D7).
- **The 1 MB check stops accidental oversize forms, not a deliberate caller.** Every action outside `src/app/admin/(app)` first calls `smallFormTooLarge()` (`src/server/http/form-size.ts`). It refuses a declared `Content-Length` over 1 MB with an ordinary error, before `formData` is used or the database is queried. A request without `Content-Length` (sent chunked, or with the header left out) is not stopped by it. Such a request is limited only by the 32 MB, and the check does not reduce what the framework has already read.
- A new upload needs the limit only for itself. Raise it only when the largest upload grows, and keep the 1 MB check in every new action that is open without a session.
Enforced by: `tests/form-size.test.ts` (every export of those `"use server"` modules, in any shape, checks the size first or is allow-listed with a reason); review.
