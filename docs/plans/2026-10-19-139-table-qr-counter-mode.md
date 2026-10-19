# A table QR at a counter dine-in store opens the store link (#139)

## Problem

A store can switch dine in from "QR di meja" (`table_qr`) to "QR di kasir" (`counter`), and its old table QRs stay printed on the tables. `resolveEntry` still opens such a QR as dine in at that table, while Studio hides the table QRs in counter mode and the store preview says the guest is taken to the store link. The issue asks for one answer, with the server and the preview agreeing. When this is done, a guest who scans an old table QR at a counter dine-in store sees the same page as the store's own link.

## Research

- `resolveEntry`'s table branch joins the dine-in channel on `is_enabled` and `guest_ordering` only, not `dine_in_mode` (`src/server/order/menu.ts:194-215` on main at 4087a3f). The claim holds.
- The open-bill half of the issue does not hold any more. `tableServiceOptions` gives call waiter, request bill and open bill only to `dine_in_mode = 'table_qr'` (`menu.ts:147-156`). A table QR at a counter store therefore paid per order or at the counter, but the order still carried the table.
- The preview already picked option (a). `linkChannels` gives a table entry no channel unless `dineInMode === "table_qr"`, so it falls back to the store link with `fallback: "no_table_qr"` (`src/lib/stores/guest-preview.ts:122-142`). Studio says "Toko ini menerima makan di tempat lewat QR di kasir, jadi tidak ada QR meja. Tamu dibawa ke link toko." (`src/components/admin/StorePreview.tsx:70-71`). Pinned by `tests/store-guest-preview.test.ts:123-129`.
- The table QR is kept in the entry cookie for 12 hours (`src/app/order/[tenantSlug]/route.ts`), and placement re-resolves it through `findEntry` (`src/server/order/place.ts:604-620`). `findEntry` refuses a table request that resolved without a table (`table_unavailable`, "QR meja ini sudah tidak aktif"). A fallback in `resolveEntry` alone would show a menu the guest cannot order from, so `findEntry` must accept this one fallback.
- `dine_in_mode` NULL is read as `table_qr` by Studio (`src/server/stores/config.ts:524`) and the preview (`savedDraft`). Only `'counter'` falls back, so a NULL row keeps its tables.
- Existing tests: `tests/order-menu.test.ts` (entry resolution, DB), `tests/guest-orders.test.ts:403` (rotated QR refused), `tests/store-guest-preview.test.ts` (preview).

## Decision

Option (a). In counter mode the store does not seat guests by table, so the table QR opens the store link: counter dine in plus takeaway if it is on, with no table, no open bill and no table service. The preview needs no change. This is the conservative choice. It makes the server do what Studio already tells staff, and it never ties an order to a table the store no longer uses.

## Principles that apply

- `general.md` G2: premise checked above. The open-bill part was already closed by `tableServiceOptions`.
- `testing.md` T1/T2: the DB test fails on main (the page keeps the table and `findEntry` has nothing to drop).
- `code.md` C5/C6: one flag on `ResolvedEntry`. The comment says why the table is dropped.
- `CLAUDE.md` ordering rules: placement still re-resolves the entry server-side. Nothing is trusted from the browser.

## Units

1. **Server follows the preview**: `resolveEntry` returns the store's `chosen` link with `tableQrAtCounter: true` for a table QR whose store runs dine in on the counter QR. `findEntry` accepts that fallback. Test: `tests/order-menu.test.ts`, "opens a table QR at a counter dine-in store as that store's link, without the table", plus "still refuses an order on a rotated table QR at a table-QR store".

2. **Table service says why** (CI on b49440a): `findGuestTable` (`src/server/order/table-service.ts`) refused the fallback as "QR meja ini sudah tidak aktif" (`table_unavailable`). A counter dine-in store's QR still works for ordering, so table service now answers `disabled`, "Toko ini belum menerima permintaan dari meja. Silakan ke kasir.", for both the read and a request. Test: `tests/table-service.test.ts`, "refuses a request the store has switched off, and both at a counter dine-in store".

## Definition of Done

