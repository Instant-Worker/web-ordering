# Guest message on a pause or closure, and one list of closures (#104)

## Problem

ESB's "Temporarily Closed" lets a merchant leave a short note for guests and shows every branch's closures in one list. Servana Studio can pause a store and mark closure dates, but guests only see a generic "paused" or "closed today" notice, and staff have to open each store to see which ones are closed. When this is done, a merchant pausing a store or adding a closure date can write up to 80 characters for guests, Servana Order shows it with the paused/closed notice and the checkout refusal, and a new Studio page "Penutupan" lists every paused store and every closure today or later across the stores the staff member manages.

## Research

- Pause lives on `store_settings.is_paused` / `paused_until` (`db/migrations/0001_initial_schema.sql:156-157`), closures on `store_closures (store_id, closed_on, reason)` (`0001:195-200`). `reason` is shown only in Studio (`src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx`, "Alasan (opsional)", max 120); guests never saw it, so it cannot become the guest message without publishing notes merchants wrote for staff. A new column is needed.
- Studio writes: `setStorePause` and `addStoreClosure` / `removeStoreClosure` in `src/server/stores/config.ts`, each through `lockStore` (`src/server/stores/access.ts:34`), which scopes by `merchant_id` and the membership's stores. Actions: `pauseAction`, `addClosureAction`, `removeClosureAction` in `src/app/admin/(app)/m/[merchant]/stores/actions.ts`, behind `store.write`.
- Counter pauses through `updateStoreConfig` (`src/server/counter/store-config.ts:95`), which has no message field.
- Guest state: `storeOrderingState` (`src/server/stores/availability.ts`) returns `{ mode, open, reason }`; it feeds `loadOrderPage` (`src/server/order/menu.ts:495`), the store picker (`src/server/order/stores.ts`) and placement (`src/server/order/place.ts:489-499`, `GuestOrderError("paused"|"closed")` with `details` that the order routes return to the browser). The banner is `StoreNotice` (`src/components/ordering/OrderControls.tsx`); the checkout refusal is `failureText` in `CheckoutExperience.tsx:142`.
- The issue says pause is "30 min–7 days": the server allows up to 7 days (`setStorePause`), the Studio form offers 30 min–4 h or "until reopened". Unchanged here.
- Tests: `tests/store-config.test.ts` (pause, closures, access limits with two merchants), `tests/guest-orders.test.ts` (paused/closed refusal), `tests/ordering-availability.test.ts`.

## Principles that apply

`data-security.md` D1 (merchant + store scoping, two-merchant database test), D2 (forward-only, additive migration 0029); `code.md` C4 (thin actions, logic in `src/server/stores`), C5 (reuse `lockStore`, existing actions); `testing.md` T1, T3 (bad input, foreign store), T6; `frontend.md` F2–F5; `docs/CONTENT_STANDARDS.md` (merchant text shown as written).

## Units

1. **Message column and validation**: migration `0029_closure_guest_message.sql` adds `store_settings.pause_message` and `store_closures.guest_message` (text, null or 1–80 characters, checked in SQL). `normalizeGuestMessage` in `src/lib/stores/guest-message.ts` trims, collapses whitespace, refuses over 80 characters and control characters. `setStorePause` and `addStoreClosure` take the message and validate it again; resuming clears it; the Counter's pause/resume clears it too, so an old note never comes back with a later pause. Tests: `tests/store-closures.test.ts` (validation, stored value, cleared on resume).
2. **Guest payload**: `storeOrderingState` adds `message` only when the store is paused now or closed today. `OrderingAvailability` gains `message?`; `StoreNotice` shows it under the title; placement puts it in the refusal's `details.message` and checkout shows it after the refusal text. Tests: database test that the message appears only while paused/closed and not after a pause expires.
3. **Penutupan page**: `listClosures` in `src/server/stores/closures.ts` returns paused stores and closures from each store's local today, for the stores the membership manages, scoped by `merchant_id`. New page `/admin/m/<merchant>/closures` (nav "Penutupan" after "Toko", `store.read`) with filter chips Semua / Dijeda / Tutup terjadwal as links, a `studio-list` row per entry with store, message, until-when, and "Buka sekarang" (reuses `pauseAction`) or "Hapus" (reuses `removeClosureAction`), both behind `store.write`. The store page gets the message field on both forms, nothing else. Tests: two merchants and a store-limited membership on the list and on resume/remove.
4. **Manual test**: build, run on port 3121, screenshots of Studio (desktop + 390 px) and the guest menu at 390 px in `/mnt/project-files/servana-gap/penutupan-toko/`.

## Definition of Done

- [ ] Pausing a store or adding a closure date accepts an optional message, trimmed, max 80 characters, refused server-side when longer.
- [ ] The guest menu banner and the checkout refusal show the message while the store is paused or closed today, in both languages, as written.
- [ ] The payload carries the message only while paused/closed.
- [ ] "Penutupan" lists paused stores and closures today or later for the stores the staff member manages, with filters, message, until-when, and working "Buka sekarang" / "Hapus".
- [ ] Database tests cover validation, the guest payload, and merchant + store-access scoping; they fail without the change.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`; `npm run build`; screenshots listed above with a manual-test log.

## Rollout

Migration 0029 is additive (two nullable columns with checks); the previous app version ignores them. No env var. Roll back by reverting the PR; the columns stay and are unused.

## Plan review

- Coherence: units 1–3 cover each acceptance criterion; unit 4 is the evidence.
- Feasibility: every write goes through existing `lockStore`, so the page's actions inherit merchant and store-access checks; the list query filters by `merchant_id` and `accessibleStoreIds`.
- Rules: no money or payment path changes; placement only adds a field to an existing refusal. The message is merchant text, shown as written and never translated.
- Risk: touches `db/migrations` and `src/server/order/place.ts` (one detail field); migration is additive and tested by the migration suite.
- Change from first draft: reusing `store_closures.reason` as the guest message was rejected, since existing reasons were written for staff only.
- Departure while building: units 2 and 3 share one server commit, because `tests/store-closures.test.ts` covers the guest payload and the list against the same fixture; the Studio screens are their own commit. The Counter test (`tests/counter-api.test.ts`) was broken on purpose once (clearing removed) and failed, then passed with it.
