# Weekly performance card: one clock per store, and an index (#140)

## Problem

Studio home's performance card took the 14-day window from the first listed store's timezone and cut-off, but summed every store's orders in it. Around midnight, when stores in different zones are on different business days, a store's latest day fell out of the week (or a still-running day fell in), and the card disagreed with that store's sales report. Every load also scanned the whole `orders` table, because no index leads with `merchant_id` or `business_date`.

## Research

- `src/server/reports/performance.ts` `homePerformance` called `weeklyPerformance(db, scope, stores, todayFor(stores, null, now))`; `todayFor` (`scope.ts:61`) falls back to `stores[0]`. Claim holds; reproduced with Canggu (Makassar, listed first) and Tebet (Jakarta) at 20:30 UTC: Tebet's still-running TODAY sale (Rp500.000) was counted.
- `todaySales` (same file) already reads each store on its own business date and reports the first store's date (review of #204): the precedent followed here.
- `ordersWhere` (`scope.ts:35`) filters `o.merchant_id = … AND o.business_date BETWEEN …`; the indexes on `orders` lead with `store_id`, `customer_id`, `shift_id` or `table_session_id` (`0001_initial_schema.sql:719-730`). Claim holds.
- Existing tests: `tests/report-performance.test.ts`.

## Principles that apply

`data-security.md` D1 (scope unchanged: every segment goes through `ordersWhere`), D2; `testing.md` T2.

## Units

1. **One window per business date.** With a moment, `weeklyPerformance` groups the viewer's stores by their own business date. Each group reads its own 14 days, its dates are moved onto the first store's calendar, and the top dish is summed across groups. The group of the first store keeps the whole scope (minus the other groups' stores), so orders of a store no longer listed still count as before. With a date (tests, callers that fix the day), nothing changes. Test: "reads each store's week on its own business date when the stores' days differ (#140)".
2. **Index (migration 0062).** `orders_merchant_business_date ON orders (merchant_id, business_date)`. Test: index definition and an `EXPLAIN` that uses it.

## Definition of Done

- [x] With stores on different business days, each store's week ends at its own yesterday; totals match each store's sales report.
- [x] The card's query can use an index on merchant and business date.
- [x] Tests fail on `main` and pass with the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/report-performance.test.ts`, then the full check.

## Rollout

Migration 0062 builds one index; plain `CREATE INDEX` blocks writes to `orders` while it builds (a moment at today's sizes). No env var. Roll back by reverting the PR but keeping `0062` (ADR-031).

## Plan review

- Coherence: both majors of the issue; the "not filed" notes stay out of scope.
- Feasibility: shifting dates keeps the card's one-calendar shape (daily sparkline); the first store's dates label it, as "Penjualan hari ini" does.
- Risk: data path (migration); report-only code.
