# Answer the Hermes findings that hold production back (#163)

## Problem

Production still runs the 7 Oct build. The deploy job's "Refuse a deploy the reviewer blocked" step (`.github/workflows/ci.yml`) finds the merged PRs #135 (reservations) and #136 (promotions) labelled `review:changes-requested` and refuses every deploy since. The label comes off once the findings of the latest Hermes review on each PR are fixed or answered. The owner notices when a merge to `main` deploys again and `/order/<merchant>/reservation` stops returning 404.

## Research

Latest Hermes review on #135 (5437291502, 3 majors, 7 minors) and #136 (5436999139, 2 majors, 4 minors, 1 nit). Each claim checked against `main` at `897bad3`:

- **#135 M1, `id-ID` is not a locale.** Does not hold. `id-ID` is a valid BCP 47 tag; Node 24 (full ICU, as in `node:24-alpine`) resolves it to `id-ID` and formats `Rabu, 7 Oktober 2026` (`Intl.DateTimeFormat.supportedLocalesOf(["id-ID"])` → `["id-ID"]`). The review measured `en-US`, not `id-ID`. Answer with evidence; add a guard test on `src/lib/ordering/reservation-copy.ts` so a fallback would fail CI.
- **#135 M2, an empty Kursi field wipes seats on any save.** Does not hold as stated: the field is pre-filled (`defaultValue={table.capacity ?? ""}`, `stores/[storeId]/page.tsx:735`), so toggling Aktif posts the old seats. Clearing the field on purpose does clear them, and the Studio warning does fire then: `seatedTables` (`src/server/reservations/settings.ts:147-155`) counts `is_active` and `capacity > 0`, the same filter as the booking (`book.ts:89-96`). Answer.
- **#135 M3, Counter API leaks `guest_phone`.** Does not hold: `view()` (`src/server/reservations/counter.ts:71-86`) builds a new object from named fields and never copies `guest_phone`; the route serialises exactly that object (`src/server/counter/http.ts:187`). Answer.
- **#135 minors.** Plan file dropped by the merge: restore from `5c2cfa6`. ADR-046 names `slotAvailability`, code says `freeTimes`: fix the ADR (also #136 nit 7). The others are answered (store ids are global uuids, so the idempotency scope cannot cross merchants; the overlap window covers the last slot; the 500 cap and per-row notify are notes for later).
- **#136 M1, a late settlement exceeds a quota.** Holds, and ADR-044 already chose it ("keeps the discount it was priced with, even if its use was taken"): the guest paid the discounted total and `CLAUDE.md` says never ask them to pay again. What is missing is the audit: nothing records or reports it. Fix: recount on revival, write the overrun on the order's history and report it, like a voucher conflict (`src/server/crm-bridge/holds.ts:34-38`).
- **#136 M2, 0034 aborts on a pre-0034 illegal row.** Applied migrations are never edited (`CLAUDE.md`, checksum guard in `src/server/db/migrations.ts`), and a later file runs after 0034, so no forward migration can guard it. The only database still to apply 0034 is production, where no released version ever wrote `promotions`. Answer, with a read-only pre-merge check for the owner.
- **#136 minors.** 3: the menu card shows every dish's base price, promo or not; the sheet's add button charges base + options − saving (`ItemSheet.tsx:50,239`). Fix the `DishPrice` comment that overclaims. 4: ADR-031 rollback note. 5: add a test that races `claimPromotions` alone. 6: migration 0051 adds the composite merchant FK.

## Principles that apply

`process.md` (risky paths: payments, migrations), `testing.md` (a test that fails without the change), `code.md`, `CLAUDE.md` money and migration rules.

## Units

1. **Promo over its limit after a late payment**: `promotionsOverLimit` in `src/server/promotions/runtime.ts`, called from `applyProviderStatus` on revival. Test in `tests/guest-crm-payments.test.ts`.
2. **Quota lock test**: `tests/promotions-orders.test.ts` races two `claimPromotions` on existing orders; fails with `.forUpdate()` removed.
3. **Migration 0051**: composite FK on `promotion_targets (merchant_id, category_id)`. `tests/migration-0051.test.ts`.
4. **Docs and guard**: ADR-044, ADR-031, ADR-046; `DishPrice` comment; restore the reservations plan; `tests/reservation-copy.test.ts`.

## Definition of Done

- [ ] Every finding of both latest reviews is fixed in a commit or answered on its PR with evidence.
- [ ] Tests of units 1-3 fail without their change.
- [ ] `npm run check` passes.

## Verification

`npm run check`; the DB suites with `TEST_DATABASE_URL`: `guest-crm-payments`, `promotions-orders`, `migration-0051`, `reservations`.

## Rollout

0051 applies on start (ADR-031) after 0034-0050. Before merging, the owner runs the read-only check in the PR body on production. The labels on #135 and #136 are removed by the lead after this PR merges.

## Plan review

One pass: a migration cannot guard 0034, so that finding is answered, not fixed. Refusing a late-paid order to keep the quota exact was rejected: it would refund a guest who paid, against `CLAUDE.md`.
