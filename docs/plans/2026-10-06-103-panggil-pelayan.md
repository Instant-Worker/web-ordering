# Guests call a waiter and ask for the bill from the table (#103)

## Problem

ESB full service lets a guest at a table call a waiter, ask for the bill and see what they owe. Servana Order has none of this: a guest who scanned the table QR can only order, and has to wave at staff for anything else. Done means a merchant switches "Panggil pelayan" and "Minta bill" on per store in Studio, a guest at a table QR can send either request with a confirm step and sees it pending, the guest at an open-bill store can read the table's running bill, and Servana Counter rings, lists the open requests by table and lets staff mark them done.

## Research

- Channel settings live in `store_channels` (`db/migrations/0001_initial_schema.sql:171`), edited by `saveStoreChannel` / `checkChannel` in `src/server/stores/config.ts` and the channel card in `src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx` (`ChannelCard`), saved by `saveChannelAction` (`stores/actions.ts:109`). Dine in already carries `dine_in_mode` and `payment_timing`, so two dine-in-only booleans belong on the same row.
- The table QR reaches the server only as the `servana_entry` cookie (`t:<qr token>`, `src/app/order/[tenantSlug]/route.ts`), re-checked on every read by `resolveEntry` (`src/server/order/menu.ts:137`), which scopes the token to the merchant in the URL and needs an active table, active store and dine in switched on. A rotated or foreign token falls back to the plain link; `findEntry` in `src/server/order/place.ts:470` turns that into `table_unavailable`. The new requests reuse both.
- Open bill: `table_sessions` (`0001:658`) with one open/bill_requested session per table (`table_sessions_one_open`), opened by guest orders under the advisory lock `table:<id>` (`place.ts:286`). Counter's `requestBill` (`src/server/counter/tables.ts:139`) sets `bill_requested`; a later guest or Counter round sets it back to `open` (`place.ts:299`, `counter/orders.ts:338`). Counter's table tile already shows "minta bill" for that status (`TablesScreen.tsx:52`). `getTableSession` (`tables.ts:166`) builds the bill with orders, items, payments, `paidTotal` and `outstanding`, scoped by store.
- Rate limits: `consumeRate` / `RateKind` in `src/server/limits.ts` on `rate_events` (`0006`), already used per IP and per store for guest orders.
- Live events: `notify_counter_event(topic)` triggers (`0017_counter_live_events.sql`) feed `src/server/counter/live.ts`, which forwards only topics in `LIVE_TOPICS` (`src/lib/counter/live-protocol.ts`); unknown topics are dropped on both ends, so a new topic is safe while the old app version still runs.
- Counter writes are commands (`src/server/counter/commands.ts`, routed in `http.ts`), each recorded in `counter_commands` and tracked through `COUNTER_COMMAND_EVENTS` (`src/lib/telemetry/events.ts`). Counter sounds are Web Audio scores in `src/lib/counter/sounds.ts` with per-device settings; chimes come from `newIncomingOrders` in `CounterProvider.tsx`.
- `tests/db-migrations.test.ts` checks names and order only; numbering already has gaps (0009, 0018, 0025), so 0028 needs nothing else.
- Existing tests: `tests/store-config.test.ts`, `tests/guest-orders.test.ts`, `tests/order-menu.test.ts`, `tests/counter-api.test.ts`, `tests/counter-realtime.test.ts`, `tests/counter-sounds.test.ts`, `tests/rate-limits.test.ts`.

The issue's claims held. One addition: a guest's "Minta bill" also moves an open session to `bill_requested`, the state Counter's own "minta bill" uses, so the table tile shows it.

## Principles that apply

`data-security.md` D1 (merchant and store scoping, two-merchant test), D2 (additive migration 0028); `code.md` C1, C3, C4, C5; `testing.md` T1, T3 (rejections, duplicates, bad input), T5, T6; `frontend.md` F2–F5.

## Units

