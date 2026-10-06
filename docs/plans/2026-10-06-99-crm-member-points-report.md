# CRM member and points reports with CSV export (#99)

## Problem

ESB gives Nostro two CRM reports, Member List and Points (balance and transactions), each with filters and an export. Servana CRM shows an overview and customer profiles but cannot answer "which Gold members have more than 500 points and have not come back since July" or hand the finance team a points ledger for the month. Owners and managers notice when the new "Laporan" tab in Studio CRM answers both and downloads the same rows as CSV.

## Research

- Tables come from `db/migrations/0020_crm.sql`: `crm_customers` holds `tier_id`, `points_balance`, `order_count`, `total_spent`, `last_order_at`, `created_at` (join date) and `status`; phones and emails are rows in `crm_identities`; `crm_point_transactions` is the ledger with `kind` in `earn, bonus, restore, redeem, expire, adjust, reverse` and `status` in `held, posted, released`.
- **Home store is not modelled.** `crm_customers` has no store column. A profile is created on the first identified order (`identifyCustomer`, `src/server/crm/customers.ts:29`), so the store of a member's first `crm_orders` row is the store they joined at. The report filters on that ("Toko pertama"), read through the `crm_orders_customer (customer_id, ordered_at DESC)` index. No migration.
- Store scope: `requireCrmAccess` (`crm/_lib/access.ts:16`) returns `storeScope`; `customerInScope` (`src/server/crm/scope.ts:28`) limits customers to those who ordered at the staff member's stores, and `crmOverview` (`src/server/crm/reports.ts:30`) limits point figures the same way. The reports reuse both.
- Overview point figures (`reports.ts:73-82`) count posted transactions by `created_at`: earned = earn + bonus, redeemed = redeem minus restore, expired = expire. The points report uses the same rules so the two pages agree.
- `listCustomers` (`customers.ts:250`) has the search (name, phone, email, digits without the leading 0) and reads the first phone and email with a correlated subquery in the same statement. The search predicate is moved into a shared helper so both lists find the same people.
- **Contact permission.** Permissions are `crm.read`, `crm.write`, `crm.campaign`, `crm.points_adjust` (`0020_crm.sql:575`). There is no permission for seeing contacts unmasked; the customer list shows full numbers to anyone with `crm.read`. `maskPhone` exists in `src/server/crm/contact.ts:26` but nothing masks email. Reports default to masked contact; the full number and email are shown or exported only when the staff member asks and holds `crm.write` (they can already edit profiles). A dedicated permission would need a migration and is left to the owner (see Rollout).
- No admin route handler or CSV export exists yet. `notFound()` and `redirect()` work in route handlers (`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/not-found.md`).
- Telemetry: `tests/telemetry.test.ts:111` requires every `CRM_ACTIONS` name to be a `run("…")` call in an `actions.ts`, so the export gets its own catalogue event `crm.report_exported` rather than a CRM action.
- Existing tests: `tests/crm-core.test.ts`, `tests/crm-review.test.ts` (store scope, two merchants), `tests/crm-fixtures.ts` (`seedMerchant`, `orderSnapshot`).

## Principles that apply

`data-security.md` D1 (every query by `merchant_id`, two-merchant tests), D3 (integer rupiah in CSV); `code.md` C1, C3, C4 (thin route handler, logic in `src/server/crm`), C5; `testing.md` T1, T3, T5, T6; `frontend.md` F3, F4, F5.

## Units

1. **Report queries** (`src/server/crm/member-report.ts`): filter parsing from URL parameters (tier, join dates, first store, points range, spend range, search, sort, page; period, kind and member for points), `memberReport`, `pointsSummary`, `pointLedger`, each scoped by merchant and store scope, one statement per page; `maskEmail` and a report contact formatter in `contact.ts`. Tests: `tests/crm-member-report.test.ts` with two merchants, every filter, scope, sort and paging.
2. **CSV** (`src/server/crm/csv.ts`): RFC 4180 quoting, CRLF, UTF-8 BOM, formula-injection guard; export builders that page through the same queries. Tests in the same file: escaping, BOM, masked vs full contact, filters honoured.
3. **Studio screens**: "Laporan" tab, `/crm/reports` (member) and `/crm/reports/points`, filter forms, sortable headers with `aria-sort`, pager, export link. Route handler `/crm/reports/export` checks `crm.read`, honours `contact=full` only with `crm.write`, streams the CSV and sends `crm.report_exported`.
4. **Manual test**: build, run on port 3113 against `servana_dev_p13` with `npm run crm:seed-demo`, screenshots at desktop and 390px, CSV opened and checked.

## Definition of Done

- [ ] Member report filters by tier, join date range, first store, points range, lifetime spend range and search; shows name, masked contact, tier, points, lifetime spend, visits, last visit; sorts by each column; pages.
- [ ] Points report shows outstanding, earned, redeemed, expired (and adjusted) for the period, and the ledger filtered by period, type and member.
- [ ] CSV export of both uses the same filters, escapes values, starts with a UTF-8 BOM.
- [ ] Contact is masked unless the staff member holds `crm.write` and asks for full contact; `crm.read` is required for page and export.
- [ ] Every query is scoped by `merchant_id` and the staff member's stores; a second merchant's data never appears.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`; `npx vitest run tests/crm-member-report.test.ts`; `npm run build`; Playwright screenshots at 1280px and 390px in `/mnt/project-files/servana-gap/laporan-member-poin/`.

## Rollout

No migration, env var or ADR. After merge nothing to do. Owner decision: whether unmasked contact in reports should get its own permission (for example `crm.contact_export`) instead of riding on `crm.write`; that needs a migration and a role update. Roll back by reverting the PR.

## Plan review

- Coherence: units 1-3 cover each acceptance item; unit 4 is the evidence.
- Feasibility: "home store" is not a column, so the first-order store stands in for it; checked that the profile is created on the first identified order, so the two match except after a profile merge (the older profile keeps its first order).
- Rules: no money path, no ordering or payment change; CSV writes rupiah as integers. The export is bulk personal data, so masking is the default and the export is recorded in telemetry without names or numbers.
- Risk: not a risky path (no payment, auth, migration or POS code). Failure paths tested: invalid filters dropped, out-of-scope member ids, other merchant's tier id, full-contact request without `crm.write`.

## Review changes (Hermes on PR #113)

- The points summary now counts exactly what the ledger lists: same period, members, member id and type. With a type chosen the cards show that type only, so "Diberikan" is `earn` alone under the `earn` filter. A test compares summary and ledger for every kind.
- The summary reads `crm_programs` without creating it; a merchant without a programme gets no rupiah value instead of a new row.
- "Hapus filter" returns to the masked default, and both reports share one export-cap check and one sentence about it.
