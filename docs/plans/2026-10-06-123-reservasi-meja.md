# Table reservations (#123)

## Problem

ESB's gap report lists table reservations as missing (P3): guests cannot book a table, and the cashier cannot see who is coming. The owner asked for three parts. In Studio a store switches reservations on and sets the slot interval, how long a booking holds its seats, capacity per slot or per table, the cancellation deadline and the hours bookings may start. Guests get a reservation page (date, time, party size, name, phone), a confirmation and a cancel link. Counter lists today's reservations, hears new ones at once and marks a guest arrived or no-show. Store staff and guests notice when it is done.

## Research

- **Store hours and time zones.** `src/server/stores/hours.ts` is pure: `HoursRange`, `hoursProblem` (the rule Studio's `HoursEditor` applies while typing), `localClock`, `rangesContain`. `store_hours` has a `channel` column referencing `channels(code)` (`0001_initial_schema.sql:186`), so reservation hours cannot be a channel row. Closures are `store_closures (store_id, closed_on)` (`0001:195`). `src/server/stores/availability.ts` combines them for ordering.
- **Pickup slots (PR #130, not merged).** `src/server/order/preorder.ts` on `origin/claude/project-thread-rb99m7-preorder` builds slots on a grid from local midnight, skips closure dates, keeps slots inside `rangesContain`, and turns a local date and minute into an instant with `zonedInstant` (two-pass offset). Placement recomputes the slots and accepts only one of them. Same approach here, with `zonedInstant` added to `hours.ts` (pure, no dependency on #130).
- **Rate limiter.** `src/server/limits.ts` `consumeRate` counts under an advisory lock per subject; kinds are a TypeScript union over a free-text `rate_events.kind` (`0006_rate_limits.sql`), so new kinds need no migration.
- **Counter live updates on main.** `0017_counter_live_events.sql` defines `notify_counter_event(topic)`; `src/server/counter/live.ts` forwards `{storeId, topic}` to that store's sockets, dropping topics `isLiveTopic` does not know (`src/lib/counter/live-protocol.ts`). `CounterProvider.tsx` debounces topics and re-reads. PR #119 (call waiter, not merged) adds a topic and a trigger the same way; this change follows it on main without depending on it.
- **Counter writes** are commands (`src/server/counter/commands.ts`, ADR-017) with an idempotency key, permission checks via `requirePermission`, and an event per command in `COUNTER_COMMAND_EVENTS` (`src/lib/telemetry/events.ts`).
- **Phones.** `normalizePhone` (`src/lib/contact.ts`) and `maskPhone` (`src/server/crm/contact.ts`).
- **Messaging seam.** `src/server/crm/messaging.ts` has `MessageSender`, `FakeMessageSender` and `configuredSender()` (fake only with `CRM_MESSAGE_SENDER=fake` outside production). The CRM queue (`crm_messages`) needs a CRM member and an approved template, which a reservation guest is not, so reservations call the sender directly and only when one is configured.
- **Tables** have `capacity` and `is_active` (`0001:202`), edited in Studio's QR page (`src/server/stores/tables.ts:160`).
- **Studio store sub-pages** follow `stores/[storeId]/devices/` (page + `actions.ts` with a `run` helper, `requireMerchant`, `hasPermission`, `getStore`, `lockStore`).
- Tests to extend: `tests/counter-live.test.ts`, `tests/telemetry.test.ts` (event docs), `tests/motion-tokens.test.ts`.

## Principles that apply

`data-security.md` D1 (merchant and store scope, two-merchant test), D2 (migration 0037, additive), D6 (phone never sent to the browser in full; token stored hashed). `testing.md` T1, T3 (refusals, duplicates, concurrency), T6. `code.md` C1, C4 (thin handlers, logic in `src/server/reservations`), C5 (reuse hours, limiter, phone, live topic). `frontend.md` F2–F5. ADR-046.

## Units

1. **Schema and ADR.** `db/migrations/0037_reservations.sql`: `store_reservation_settings`, `store_reservation_hours`, `reservations` (cancel token hash, frozen cancel deadline, idempotency key), trigger `notify_counter_event('reservations')`. ADR-046 and glossary rows. `npm run db:types`.
2. **Domain.** `src/server/reservations/`: `slots.ts` (pure: slot grid, peak guests over an interval, table pick), `settings.ts` (read, validate, save), `book.ts` (availability for the page and the booking, both from one function; booking under a lock on the store's settings row; cancel by token), `counter.ts` (today and the next days, mark arrived or no-show). Tests: `tests/reservation-slots.test.ts`, `tests/reservations.test.ts` (two merchants, concurrent bookings per slot and per table, token, deadline, replay, phone never returned).
3. **Studio.** `stores/[storeId]/reservations` page and actions; a link from the store page. Telemetry names.
4. **Guest.** `/order/<merchant>/reservation` (date, party, time, name, phone), `POST …/reservation` (JSON, rate-limited), `/order/<merchant>/reservation/<token>` (confirmation and cancel), `POST …/<token>/cancel`. ID/EN copy. A link on the menu when the store takes reservations.
5. **Counter.** `GET reservations`, `POST reservations/:id/mark` (`reservation.mark`, `table.manage`), live topic `reservations`, Reservasi tab with notice and chime for new and guest-cancelled bookings. `docs/COUNTER_API.md`.
6. **Messages.** After a booking commits, a WhatsApp confirmation through `configuredSender()` when one is configured (the fake in tests and development); nothing otherwise.

## Definition of Done

- [ ] Studio: a store switches reservations on with interval, duration, capacity per slot or per table, max party, how far ahead, cancellation deadline and reservation hours; refused for another merchant's store.
- [ ] Guest: page lists only bookable times, books, shows a confirmation with a cancel link, cancels before the deadline and is refused after it.
- [ ] Counter: today's list, live notice for new bookings, arrived and no-show.
- [ ] Server validates the slot, party size and capacity; concurrent bookings never exceed capacity; booking and cancel are rate-limited.
- [ ] The cancel token is random, stored only as a hash; the full phone never reaches a browser.
- [ ] Every query scoped by merchant and store, proved with two merchants.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`; `npm run build`; Playwright screenshots at 390 px (guest, Counter) and desktop (Studio) in `/mnt/project-files/servana-gap/reservasi/` with `manual-test.md`.

## Rollout

Migration 0037 is additive; reservations start switched off for every store. The previous app version ignores the new tables and drops the unknown live topic. No env var. Roll back by reverting the PR; the tables stay until a later migration drops them.

## Plan review

- Coherence: units 1–6 cover each Done line; messages are the only part without a real provider and are reported as such.
- Feasibility: the store settings row lock serialises bookings at one store, which is a few per minute at most; table assignment and the per-slot sum run under the same lock, so no exclusion constraint (and no `btree_gist`) is needed.
- Rules: the page's available times and the booking call the same function, so "available" cannot differ from what the server accepts. The cancel deadline is frozen on the reservation, so a later Studio change does not move a promise already made.
- Risk: touches `db/migrations` (owner sign-off). No money, payment or ESB path.