1. **Schema and Studio toggles.** Migration `0028_table_service_requests.sql`: `store_channels.call_waiter_enabled` and `request_bill_enabled` (default false, dine in only by CHECK); table `table_service_requests` (merchant, store, table, optional session, `type` call_waiter/request_bill, `status` open/done, `request_count`, times, who resolved it), unique open request per table and type, and a `notify_counter_event('service')` trigger. `ChannelConfig` gains `callWaiter` / `requestBill`; `checkChannel` refuses them outside dine in at a table QR. Studio's dine-in card gets two switches. Tests: `tests/store-config.test.ts`.
2. **Guest requests (server).** `src/server/order/table-service.ts`: `requestTableService` (table from the entry cookie through `resolveEntry`, toggle on, rate limit per IP and per table, upsert into the open request, bill request marks the open session `bill_requested` under the `table:<id>` lock) and `getTableService` (toggles, open requests, and for open bill the table's current bill without customer details). Route `src/app/order/[tenantSlug]/table/route.ts` (GET, POST JSON). Tests: `tests/table-service.test.ts` (wrong merchant, unknown/rotated table, disabled toggle, rate limit, dedupe, bill view, two merchants).
3. **Counter (server).** `src/server/counter/service-requests.ts`: list open requests for the device's store; `service_request.resolve` command (`table.manage`), idempotent. Routes `GET service-requests`, `POST service-requests/:id/done`; live topic `service`. Tests in `tests/table-service.test.ts`: list, mark done, other store/merchant gets 404, NOTIFY on insert and resolve.
4. **Guest UI.** Table panel on the menu (table code, "Panggil pelayan", "Minta bill", "Lihat bill"), confirm sheet, pending state polled from the GET; bill page `/order/<merchant>/bill`. ID/EN copy in `src/lib/ordering/copy.ts`.
5. **Counter UI.** Strip of open requests under the top bar on every tab with "Selesai", a distinct "panggilan" sound with its own switch in Settings (`sounds.ts`), refresh on the `service` topic and polls. Tests: `tests/counter-sounds.test.ts`.
6. **Docs.** ADR-040, `docs/COUNTER_API.md`, manual test and screenshots under `/mnt/project-files/servana-gap/panggil-pelayan/`.

## Definition of Done

- [ ] Studio: dine-in card has "Panggil pelayan" and "Minta bill" switches, saved per store, refused for counter dine in.
- [ ] Order (table QR only): buttons appear only when switched on; each asks to confirm, then shows pending until staff mark it done.
- [ ] Server refuses: no table QR, rotated or other merchant's QR, toggle off, more than the per-table limit.
- [ ] A second request of the same type for the same table while one is open adds to it, not a new row.
- [ ] Guest at an open-bill store sees the table's rounds, charges, total, paid and outstanding.
- [ ] Counter: requests appear live with the table number and a distinct sound; "Selesai" marks them done; the list comes back after reload.
- [ ] Queries scope by merchant and store; tests with a second merchant.
- [ ] Tests named above exist and fail without the change.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`; `npx vitest run tests/table-service.test.ts tests/store-config.test.ts tests/counter-sounds.test.ts`; Playwright screenshots at 390px (guest panel, confirm, pending, bill) and desktop (Studio, Counter).

## Rollout

Migration 0028 is additive: new columns default to off, the new table is unused by the old version, and the old live server drops the unknown `service` topic. No env var. After merge, a merchant who wants the feature switches it on per store in Studio (owner decides for Nostro). Roll back by reverting the PR; the columns and table stay unused.

## Plan review

- Coherence: units 1–5 cover each acceptance line; unit 6 records the topic and protocol change.
- Feasibility: every unit extends an existing seam (store_channels form, entry cookie, rate_events, counter commands, live triggers).
- Rules: no payment state changes; the bill view is read-only and shows server totals in integer rupiah. Moving the session to `bill_requested` uses the same state transition Counter already has and is undone by the next round as today.
- Risk: touches `src/server/order` and `db/migrations`, so failure paths are tested (wrong merchant, rotated QR, toggle off, rate limit, duplicates, other store's request) and owner sign-off is needed.
- Change from review: the bill view leaves out customer names and phone numbers that `getTableSession` carries, since anyone at the table can open it.
