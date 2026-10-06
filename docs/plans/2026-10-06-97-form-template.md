# Order forms per channel and custom order modes such as room service (#97)

## Problem

ESB lets a merchant define a "Custom Mode" with a "Form Template": Nostro's "Room Service Nostro Cafe" asks the guest for a room number and a bed number. Nostro's hospital store (RSPI Bintaro) needs the same, so the kitchen knows where to send the order. Servana Studio has no per-channel questions today, and Servana Order, Counter, printing and the ESB push carry no such answers. When this is done, a merchant builds a form in Studio, attaches it to a store's channel or to a custom mode such as "Room Service", the guest answers it at checkout, and the cashier, the kitchen ticket, the receipt and ESB all show the answers.

## Research

- Channels are global reference rows (`db/migrations/0001_initial_schema.sql:166`, codes seeded in `0002_reference_data.sql:3`). `orders.channel`, `store_dish_prices.channel`, `option_price_overrides.channel`, `store_payment_methods.channels`, charge rules, daily closing and the ESB `visitPurpose` all key on those codes. A merchant-made channel code would have to be priced, reported and mapped in each of them.
- `store_channels` (`0001:171`) holds per-store settings for a channel, keyed `(store_id, channel)`, without `merchant_id`. Studio edits only `dine_in` and `takeaway` (`src/server/stores/config.ts` `OWN_CHANNELS`, `saveStoreChannel`, behind `lockStore`, which checks merchant and store access).
- The guest's link decides store and channel (`src/server/order/menu.ts` `parseEntryRequest`, `resolveEntry`); the entry is kept in the `servana_entry` cookie (`src/app/order/[tenantSlug]/route.ts`) and resolved again at placement (`src/server/order/place.ts` `findEntry`). A table QR that stopped working is refused at placement rather than silently ordering without the table (`place.ts:472`).
- `placeGuestOrder` (`place.ts:712`) validates the body with `parseGuestOrderInput`, re-prices through `prepareGuestOrder`, then inserts `orders` in one transaction. Name, phone and notes are payload, not part of the idempotency signature (`src/lib/ordering/guest-order.ts` `cartSignature`).
- Counter reads orders through `getOrder` / `listOrders` (`src/server/counter/orders.ts:777`, `:907`); the sheet in `src/components/counter/OrdersScreen.tsx` does not show order-level details beyond channel and table.
- Kitchen tickets and receipts are JSON documents built in `src/server/counter/printing.ts` (`receiptDocument`, `kitchenTickets`) and laid out in `src/lib/printing/layout.ts` (`kitchenTicket`, `receipt`).
- The ESB payload is built from `loadSubmission` (`src/server/pos/jobs.ts:184`) by `toEsbOrder` (`src/server/pos/esb/adapter.ts`), whose field names are already marked as assumptions; there is no known ESB field for custom answers.
- Tests: `tests/guest-orders.test.ts` (placement against PostgreSQL), `tests/order-menu.test.ts` (entry parsing and menu), `tests/store-config.test.ts`, `tests/printing.test.ts`, `tests/esb-adapter.test.ts`, `tests/pos-jobs.test.ts`, `tests/counter-api.test.ts`.

Premise check: the issue says Studio has no per-channel custom fields; confirmed, nothing in `store_channels` or `orders` holds them.

## Principles that apply

`data-security.md` D1 (merchant scoping, two-merchant test), D2 (forward-only migration 0026, safe with the old app serving), D7 (ESB field is an assumption); `code.md` C1, C4, C6; `testing.md` T1, T3, T5, T6; `frontend.md` F2, F3, F4, F5; `CLAUDE.md` "Validate externally supplied data at every boundary".

## Decision (ADR-038)

A custom mode is a store-level **order mode** on top of a base channel (`dine_in` or `takeaway`), not a new channel code. It inherits the base channel's prices, availability, payment timing and minimum, and its orders keep `orders.channel` = the base channel, so pricing, reports and the ESB mapping keep working. A form template belongs to the merchant and is attached either to a store's built-in channel (`store_channels.form_template_id`) or to an order mode (`store_order_modes.form_template_id`). Answers are snapshotted on the order (`orders.form_answers`, label and value) together with `orders.order_mode_name`.

## Units

