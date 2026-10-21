# Studio follow-ups: "Tidak dijual" and empty choice groups (#552, #561, #543)

## Problem

These are edge cases left after #533 shipped "Tidak dijual di cabang ini", plus one guest menu case. They are bundled under one goal: what Studio and the guest menu show must match what can actually be done.

- **#561.1:** for an item the branch does not sell, the Stok card still offers "Peringatan dan habis otomatis", and the item editor's stock list still links "Catat stok" for that branch.
- **#561.2:** the Salin dari preview says "dijual (dihapus dari toko ini)" when the target starts selling an item. It reads as a deletion and says "toko" where every other screen says "cabang".
- **#552.1:** the Salin dari preview does not name a Habis the target keeps, although the group's help promises "Habis di cabang tujuan tetap".
- **#552.2:** after "Jual di cabang ini", a POS menu push that could not be queued is dropped silently.
- **#543:** an optional choice group whose options were all switched off still shows on the guest item sheet, empty, and the menu card still says "Pilih".

The owner notices these in Studio (Stok, item editor, Salin dari), and guests notice #543 on the menu.

## Research

- **#561.1, confirmed.**
  - `src/app/admin/(app)/m/[merchant]/stock/page.tsx`: the `<details>` "Peringatan dan habis otomatis" block follows the `StockEntryForm` (gated since #533) with no state check.
  - `src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx:1211`: `{canStock && (<Link …>Catat stok</Link>)}` has no state check.
  - `listStoreStock` and `dishStockByStore` already return `state: "not_sold"` (`src/server/menu/stock.ts`).
- **#561.2, confirmed.**
  - `src/server/stores/duplicate.ts:893`: a not-sold row is `{ value: "tidak dijual di toko ini", fallback: "dijual" }`.
  - `diffRows` (`duplicate.ts:280`) prints `${fallback} (dihapus dari toko ini)` for any row the copy removes. For a not-sold row, removing it means "starts selling".
  - The DB tests in `tests/store-duplicate.test.ts` pin today's text ("Butter Croissant: dijual", "…: tidak dijual di toko ini").
- **#552.1, confirmed.**
  - `kept` (`duplicate.ts:872`) lists only rows whose price differs from the source's.
  - A Habis row kept at the same price is unchanged, so it shows nowhere. `tests/store-copy-push.test.ts:146` pins that.
  - `kept` is rendered in `StoreCopyPush.tsx:324` with the badge "Dipertahankan". It is counted as "N harga khusus tetap" there (`:417`) and in the history (`stores/salin/page.tsx:86`).
- **#552.2, confirmed.** `src/server/menu/not-sold.ts:126` drops the result of `queueMenuPushAfterSale`. `sellAtStoreAction` (`menu/actions.ts:525`) can only return `{ saved }`, because `run()` has no way to carry a notice. `ActionState.notice` exists (`src/components/admin/action-state.ts:9`).
- **#543, confirmed.**
  - `buildModifierTree` (`src/server/order/menu-tree.ts:72-73`) drops an empty group only below level 1.
  - At level 1 it is kept because `shortRequiredGroups` (#449, `src/server/menu/choice-availability.ts:12`) reads the required groups that are short. An empty *required* group must stay, so the dish reads Habis and Studio can say why.
  - An empty *optional* group has no such reader.
  - The card decides "Pilih" from `menuItem.modifierGroups.length > 0` (`src/components/ordering/OrderControls.tsx:139`), so dropping the group also gives the direct add button.
  - Studio's phone preview builds level 1 itself (`src/lib/menu/dish-preview.ts:62`) and needs the same rule.
  - Not changed here:
    - the issue's side note ("Tersimpan" next to a refusal) is a separate status-line question;
    - Counter's item sheet has its own catalog.
- **Existing tests:**
  - `tests/menu-not-sold.test.ts` (source guards);
  - `tests/store-duplicate.test.ts` and `tests/store-copy-push.test.ts` (DB);
  - `tests/pos-runner.test.ts` (push queue);
  - `tests/nested-customizations.test.ts`, `tests/order-menu.test.ts`, `tests/choice-availability.test.ts` and `tests/guest-option-qty.test.ts` (the tree);
  - `tests/dish-preview.test.ts` if present.

## Principles that apply

- `general.md` G1, G2, G3.
- `testing.md` T1, T2 (every unit starts from a failing test), T4 (source guards seen to fail), T6 (DB suites run in CI).
- `frontend.md` F3 (the direct add button keeps its accessible name), F6 (no invented availability).
- `code.md` (reuse `NOT_SOLD_HERE`, no new helpers where one exists).
- `CLAUDE.md`: customization eligibility stays resolved on the server. Hiding an optional empty group changes no min/max rule, and placement still checks every group.

## Units

1. **#561.1, no stock controls for a not-sold row.**
   - The Stok card hides "Peringatan dan habis otomatis" for `not_sold`.
   - The item editor's stock list hides "Catat stok" for `not_sold`.
   - Tests: source guards in `tests/menu-not-sold.test.ts`.
2. **#561.2 + #552.1, the Salin dari preview says what happens.**
   - `Row` gets an optional `removed` text for when the copy removes the row. A not-sold row uses `"mulai dijual, Tersedia"`, and its value reads "tidak dijual di cabang ini".
   - `kept` adds "<item> (<cara pesan>): Habis dipertahankan" for a Habis the target keeps.
   - The counts in `StoreCopyPush.tsx` and the history say "N dipertahankan" instead of "N harga khusus tetap".
   - Tests: DB expectations in `tests/store-duplicate.test.ts` and `tests/store-copy-push.test.ts`, plus a `diffRows` unit test.
3. **#552.2, a failed POS push is told.**
   - `sellDishAtStore` returns `{ changed, menuPush }`.
   - When `menuPush` is `"failed"`, `sellAtStoreAction` redirects to the item editor with `?pos=belum-terkirim`. The editor shows "Item sudah dijual di cabang ini, tetapi menu POS belum terkirim. Kirim ulang dari halaman cabang." at the top of the per-branch section.
   - Built differently from the first draft: the plan had the action return an `ActionState.notice`. But the button's form sits in the not-sold row, and that row is gone once the save revalidates the page, so a notice on that form would never be seen.
   - Tests: an action test with mocked session and service (`tests/menu-sell-action.test.ts`), and the DB return values in `tests/pos-runner.test.ts`.
4. **#543, no empty optional group on the guest menu.**
   - `buildModifierTree` drops an empty group with `min_select === 0` at every level. A required empty group stays (#449).
   - `guestItem` in the Studio preview does the same.
   - Tests:
     - tree unit tests: an optional empty group is gone, a required one is kept and makes the dish incomplete;
     - the menu item's `modifierGroups` is empty, so the card uses direct add;
     - the preview mirrors it.

## Definition of Done

- [ ] On Stok, a not-sold card shows only the chip: no count, no stock form, no "Peringatan dan habis otomatis".
- [ ] In the item editor, a not-sold branch line has no "Catat stok".
- [ ] In the Salin dari preview, an item the target starts selling reads "tidak dijual di cabang ini" → "mulai dijual, Tersedia". No "dihapus dari toko ini" appears for it.
- [ ] In the Salin dari preview, a kept target Habis is listed as "<item> (<cara pesan>): Habis", marked Dipertahankan.
- [ ] After "Jual di cabang ini", a push that could not be queued shows a one-line notice. A queued push, or a branch without a POS, shows "Tersimpan" as before.
- [ ] On the guest menu, an optional group with no option left is not shown. If none remain, the card adds directly. A required group with none left still makes the item Habis (#449 unchanged).
- [ ] Each unit's test fails without its change.

## Verification

- `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (non-DB locally).
- DB suites (`store-duplicate`, `store-copy-push`, `pos-runner`, `menu-quick-add`, `order-menu`) run in CI.
- QA smoke at 390 px on the PR head: Stok (Cabang QA Dua), the item editor, Salin dari preview, "Jual di cabang ini", and the guest sheet of an item with all options of an optional group switched off.

## Rollout

- No migration, no env var.
- Roll back by reverting the PR.
- After merge, QA re-checks #561 and #543 on production.

## Plan review

- **Coherence:** four units, one per issue part. Together they cover every acceptance line of #552, #561 and #543's "Yang diharapkan". The side note in #543 ("Tersimpan" next to a refusal) is left out on purpose; the PR says so.
- **Feasibility:**
  - `kept` is display text only. Its strings are stored in copy history (`store_copies.changes`), and the count wording changes in the two places that read it. Old history rows keep their old strings, which still read correctly.
  - `run()` gains an optional notice without changing any other action.
- **Rules:**
  - #543 touches `src/server/order` (a risky path).
  - Only display is affected: an optional group with no option has no selection to validate, and `place.ts` still validates every group from the database.
  - The failure path is covered: a required empty group keeps the dish unavailable.
- **Risk:** no money, no migration. The order tree change has tests for both the optional case and the required case.
