# Weekly performance on the Studio home page (#109)

## Problem

ESB's back office opens on "Check My Performance": how this week went against last week. Studio's merchant address (`/admin/m/<merchant>`) only redirects to Menu, so an owner or store manager has to open the sales report and pick two ranges to see whether sales went up. The home page gets a performance card for staff with `report.read`: the last 7 business days against the 7 before for net sales, order count and average order value, with the change in percent, a small daily sparkline, the top dish by quantity, the top channel, and a row per store the staff member can see. "Lihat laporan" opens the sales report with the same range. Stacked on #98 (PR #114), which adds the report module.

## Research

- Home page today: `src/app/admin/(app)/m/[merchant]/page.tsx:6` redirects to Menu, Toko or Mulai and renders nothing. The nav (`layout.tsx:20`) has no home entry; `StudioNav` already has a `home` icon (`src/components/admin/StudioNav.tsx:39`) that nothing uses.
- Report module (#98): `ordersWhere()` (`src/server/reports/scope.ts:34`) adds merchant, store-access, business-date and channel conditions; `salesReport()` (`src/server/reports/sales.ts:47`) counts orders whose status is not `pending_payment`, `expired` or `cancelled` (Counter's day close), net = `sum(grand_total)`, dish qty = non-voided top-level `order_items.qty`. `todayFor()` (`scope.ts:58`) gives the business date at the viewer's first store; `parseReportFilter` reads `from`, `to`, `store`, `channel`, so the sales report can be linked with a range.
- Access: `requireReportAccess()` (`_reports/access.ts:15`) checks `report.read` and builds the scope from `accessibleStoreIds()`. The layout (`layout.tsx:44`) also calls `accessibleStoreIds()`, so a report page reads the same rows twice per request.
- Calling `salesReport()` twice would run 14 queries (payments, hours, refunds) the card does not show. The card needs one grouped query (business date × store × channel over 14 days) and one dish query, both built from `ordersWhere` and the same status rule.
- Tests: `tests/studio-reports.test.ts` (two merchants, Jakarta and Bali stores, store-limited membership) is the pattern to follow.

## Decisions

- **Which days.** The current period is the 7 business days ending *yesterday* at the viewer's first store, the previous one the 7 before. Today is still running, so including it would show a drop every morning. The card names the range ("29 Sep - 5 Okt") and says today is not counted; "Lihat laporan" opens exactly that range.
- **Change.** Percent change rounded half away from zero to a whole number. Previous 0 and current above 0 is "baru", both 0 is "-", never infinity. Average order value change compares exact averages (net / orders), not rounded rupiah.
- **Who sees it.** Staff with `report.read` land on the home page (new nav entry "Ringkasan"; the breadcrumbs already use "Beranda" for /admin). Everyone else keeps today's redirect, before any report query runs.

## Principles that apply

`data-security.md` D1 (merchant and store scope, two-merchant test), D3 (integer rupiah); `code.md` C4 (logic in `src/server/reports/performance.ts`, page stays thin), C5 (reuse `ordersWhere`, the counted-status rule, `todayFor`, `filterQuery`, CRM card styles, labels); `testing.md` T1, T5, T6; `frontend.md` F3, F4, F5.

## Units

1. **Performance module** (`src/server/reports/performance.ts`): `performancePeriods(today)`, `percentChange(current, previous)`, `weeklyPerformance(db, scope, stores, today)`. Exports the counted-status condition from `sales.ts` instead of copying it. `reportScopeFor()` moves scope building out of `_reports/access.ts` so the home page and the report pages share it, and a request-cached store reach removes the layout's duplicate query. Tests: `tests/report-performance.test.ts` (pure math: zero previous, both zero, negative change, half rounding, periods) and a database suite (two merchants, store-limited staff, excluded statuses, top dish by qty with a voided line, empty state, equality with `salesReport` for the same range).
2. **Home page and card**: `page.tsx` renders the card for `report.read`, redirects otherwise; `_home/PerformanceCard.tsx` (KPIs with change chips, sparkline, top dish and channel, per-store rows each linking to the report for that store, empty state); nav entry "Ringkasan"; styles in `_home/home.css` with motion tokens only.
3. **Manual test**: realistic orders over 14 days in the dev database, screenshots at desktop and 390px, staff without `report.read` checked.

## Definition of Done

- [ ] Staff with `report.read` see the card on `/admin/m/<merchant>`; staff without it are redirected as before and no report query runs.
- [ ] Net sales, orders and average order value for the last 7 business days vs the 7 before, with change %, "baru" for a zero previous period.
- [ ] Sparkline of daily net sales, top dish by qty, top channel, one row per accessible store.
- [ ] "Lihat laporan" opens the sales report with the same `from`/`to` (and `store` on a store row).
- [ ] Empty state when no counted order exists in the 14 days.
- [ ] Merchant and store scoping proven with two merchants and a store-limited member.

## Verification

`npx vitest run tests/report-performance.test.ts tests/studio-reports.test.ts`; `npm run lint && npm run typecheck && npm test && npm run build`; screenshots in `/mnt/project-files/servana-gap/performa-mingguan/`.

## Rollout

No migration, env var or ADR. Merges after PR #114. Roll back by reverting the PR.

## Plan review

- Coherence: unit 1 gives every number the card shows, unit 2 shows each of them, unit 3 is the evidence.
- Feasibility: the store list (`listReportStores`) already holds names, so per-store rows include stores with no sales as zero.
- Rules: read-only; no payment or ESB state. Same counted statuses as the sales report, imported, not copied.
- Risk: no risky path. Merchants with stores in different timezones use the first store's business date, as the sales report's default range does; noted as an assumption.