1. **Schema and form rules**: migration `0026_form_templates.sql` (`form_templates`, `store_order_modes`, `store_channels.form_template_id`, `orders.order_mode_id`, `order_mode_name`, `form_answers`), `npm run db:types`. `src/lib/ordering/forms.ts`: field types, `parseFormFields` (Studio input) and `checkFormAnswers` (guest answers to a snapshot). Tests: `tests/order-forms.test.ts` (missing required, wrong type, bad choice, too long, unknown field ignored, template limits).
2. **Studio service**: `src/server/stores/forms.ts`: list/save/delete templates (merchant-scoped, refused for store-limited staff), attach to a channel (through `saveStoreChannel`), create/update/delete order modes. Tests in `tests/order-forms.test.ts` (database part, two merchants: one merchant cannot attach or read the other's template).
3. **Guest entry and placement**: `?store=<code>&mode=<id>` entry (`menu.ts`), cookie `m:`; `loadOrderPage` sends the form per service mode and the mode name; `placeGuestOrder` reads `formAnswers`, validates against the template loaded from the database, refuses a mode link that no longer works, and saves the snapshot. Tests in `tests/guest-orders.test.ts` (answers saved, required missing refused, edited template does not rewrite history, disabled mode refused, other merchant's mode id not usable) and `tests/order-menu.test.ts` (parse/encode).
4. **Counter, printing, ESB**: `getOrder`/`listOrders` return `modeName` and `formAnswers`; kitchen ticket and receipt print them; `PosOrderSubmission` carries them and `toEsbOrder` folds them into `notes` (assumption comment). Tests in `tests/printing.test.ts` (ticket and receipt text), `tests/esb-adapter.test.ts` (notes mapping), `tests/pos-jobs.test.ts` or `tests/guest-orders.test.ts` (submission carries answers).
5. **UI**: Studio page `/admin/m/<merchant>/forms` (template editor: name, fields, type, options, required, order, help, placeholder), store page channel cards get a "Form tamu" select and a "Mode pesanan" section with link; guest checkout renders the fields (ID/EN chrome, merchant labels with optional English label), menu chip shows the mode name; Counter sheet shows a "Detail tamu" block. Manual test with Playwright screenshots at 390 px and desktop.

## Definition of Done

- [ ] Merchant creates, edits, reorders and deletes form templates in Studio; fields have label, type (text, number, single choice with options), required, help and placeholder.
- [ ] Merchant attaches a template to a store's dine in or takeaway channel, and creates an order mode ("Room Service") on a base channel with a template; Studio shows the mode's link.
- [ ] Guest checkout for that channel or mode shows the fields in ID/EN; the server validates required, type, choice membership and length when the order is created.
- [ ] Answers are stored as label + value on the order; editing the template later does not change stored orders.
- [ ] Counter order detail, kitchen ticket, receipt and ESB payload show the answers (ESB: folded into notes, marked as an assumption).
- [ ] Tests named in the units exist and fail without the change; merchant scoping tested with two merchants.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`; `npm run build`; Playwright screenshots (Studio editor desktop and 390 px, attaching to a channel, guest checkout with room/bed fields at 390 px, Counter detail, ticket text) in `/mnt/project-files/servana-gap/form-template/` with `manual-test.md`.

## Rollout

Migration 0026 is additive (new tables, nullable columns); the previous app version ignores them. No env var. No template exists after deploy, so nothing changes for guests until a merchant builds one. Manual step after merge: Nostro's owner creates the "Room Service" form (Nomor kamar, Nomor bed) and mode for RSPI Bintaro in Studio and prints its link. Roll back as ADR-031 says: migration 0026 stays applied and its file stays in the tree (never deploy a tree without it), and a new commit on `main` reverts the code that uses it; the new tables and columns then sit unused.

## Plan review

- Coherence: units 1–5 cover each acceptance line; the decision keeps channel codes untouched, so no pricing or report code changes.
- Feasibility: placement already re-resolves the entry from the cookie, so the mode is decided by the link, never the body; answers are validated against the template read in the same request.
- Rules: no money change; answers are external input, validated server-side with limits; the snapshot keeps history; the ESB push keeps its idempotency key (order id). Change from first draft: a mode link that stopped working is refused at placement (like a rotated table QR) instead of falling back to the plain link, which would drop the room number.
- Risk: touches `src/server/order`, `src/server/pos`, `db/migrations`. Failure-path tests: missing/invalid answers, disabled mode, cross-merchant template and mode ids.
- Answers travel as payload like name and phone: a guest who edits the room number after a send whose reply was lost gets the first order back. Accepted for the same reason as the name (no second kitchen ticket for one cart).
