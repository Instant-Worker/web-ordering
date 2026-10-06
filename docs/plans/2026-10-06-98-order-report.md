# Order list and sales report in Studio, with CSV export (#98)

## Problem

Orders are only visible in Servana Counter, one store and one business day at a time. An owner or store manager cannot look up an order from last week, see sales across stores, or hand a spreadsheet to their accountant. ESB's back office solves this with report pages: a filter form, "Show Report", and Export. Studio gets two pages: **Order** (filterable list and order detail) and **Laporan penjualan** (summary and breakdowns), both exportable as CSV with the active filters.

## Research

- Permission: `report.read` exists ("Lihat laporan penjualan dan tutup hari", `db/migrations/0004_counter_offline_kitchen_daily_close.sql:341`), granted to the starter role "Manajer toko" (`src/server/staff/roles.ts:27`) and used by Counter's day report (`src/server/counter/day-close.ts:50`). Both pages use it; no other permission reads orders (the `order.*` codes are Counter actions).
- Store access: `accessibleStoreIds()` (`src/server/stores/access.ts:13`) returns null (every store) or the membership's stores; CRM pages pass the same list to every query (`crm/_lib/access.ts`).
- Which orders count: `close_business_day()` (`0004:232`, replaced unchanged in `0021_crm_review_fixes.sql:53`) counts orders of the store's `business_date` with `status NOT IN ('pending_payment','expired','cancelled')`; gross = `sum(subtotal)`, discounts = `sum(discount_total)`, charges = `sum(charge_total)`, rounding = `sum(rounding_amount)`, net = `sum(grand_total)`. Payments are `status = 'paid'` on those orders, plus table-session payments attributed to the session's first business date. Dish sales are non-voided top-level items with their customization lines. Refunds (`status = 'succeeded'`) are reported next to sales, not subtracted. The report reuses exactly this, so one store and day in Studio equals Counter's day close.
- Dates: `orders.business_date` is the store-local business date (timezone plus cutoff, `src/server/counter/time.ts:5`), set at creation by Counter (`counter/orders.ts:388`) and Order (`order/place.ts:762`). Filtering by it matches Counter. Hour of day uses `placed_at AT TIME ZONE stores.timezone`.
- Order detail: `getOrder(db, storeId, orderId)` (`src/server/counter/orders.ts:777`) already builds the item tree, charges, discounts and payments; Studio reuses it after checking the order is in the merchant and the staff member's stores. Status history is `order_status_history`.
- Charts and styles: `crm/_ui/Charts.tsx` (`Meters`, `DailyChart`), `CountUp`, `crm.css` (cards, KPIs, tables, toolbar, pager, timeline, chips); labels for order and payment status in `src/components/counter/format.ts:21`, channels in `stores/labels.ts`.
- Indexes: `UNIQUE (store_id, business_date, order_no)` (`0001:719`) serves the store + date range filter; `payments_order` and `order_items_order` serve the joins. No new index needed for launch volumes; noted below as a follow-up if merchant-wide ranges get slow.
- No admin route handler exists yet; the session cookie path is `/admin`, so export routes live under `/admin/m/<merchant>/…`.
- Tests: `tests/counter-operations.test.ts` and `tests/crm-fixtures.ts` show the database suite pattern (fresh schema, `migrate`).

## Principles that apply

`data-security.md` D1 (merchant and store scope, two-merchant test), D3 (integer rupiah, also in CSV); `code.md` C1, C4 (thin route handlers and pages, logic in `src/server/reports`), C5 (reuse `getOrder`, Charts, labels); `testing.md` T1, T5, T6; `frontend.md` F3, F4, F5.

## Units

1. **Report server module** (`src/server/reports/`): `filters.ts` parses and validates query parameters (dates, enums, store id, order number search, range capped at 366 days); `scope.ts` narrows to the merchant and accessible stores; `orders.ts` lists orders with pagination, loads one order's detail with status history, and yields export rows in batches; `sales.ts` builds the summary and breakdowns with the day-close definition; `csv.ts` escapes fields (quotes, newlines, formula prefixes) and streams with a UTF-8 BOM. Tests: `tests/studio-reports.test.ts` (database: two merchants, two stores, store-limited member, status inclusion, equality with `close_business_day`, hour buckets across timezones) and `tests/report-csv.test.ts` (escaping, filters).
2. **Order pages**: nav entry "Order", `orders/page.tsx` (filter form, table, pager), `orders/[orderId]/page.tsx` (items with customizations, charges and discounts, payments, status history), `orders/export/route.ts`.
3. **Sales report page**: nav entry "Laporan", `sales/page.tsx` (filters, KPIs, per day, per hour, per store, per channel, per payment method, per dish), `sales/export/route.ts`. A generic `BarChart` joins `Charts.tsx`.
4. **Manual test**: seeded orders in the dev database, screenshots at desktop and 390px.

## Definition of Done

- [ ] Staff with `report.read` see "Order" and "Laporan" in Studio; others get a 404 on the pages and the export routes.
- [ ] Order list filters by store, business date range, channel, order status, payment status, payment method and order number; paginates; opens a detail with items, customizations, charges, discounts, payments and status history.
- [ ] Sales report shows order count, gross, discounts, charges, net per period, and breakdowns per store, channel, payment method, dish (qty and revenue) and hour; it counts the same orders as Counter's day close.
- [ ] CSV exports honour the active filters, escape fields, start with a BOM and carry integer rupiah.
- [ ] Every query filters by `merchant_id` and the member's stores; a database test proves both.

## Verification

`npm run check` with `TEST_DATABASE_URL`; `npx vitest run tests/studio-reports.test.ts tests/report-csv.test.ts`; screenshots in `/mnt/project-files/servana-gap/laporan-penjualan/`.

## Rollout

No migration, env var or ADR. Roll back by reverting the PR. Follow-up if merchant-wide reports over long ranges get slow: an index on `orders (merchant_id, business_date)`.

## Plan review

- Coherence: units 1-3 cover each acceptance item; unit 4 is the evidence.
- Feasibility: `getOrder` filters by store only, so the detail first looks the order up by merchant and accessible stores, then calls it with that store.
- Rules: no payment or ESB state changes; read-only. Customer phone and email stay out of the list and the CSV; the name is shown as Counter shows it.
- Risk: no risky path is changed (`src/server/reports` is new and read-only). Store-access tests cover the auth-adjacent part.
- Assumption: the CSV uses commas. Excel set to Indonesian may expect semicolons; the BOM keeps characters right, and the separator can change later if merchants ask.
