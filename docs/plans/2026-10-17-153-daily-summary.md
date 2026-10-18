# Daily summary to the owner's WhatsApp (#153)

## Problem

Owners want one WhatsApp message each night with the numbers that matter and the one thing to act on, without opening Studio (PRD A13, epic #149). The issue asks for a Studio setting (recipients with consent, send time, on/off), a scheduled job on the existing tick that builds at most 6 lines (sales against the same weekday last week, stores off by more than a threshold, flagged cashier shifts, sold-out dishes, one suggested action, each figure linked to its Studio page), sending through the existing Qontak adapter with the fake/outbox path working end to end until credentials arrive, a Studio preview of the exact message, idempotency per day, and tests. The approved design (`servana-design` f1-ringkasan-wa) adds: the preview is exactly what is sent, links open Studio and still require login, no cashier name in WhatsApp, a "WhatsApp belum tersambung" state where the summary is still built and readable in Studio and "Kirim contoh" is disabled with the reason, and recipients consent through a first confirmation message.

## Research

- **Tick.** `src/app/api/internal/crm/tick/route.ts:16` runs `runCrmTick` (`src/server/crm-bridge/index.ts:244`) every minute: the order relay, then `runCrmMaintenance` (`src/server/crm/maintenance.ts:38`) with `configuredSender()`. Each maintenance step is wrapped so one failure does not stop the others and is named in `errors` (the route answers 500 then). The crm-bridge is the only place that reads ordering tables for CRM (ADR-018), so the summary step goes next to the relay in `runCrmTick`, not inside CRM.
- **Messaging.** `MessageSender` (`src/server/crm/sender.ts:76`) is the only door to providers; `configuredSender()` (`src/server/crm/providers/index.ts:44`) picks Qontak, Meta or the fake per `senderModes()` (`live` / `fake` outside production without credentials / `off`). `QontakWhatsAppSender` (`src/server/crm/providers/qontak.ts:121`) sends only approved templates: `providerTemplateName` is the Qontak template id (UUID), body parameters come from `variables` in `providerVariables` order, an empty parameter is refused, a missing template id is `ProviderNotConfigured` (wait, no attempt used). `crm_messages` belongs to a CRM customer (`enqueueMessage`, `src/server/crm/messaging.ts:216`), so owner recipients (staff numbers, not customers) need their own outbox; dispatch copies the lease pattern of `dispatchDueMessages` (`messaging.ts:1023`).
- **Sales.** `salesReport` (`src/server/reports/sales.ts:46`) is the Laporan page's numbers over `ordersWhere` + `COUNTED`; net, orders, cancelled orders, refunds and per-store rows are all there. Test orders: PR for ADR-058 adds `realOrder("o")` inside `ordersWhere` (`wo-testorders`), so every query here goes through `ordersWhere` and inherits the exclusion when it lands.
- **Voids.** Not in `salesReport`; voided top-level items are `order_items.voided_at` on counted orders (same tree as `sales.ts:110`).
- **Shifts.** `listFlaggedShifts` (`src/server/anomaly/shifts.ts:425`) without `withCashierName` returns `cashierName: null`; the summary uses only store name, date and opening time (`opened_local` is in `summary`). ADR-053 already names the daily summary as a caller.
- **Food cost.** `foodCostSummary` (`src/server/costing/report.ts:136`) gives food cost and costed/uncosted item counts, but not the costed sales a % needs. #151 (in `wo-labarugi`) adds `amount` and `costedAmount` per store; this branch applies the identical hunk so the two merge without conflict.
- **Stock.** A dish is sold out at a store when `track_stock` and stock ≤ 0 with `auto_sold_out` (`src/server/order/menu.ts:541`), or Counter marked it unavailable on every channel (`store_dish_prices.is_available`, `src/server/counter/store-config.ts:173`). Low ingredients: `ingredient_stock` ≤ `ingredients.low_stock_milli` (`ingredientState`, `src/server/costing/ingredients.ts:91`).
- **Closing and hours.** `store_hours` (day 1 = Monday, close may be past midnight) and `store_closures` (`db/migrations/0001_initial_schema.sql:186`).
- **Phones.** `normalizePhone` (`src/lib/contact.ts:6`) gives E.164 with the Indonesian rules; `formatPhone`/`maskPhone` in `src/server/crm/contact.ts`.
- **Access.** `report.read` (Laporan, Shift kasir), `storeReach` null = every store (`_reports/access.ts`).
- **AI.** `src/server/ai` has Anthropic helpers for the menu and CRM assistants. Not used here: the preview must equal the sent message byte for byte (QA-153-02) and no number may be invented; the highlight line is rules over the same figures (see ADR-054).
- **Tests to extend.** `tests/crm-cron.test.ts` (tick route), `tests/crm-providers.test.ts` (Qontak payload), DB suites via `freshDatabase()` (`tests/crm-fixtures.ts`).

Claims that did not hold as written: "send time per store" — the approved design sends one message per merchant covering all stores ("Cabang: Semua (3)"), and the lead set the schedule per merchant; the default ("after closing") is computed from the stores' hours, so it is still after every store has closed. "Idempotent per store per day" becomes per merchant, business date and recipient.

## Principles that apply

`data-security.md` D1 (every query scoped by merchant), D2 (forward migration 0044), D5 (idempotency keys for the send), D6 (no token in logs; provider logs redacted by `providerLog`), D7 (Qontak template ids are assumptions), D8 (redacted provider log kept). `code.md` C1, C3, C4 (thin actions), C6. `testing.md` T1, T3 (duplicates, retries, refused provider), T4 (break the no-name rule once), T5 (Nostro-shaped data), T6. `frontend.md` F3, F5. `general.md` G4 (stacked PRs).

## Units

1. **Migration 0044 + ADR-054.** `owner_summary_settings` (per merchant: on/off, send time or auto), `owner_summary_recipients` (name, E.164 phone, consent state and hashed token), `owner_summaries` (one built message per merchant and business date), `owner_summary_messages` (outbox: unique `(merchant_id, idempotency_key)`, status, attempts, lease, redacted provider log, sent mode). Test: migration applies; unique keys hold.
2. **Content builder** (`src/lib/owner-summary/content.ts`, pure): facts in, header + exactly 6 lines out, ≤ 1,024 characters, links to Studio pages. Test: Nostro-shaped facts (3 stores, one down 22%, one closed, one flagged shift, sold-out croissant, partial recipes), single store, empty day, never a cashier name, length cap.
3. **Facts loader + schedule** (`src/server/owner-summary/facts.ts`, `schedule.ts`): figures for one business date and the same weekday a week before via `salesReport`, `listFlaggedShifts`, `foodCostSummary`, stock queries; send instant from the setting or from store hours. Test (DB): numbers equal `salesReport`; other merchant never shows; schedule cases (manual evening, after midnight, auto from hours, catch-up window).
4. **Job and outbox** (`src/server/owner-summary/job.ts`, hooked into `runCrmTick`): due merchants build the summary once (`ON CONFLICT DO NOTHING`), queue one message per consented recipient with key `summary:<date>:<recipient>`, dispatch with lease; consent and sample messages through the same outbox. Test (DB): three ticks in the same minute → one message per recipient; provider failure retries without a second row; off → no rows; not configured → waiting.
5. **Recipients and consent**: add/remove with E.164 check, a confirmation message with a one-time link `/ringkasan-harian/setuju/<token>` (page shows only the merchant's name; accept or decline); only `active` recipients get summaries. Test (DB): invalid number refused, duplicate refused, token single use and expiring.
6. **Studio page** `/admin/m/<slug>/ringkasan-harian` + nav item + consent page: connection banner, preview (exact text of today's/yesterday's summary), setting form, recipients, "Kirim contoh" (disabled with the reason when WhatsApp is not live), recent outbox with "mode uji" note. Access: `report.read` across all stores. Screenshots 390 px and desktop.

Stacked PRs (each about 1,000 lines): part 1 = units 1-3 and ADR-054 ("Refs #153"); part 2 = units 4-5 ("Refs #153"); part 3 = unit 6 ("Closes #153").

## Definition of Done

- [ ] Setting: on/off, send time (auto = 30 minutes after the last store closes), recipients with consent recorded; invalid numbers refused (QA-153-01).
- [ ] Preview equals the outbox body byte for byte, at most 6 lines, no cashier name (QA-153-02).
- [ ] Lines: sales vs same weekday last week (same number as Laporan), stores off by more than 20%, closed today, open without sales, voids and cancellations, flagged shifts, food cost with recipe coverage (uncosted never 0), sold out and low stock, one suggestion; each with a Studio link that requires login (QA-153-03, -06).
- [ ] Sent after the stores close (QA-153-04); three ticks in one minute send one message per recipient per day (QA-153-05); off → nothing in the outbox (QA-153-07); no credentials → fake/outbox end to end and Studio says it was not really sent (QA-153-08).
- [ ] "WhatsApp belum tersambung" banner, "Kirim contoh" disabled with the reason (QA-F1D-03).
- [ ] Only `report.read` holders across all stores can open or change it.
- [ ] Net profit hook marked for #151.

## Verification

`npm run check` (lint, typecheck, unit + DB suites with `TEST_DATABASE_URL`, build); the new suites `tests/owner-summary-content.test.ts`, `tests/owner-summary.test.ts`; a local tick (`POST /api/internal/crm/tick` three times) against `ordering_ringkasan`; screenshots at 390 px and desktop.

## Rollout

Migration 0044 adds tables only (safe while the previous version serves). New optional env: `OWNER_SUMMARY_WHATSAPP_TEMPLATE` and `OWNER_SUMMARY_CONSENT_WHATSAPP_TEMPLATE` (Qontak template ids or Meta template names, once approved), `STUDIO_BASE_URL` (falls back to `SITE_URL`, then `ORDER_BASE_URL`). Without them messages wait in the outbox. Off by default for every merchant. Roll back by reverting the PRs; the tables stay (forward-only).

## Plan review

- Coherence: units 2-5 give every acceptance line; unit 6 is the only UI.
- Feasibility: the Qontak adapter takes templates only, so the message is a template with 7 parameters (header + 6 lines). WhatsApp refuses a line break inside a parameter (ASSUMPTION from Meta's template rules), so each line is its own parameter and the builder always fills all 6 slots ("Tidak ada …" when nothing happened), which also avoids Qontak's empty-parameter refusal.
- Rules: no payment or ESB path. Idempotency key per message; provider log redacted; money integers.
- Risk: touches `db/migrations` (CODEOWNERS); failure-path tests in unit 4. Changed from the first draft: consent link is a public page with a hashed single-use token (the confirmation reply cannot be read: Qontak inbound is not built), and it shows no figures.