- [ ] A table QR at a counter dine-in store opens that store's link, without the table (server test).
- [ ] An order placed from that page goes through as counter dine in at the same store (`findEntry` test).
- [ ] Switching back to table QR makes the same QR open its table again (same test).
- [ ] A rotated QR at a table-QR store is still refused (`table_unavailable`).
- [ ] The preview's option (a) test stays green (`tests/store-guest-preview.test.ts:123`).

## Verification

`npm run lint`, `npm run typecheck`, `npx vitest run` (non-DB locally); `tests/order-menu.test.ts` runs against PostgreSQL in CI.

## Rollout

No migration, no env. Roll back by reverting the PR.

## Plan review

One pass. The first draft changed only `resolveEntry`. Tracing the cookie into `findEntry` showed that placement would then refuse every order from the fallback page, so the `tableQrAtCounter` flag was added.

## Follow-up: review 5567146154

Two minors from Hermes after merge, fixed in a follow-up PR:

1. **Contact details.** The ADR-018 table exemption keyed on `entry.table`, which the fallback sets to null, so these guests were asked for name and phone. `tableQrAtCounter` now counts as a scanned table QR for the page's `contact` (`src/server/order/menu.ts`) and for `checkRequiredContact` at placement (`src/server/order/place.ts`).
2. **Source.** These orders were saved as `web`. They are now `qr_table` with `table_id` null, so no new enum value is needed. Readers checked: Counter's "QR meja" filter and label (`OrderBoard.tsx`, `OrdersScreen.tsx`; the place still reads the channel when there is no table, via `orderWhere`), the report labels (`src/lib/reports/labels.ts`), the day close grouping by source, the CRM source lists, the guest order page (`source in ('web','qr_table')`), and the ESB push (which reads the table only through `table_id`, so `tableNo` stays null).

Test: `tests/guest-orders.test.ts`, "keeps the QR facts of a table QR at a counter dine-in store…". It fails on main.

## Follow-up: review 5569016274

Hermes (major): the exemption covered every channel on the fallback link, so a takeaway order from a table QR skipped the store's phone rule. ADR-018 exempts guests at a table, which means dine-in only. One predicate now decides it, `contactExempt(entry, channel)` in `src/server/order/menu.ts`: `entry.table !== null || (entry.tableQrAtCounter === true && channel === "dine_in")`. Placement uses it in `place.ts`. The page keeps the store's `contact` rules and lists the exempt service modes in `tenant.contactExemptModes` (`["DINE_IN"]` here), and checkout (`CheckoutExperience.tsx`) drops the name and phone requirement only when the chosen mode is in that list. The source stays `qr_table` for both channels.

Test: the same test now also places a takeaway order on the fallback link. Without a name it is refused on `customerName`, with a name but no phone on `customerPhone`, and with both it is saved as `qr_table` with no table.

## Follow-up: review 5569338115

Two nits from Hermes' approval of #382:

1. In checkout (`CheckoutExperience.tsx`), the client's `contactExempt` is renamed `modeExempt`. It is a lookup in the list the server computed, not the rule.
2. The page now sends one field for every entry. `tenant.contact` always carries the store's rules. `tenant.contactExemptModes` lists the modes `contactExempt` waives: every mode at a real table, dine-in only at a counter-mode table QR, and none on the store's link. The `entry.table` branch on `contact` in `menu.ts` is gone.

Test: `tests/guest-orders.test.ts`, "lists every mode of a real table QR as exempt…". The store link test now also checks that its list is empty.

## Follow-up: review 5573077275 (#432)

Hermes, minor: `contactExemptModes` was built from `entry.channels`, while `serviceModes` was built from the channels a guest can order on. So the exempt list could name a mode the page does not offer, for example dine-in at a counter-mode table QR when dine-in cannot be paid for there.

Fix: one helper, `offeredModes(entry, channels, orderable)` in `src/server/order/menu.ts`, builds both lists from the same array. The modes offered are the orderable channels, or every channel of the entry when none can be ordered (#201). The exempt modes are the offered modes `contactExempt` waives.

Test: `tests/order-menu.test.ts`, "modes a guest page offers" (unit, no database).
