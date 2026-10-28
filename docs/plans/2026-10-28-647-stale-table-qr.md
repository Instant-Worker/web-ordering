# QR meja tidak aktif jadi pesanan tanpa meja (#647)

## Problem

Since #645 a table QR that does not resolve returns the plain entry flagged `staleChoice`. The menu page redirects to the plain link (`menu/page.tsx:12`), the entry route deletes the cookie (`route.ts:43`), and the refusal in `findEntry` (`place.ts:679`) never fires. A guest at a table orders takeaway with no table on the ticket. Done when a dead table QR stops on "QR meja ini sudah tidak aktif. Minta QR baru ke kasir." and no guest page offers an order from it.

## Research

- Claim holds: `menu.ts:236` returns `staleLink(...)`; `page.tsx:12` redirects; `route.ts:43` clears the cookie when `encodeEntryRequest` gives null.
- `findEntry` (`place.ts:674`) already refuses a table request whose entry has no table, and every placement path goes through it: `placeGuestOrder` (:1351), `quoteGuestOrder` (:1185), loyalty `place()` (`loyalty.ts:115`). Table service (`table-service.ts:68`) refuses too. So while the cookie stays, nothing can be ordered; the hole was the redirect that removed it.
- Similar paths found:
  1. `parseEntryRequest` turned a malformed `t` (`t=`, over 64 characters, a space) into `{ kind: "none" }`: the plain link, a walk-in, and the cookie cleared.
  2. `cart`, `checkout` and `stores` are reachable by address with a dead table cookie. The cart and checkout render, and the picker would let the guest pick a store and order without a table.
  3. The saved cart (localStorage) is keyed by store and table id (`cartStorageKey`), so a table's cart is not carried onto the fallback entry. No change.
  4. A browser that blocks cookies loses the QR after the redirect for every table QR, live or dead. Not fixable here without carrying the token in the URL.
- Not changed: a malformed `store=` or `mode=` is still the plain link (#409 rule, as #645 shipped).
- Tests: `tests/order-menu.test.ts` (staleChoice cases), `tests/guest-orders.test.ts` ("refuses a rotated table QR"), `tests/payment-no-till.test.ts`, `tests/table-service.test.ts`.

## Principles that apply

`CLAUDE.md` ordering rules (a table order is never silently a walk-in; checks on the server, not only the UI); `frontend.md` F3 (accessible, one-hand mobile); `testing.md` guard test for a missed bug; `process.md` risky path `src/server/order`.

## Units

1. **Server flag.** `resolveEntry` marks a dead table QR `staleTable`; `loadOrderPage` hands it to the page; `parseEntryRequest` keeps a malformed `t` a table request (token `-`, which no generated token equals). Tests: `order-menu.test.ts`.
2. **Pages.** `StaleTableQr` shows the sentence from `copy.orderError.table_unavailable` (both languages), no link to order. Used by `menu`, `cart`, `checkout`, `stores`. A stale store or mode link still redirects. Test: `stale-table-qr.test.ts`.
3. **Placement.** Guard test that quote and place refuse a dead table QR on takeaway and dine in, and write no order: `guest-orders.test.ts`.
4. **Docs.** ADR-015 amended, ROADMAP line.

## Definition of Done

- [x] A dead table QR shows the sentence on the menu, cart, checkout and store picker, with no redirect to the plain link.
- [x] `placeGuestOrder` and `quoteGuestOrder` refuse it on every channel and save no order.
- [x] A malformed table token is a dead table QR.
- [x] Stale store and mode links behave as in #645 / #409.

## Verification

`npx tsc --noEmit`, eslint on changed files, the full vitest suite against a private PostgreSQL 16 with `--maxWorkers=2`. No browser here, so no screenshot: the notice reuses `checkout-screen`, `page-header` and `reservation-closed`, and carries one sentence in a single column; QA checks it at 390 px.

## Rollout

None. No migration, no env. Rollback: revert the PR.

## Plan review

- Coherence: the units cover the flag, the pages, placement and docs.
- Feasibility: confirmed against `file:line` above.
- Rules: no new query; every lookup still scopes by `merchant_id`.
- Risk: touches `src/server/order`; failure-path tests are in units 1 and 3. Owner sign-off: the decision came from the owner's option two on the issue.
