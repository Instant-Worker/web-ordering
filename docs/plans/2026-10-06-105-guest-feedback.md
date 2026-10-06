# Guest feedback after an order (#105)

## Problem

ESB has Guest Comment: after an order the guest rates it and leaves a comment, and a good or bad answer leads somewhere different. Servana has nothing after the order. Done means: once an order is completed, the guest's status page asks for a 1–5 rating and an optional comment, once per order. A high rating offers the merchant's public review link (when set); a low rating asks what went wrong and, optionally, how to reach the guest. Merchant staff see the feedback in Studio (summary, filterable list, CSV) and set the review link and an on/off switch. Sending review requests by WhatsApp or email is not part of this.

## Research

- Guest status page: `src/app/order/[tenantSlug]/status/[orderId]/page.tsx:3` renders `OrderStatusExperience` (`src/components/ordering/OrderStatusExperience.tsx:26`), which ends in `PlacedOrderStatus` (`src/components/ordering/OrderSuccessExperience.tsx:19`). That component polls `fetchOrder` every 10 s until the status is final (`completed`, `cancelled`, `refunded`, line 13).
- Guest authorization: the order id (a random UUID) in the status link is the guest's key. `src/app/order/[tenantSlug]/orders/[orderId]/route.ts:16-27` checks the UUID, an active, non-deleted merchant by slug, then `getGuestOrder` (`src/server/order/place.ts:367`) scopes by `merchant_id` and `source in ('web','qr_table')`. No cookie is needed (the link may be shared). The feedback routes reuse exactly this check.
- Order states: `orders.status` includes `completed` and `orders.completed_at` exists (`db/migrations/0001_initial_schema.sql:706-715`). Only `completed` opens the form.
- Rate limits: `consumeRate` / `rateRule` in `src/server/limits.ts`, kinds listed in `RateKind`; the payment check route uses `consumeRate(db, "payment_check_ip", clientIp(...))` (`src/app/order/[tenantSlug]/orders/[orderId]/payment/route.ts:20`). A new kind `guest_feedback_ip` follows that.
- Contact values: `normalizePhone` (`src/lib/contact.ts:7`) and `normalizeEmail` (`src/server/crm/contact.ts:10`).
- Guest copy: `src/lib/ordering/copy.ts` holds `id` and `en` objects of the same shape (`OrderingCopy`).
- Studio: customer-facing data lives under CRM ("Pelanggan", `crm.read`), with tabs in `src/app/admin/(app)/m/[merchant]/crm/layout.tsx:9-17`. `requireCrmAccess` (`crm/_lib/access.ts:16`) returns the staff member's store scope (ADR-019); merchant-wide settings need `crm.write` and `requireAllStores` (`src/server/crm/scope.ts:20`). Feedback fits as a CRM tab. CRM server code may only touch `crm_*` tables (ADR-019), so feedback gets its own module `src/server/feedback/`, which the CRM pages call like they call `crm-bridge`.
- Studio has no order detail page (no `orders` route under `src/app/admin`). The only page that shows one order is the guest status page, so the order number links there (new tab).
- No CSV helper exists in `src/` (grep for `text/csv`, `uFEFF`). A small one goes in `src/lib/csv.ts`.
- Telemetry: `src/lib/telemetry/events.ts` (`CRM_ACTIONS`, server events) and `docs/TELEMETRY.md` must list every event (`tests/telemetry.test.ts:123`).
- No feedback table exists in any migration. ADR-041 and the migration number were assigned by the coordinator (0031; 0025 is reserved for the guest CRM PR #84, and the runner applies any unapplied file in name order, so gaps between merged numbers are fine).
- Existing tests to follow: `tests/guest-orders.test.ts` (database suite on the Nostro seed), `tests/rate-limits.test.ts`.

## Principles that apply

- `data-security.md` D1 (scope every query by `merchant_id`, `store_id` for limited staff; two-merchant test), D2 (forward-only, additive migration 0031), D6 (no contact details in logs or events).
- `code.md` C1 (validate the request body as `unknown`), C3, C4 (thin route handlers and actions; rules in `src/server/feedback`), C5 (reuse limits, contact helpers, CRM access).
- `testing.md` T1, T3 (wrong token, wrong state, duplicates, bounds), T5, T6.
- `frontend.md` F2 (brand vars), F3 (radio group for stars, labels, focus), F4 (motion tokens, reduced motion), F5 (screenshots), F6.
- `CLAUDE.md`: validate external data at every boundary; scope by merchant; Indonesian Studio copy; ID/EN guest copy.

## Units

1. **Schema and rules** (`db/migrations/0031_guest_feedback.sql`, `src/server/feedback/*`, `src/server/limits.ts`, `src/lib/csv.ts`): tables `order_feedback` (one row per order, unique `order_id`, rating 1–5, comment ≤ 500, optional contact only with rating ≤ 3) and `merchant_feedback_settings` (on/off, https review URL). Functions: parse guest input, parse review URL, guest feedback state, submit (once per order, completed only, enabled only), list and summarize with filters and store scope, CSV rows. Tests: `tests/guest-feedback.test.ts` (database: once per order, unknown order and other merchant's order rejected, not completed rejected, disabled rejected, rating bounds, comment length, contact only when given, two-merchant scoping of list and summary, store scope) and `tests/csv.test.ts` (BOM, quoting, formula guard).
2. **Guest API and status page** (`src/app/order/[tenantSlug]/orders/[orderId]/feedback/route.ts`, `src/lib/ordering/guest-order.ts`, `src/components/ordering/OrderFeedback.tsx`, `OrderSuccessExperience.tsx`, `copy.ts`, CSS): GET returns `{ enabled, submitted, rating, reviewUrl }`; POST validates, rate limits per IP, and stores. The form appears on a completed order; after sending, a rating ≥ 4 shows "Tulis ulasan publik" when a link is set, a rating ≤ 3 thanks the guest for the details.
3. **Studio Feedback tab** (`src/app/admin/(app)/m/[merchant]/crm/feedback/{page.tsx,actions.ts,export/route.ts}`, CRM layout tab, CSS, telemetry): summary (average, count, bars per star), filters (store, rating, from–to dates), list with order number linking to the order, CSV export of the same filter, settings form (on/off, review URL) for `crm.write` staff over all stores.
4. **Docs**: ADR-041 in `docs/DECISIONS.md`, events in `docs/TELEMETRY.md`, glossary term.

## Definition of Done

- [ ] A completed order's status page offers a 1–5 rating and optional comment; after one submission it shows the thank-you state, never the form again.
- [ ] POST with an unknown or other merchant's order id → 404; order not `completed` → refused; second submission → refused; rating outside 1–5 or non-integer → refused; comment > 500 characters → refused; over the IP limit → 429.
- [ ] Rating ≥ 4 with a review URL shows "Tulis ulasan publik"; rating ≤ 3 asks for details and an optional contact (WhatsApp number or email), stored only when given and valid.
- [ ] Review URL accepts only `https://` URLs; feedback can be switched off, which hides the form and refuses submissions.
- [ ] Studio "Feedback" tab under Pelanggan: average, count, distribution per star; filters by store, rating and date range; order number links to the order; CSV export with UTF-8 BOM and formula guard; limited staff see only their stores and cannot change the settings.
- [ ] Database tests with two merchants pass; tests named above fail without the change.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`. Manual run on port 3122 against `servana_dev_p22`: guest status page at 390 px before and after submitting a high and a low rating; Studio list at desktop and 390 px; CSV opened. Screenshots in `/mnt/project-files/servana-gap/feedback-tamu/`.

## Rollout

Migration 0031 is additive (two new tables), safe while the previous version serves. No env vars. Feedback is on by default for every merchant with no review link; a merchant adds the link in Studio. Roll back by reverting the PR; the tables stay and are unused.

## Plan review

- Coherence: units 1–3 cover every acceptance line; unit 4 records the decision.
- Feasibility: the status page already knows when an order is completed, so the form needs no new polling; the CRM tab reuses access, scope and styles.
- Rules: no money or payment state is touched; the order id check mirrors the existing status route, so the form is no more open than the order itself. Contact details are never sent to telemetry.
- Risk: touches `db/migrations` (risky path): the migration is additive and the database suite runs it. Finding applied: contact columns are allowed only for ratings ≤ 3 by a check constraint, so the rule holds even if a later caller skips the parser.
