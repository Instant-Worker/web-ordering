# Cashier shift anomalies (#152)

## Problem

PRD A7: the owner wants to see, per closed cashier shift, whether voids, manual discounts or the cash count look different from that cashier's and that store's normal, with the transactions behind it, in neutral wording. The owner marks a flagged shift "wajar" or "perlu dicek"; the mark changes how that store is judged later. Nothing happens to staff automatically. The daily WhatsApp summary (#153, built in parallel) needs a function that returns the flagged shifts as one-line reasons. The owner and store managers notice it in Studio (a new page under Laporan).

## Research

What Counter records today (G2):

- **Shifts.** `cashier_shifts` (`db/migrations/0001_initial_schema.sql:268`): `opened_by` (the cashier), `closed_by`, `opened_at`, `closed_at`, `business_date`, `expected_cash`, `counted_cash`, `cash_difference` (generated, counted − expected). `closeShift` sets `expected_cash` and `counted_cash` (`src/server/counter/shifts.ts:45-72`); `recountClosedShift` changes `expected_cash` when offline cash arrives after the close (`shifts.ts:108-117`). Both run inside the command transaction (`src/server/counter/commands.ts:470`).
- **Voids.** `order_items.voided_at`, `voided_by`, `void_reason` (`0001:750-752`), set for the item and every customization under it by `voidItems` and `cancelOrder` (`src/server/counter/orders.ts:726-774`, `825-846`). `order_items.kitchen_printed_at` (`0001:749`) is set when the first kitchen ticket is sent (`src/server/counter/printing.ts:408`, `937`). Receipts and bills are `print_jobs` rows with `order_id`, `type` and `printed_at` (`0001:908`). So "void after the kitchen ticket or a printed bill/receipt" can be computed exactly. A void needs no payment on the order (`assertChangeable`, `orders.ts:714-724`), so "after the receipt" in practice means after a printed bill.
- **Discounts.** `order_discounts.applied_by` (staff), `promotion_id` (promo engine), `crm_voucher_redemption_id` (member voucher, `0025_guest_crm.sql:56`). A manual cashier discount is `applied_by IS NOT NULL AND promotion_id IS NULL AND crm_voucher_redemption_id IS NULL`. The table has no `created_at`, so a discount is attributed to the order's shift (`orders.shift_id`).
- **Refunds: no cashier refund exists.** The only writer of `refunds` is the online-payment path, which flags an overpaid gateway payment for staff to return in the gateway dashboard (`src/server/payments/online.ts:349`, `src/server/payments/refunds.ts:10-15`); `requested_by` is never set by Counter and the row has no shift. Scoring it would score Midtrans timing, not a cashier. **Not scored; follow-up.**
- **Drawer opens without a sale: not recorded.** The drawer opens only as part of printing a first cash receipt or a settled bill (`src/lib/printing/bridge.ts:157-162`, called from `spooler.ts:337`); a reprint never opens it. The native bridge has `openDrawer(target)` (`bridge.ts:104`) but nothing calls it and no row is written. **Not scored; follow-up** (needs a Counter "buka laci" command that writes a row).
- **Who sees it.** `report.read` gates Studio's reports (`src/app/admin/(app)/m/[merchant]/_reports/access.ts:16-22`) and is held by "Manajer toko" but not "Kasir" (`src/server/staff/roles.ts:8-50`). `staff.manage` ("Undang staf dan atur role") is the owner-level permission. Store-limited staff are resolved by `storeReach` and the report scope (`src/server/reports/scope.ts`).
- **AI seam.** `src/server/ai/anthropic.ts` exists; left out of v1 to keep the PR reviewable (see Follow-ups).
- **Tests to follow.** DB suites use `freshDatabase()` from `tests/crm-fixtures.ts` and `describe.skipIf(!testDatabaseUrl)` (`tests/report-performance.test.ts`).

## Principles that apply

- `general.md` G2, G3, G4.
- `code.md` C1, C3 (the scoring hook never breaks a shift close, errors reported), C4 (page and action thin), C5, C6.
- `data-security.md` D1 (every query scoped by merchant and store), D2 (forward migration 0043, `db:types`), D3 (rupiah integers; rates in integer basis points).
- `testing.md` T1, T3 (label permission refusals, store limits, a second merchant), T5 (realistic weeks of shifts), T6.
- `frontend.md` F3, F5; `docs/CONTENT_STANDARDS.md` for the wording (neutral, no accusation).

## Units

1. **Rules (pure)** — `src/lib/anomaly/rules.ts`: metrics in, score and reasons out. Signals: `void_after_print` (rate of voided-after-print value to the shift's rung-up value, basis points), `manual_discount` (manual discount to subtotal, basis points), `cash_difference` (absolute rupiah). Baseline per signal: nearest-rank median, Q1, Q3 of the store's and the cashier's closed shifts in the 28 business days before, without this shift and without shifts marked "perlu dicek". A signal counts only from the merchant's warning threshold (item count for voids, rupiah for the others); it is above normal when it passes Q3 + k·IQR (IQR has a floor; k = 1.5, or 3 when the store relaxed that signal). Points: store fence 30, cashier fence 20, far above the store (Q3 + 3·IQR) 10 more, no usable history but above a large absolute amount 30; capped at 100; flagged at 30. Reasons are neutral Indonesian sentences citing the numbers. Test: `tests/shift-anomaly-rules.test.ts`.
2. **Migration 0043** — `shift_anomalies` (one row per shift: merchant, store, cashier, business date, metrics jsonb, reasons jsonb, score, flagged, rules_version, computed_at, label `wajar`/`perlu_dicek`, labeled_by, labeled_at) and `shift_anomaly_threshold_changes` (the owner's thresholds as a history). `npm run db:types`.
3. **Server** — `src/server/anomaly/shifts.ts`: `scoreShifts` (metrics for a batch of shifts, baselines from stored rows, upsert keeping the label), `scoreClosedShiftSafely` (savepoint; an error is reported and the close goes on), `refreshShiftAnomalies` (backfill missing rows, or recompute, oldest first), `listFlaggedShifts` (contract below), `shiftAnomalyDetail` (transactions behind each reason), `labelShift`, `thresholdPanel` / `setThresholds`. Hook in `closeShift` and `recountClosedShift`. Test: `tests/shift-anomalies.test.ts` against PostgreSQL with two stores, five cashiers, six weeks of shifts, a second merchant.
4. **Studio page** (stacked PR) — `/admin/m/[merchant]/anomalies` "Shift perlu dilihat": flagged shifts with store, cashier, date, reasons, "Belum dinilai / Sudah dinilai"; a shift's detail lists the voided items, discounts and the cash count; "Wajar / Perlu dicek" buttons; panel "Ambang peringatan" with "(diubah)", "Kembalikan ambang ke bawaan" and the history; cashier names only for the owner and that store's manager. Nav "Shift kasir" for `report.read`. Screenshots at 390 px and desktop.
5. **ADR-053 and docs** — `docs/DECISIONS.md`, glossary row.

## Contract for #153

```ts
// src/server/anomaly/shifts.ts
listFlaggedShifts(db: Kysely<DB>, input: {
  merchantId: string;
  storeIds: readonly string[] | null; // null = every store of the merchant
  from: string; to: string;           // business dates, inclusive, YYYY-MM-DD
  labeled?: boolean;                  // true: labelled only; false: not labelled; left out: both
  withCashierName?: boolean | readonly string[]; // default false; Studio passes the stores it may name
}): Promise<FlaggedShift[]>

interface FlaggedShift {
  shiftId: string; storeId: string; storeName: string; businessDate: string;
  cashierId: string; cashierName: string | null;   // null unless withCashierName; #153 never asks for it
  score: number;                                   // 0-100
  label: "wajar" | "perlu_dicek" | null;
  summary: string;                                 // one neutral line, no cashier name, e.g. "Tebet, shift 16 Okt 14.00: item batal setelah cetak 4,1% (biasanya 0,6%)"
  reasons: { signal: "void_after_print" | "manual_discount" | "cash_difference"; text: string }[];
}
```

It first scores closed shifts in the range that have no row yet (so it works even if a close-time hook failed), then returns flagged shifts, highest score first. It does not check permissions: the caller (a cron) decides who receives it. Wording never names a cause.

## Definition of Done

- [ ] A closed shift gets a score and reasons from voids after print, manual discounts and the cash difference, compared with the cashier's and the store's last 28 days.
- [ ] Refunds and drawer opens are listed as follow-ups, with the reason they are not scored.
- [ ] Studio lists flagged shifts with cashier, store, reasons and the transactions behind them, in neutral wording; staff without `report.read` get 404, store-limited staff see only their stores.
- [ ] The owner (`staff.manage`) marks a shift "wajar" or "perlu dicek"; nobody marks their own shift; the label is stored and changes later scoring as documented.
- [ ] Nothing is done to staff automatically; no AI in v1.
- [ ] `listFlaggedShifts` exists with the contract above.
- [ ] Tests named in the units exist and fail without the change.

## Verification

`npm run check` (under the build lock); `TEST_DATABASE_URL=… npx vitest run tests/shift-anomaly-rules.test.ts tests/shift-anomalies.test.ts tests/db-migrations.test.ts`; screenshots of the page at 390 px and desktop in `/mnt/project-files/servana-prd/fase-1/anomali/`.

## Rollout

Migration 0043 adds one table; the previous app version ignores it. No env vars. After deploy, rows are filled for each new close; the first view of the page (or #153's call) backfills shifts in its range plus 28 days before. Rollback: revert the PR; the table stays unused (forward-only).

## Follow-ups

- Cash-drawer open without a sale: a Counter command that writes a row, then a fourth signal.
- Refunds by a cashier, once Counter has a refund flow.
- AI explanation through `src/server/ai` citing the stored numbers, off without `ANTHROPIC_API_KEY`.
- Per-merchant tuning of the floors and the amounts in Studio, if the owner asks.

## Departures during the build

- The approved design (f1-anomali, 17 Oct) added the "Ambang peringatan" panel with history and reset, and limits cashier names to the owner and that store's manager. Thresholds replace the fixed floors; the summary line for #153 carries no name.
- Over 1,000 changed lines, so it ships as three stacked PRs: (1) rules and their tests, migration 0043, ADR-053 (units 1, 2, 5); (2) scoring, the shift-close hook, labels, thresholds and `listFlaggedShifts`, with the PostgreSQL suite (unit 3), based on (1); (3) the Studio page (unit 4), based on (2).
- On-screen words follow the approved terms: "item dibatalkan" (not void), "cabang", "penilaian".

## Plan review

- Coherence: the units cover every acceptance criterion except the two signals that do not exist; those are stated, as the lead asked.
- Feasibility: baselines read the stored metrics of earlier shifts, so a close costs three grouped queries plus one read of the store's last 28 days; the backfill goes oldest first so each shift's history is already stored.
- Rules: no money moves; amounts stay integers, rates are integer basis points; every query takes `merchant_id`, and store ids from the viewer's reach.
- Risk: touches `db/migrations` and the shift close (inside the command transaction). The hook runs under a savepoint and swallows nothing: an error is sent to Sentry and the close commits; the row is filled later by the backfill. Test: a broken scoring call does not fail `closeShift`.
- Changed after review: attribution of voids also covers guest QR orders voided by the cashier during the shift (`orders.shift_id` is null for those); labelling one's own shift is refused.
