# Servana Counter API v1

The Android cashier app (Servana Counter) uses this API. Decisions behind it are in ADR-014, ADR-017 and ADR-022; terms follow `GLOSSARY.md`. Code: `src/server/counter`, mounted at `/api/counter/v1` by `src/app/api/counter/v1/[...path]/route.ts`. Tests: `tests/counter-api.test.ts`.

## Conventions

- JSON in and out. A success is `{ "data": ... }`. A failure is `{ "error": { "code", "message", "details" } }`; `message` is Indonesian and can be shown to the cashier.
- Money is integer rupiah. Stock quantities are decimal strings with up to three decimals (`"2.500"`).
- Times are ISO 8601 with an offset. The server works out the business date from the store's timezone and `business_day_cutoff`.
- Ids of everything the device creates are UUIDs the device generates.

| Header | When |
| --- | --- |
| `X-Device-Token` | Every call except `POST devices/pair`. |
| `Authorization: Bearer <session token>` | Every call except `devices/pair` and `auth/login`. |
| `Idempotency-Key: <uuid>` | Every write. It is the command id: sending the same key again returns the first answer with `Idempotent-Replayed: true` and changes nothing. Using it for a different kind of write is a `conflict`. |

| Error code | HTTP | Meaning |
| --- | --- | --- |
| `invalid_input` | 400 | A field is missing or malformed; `details.field` names it. |
| `unauthorized` | 401 | Unknown or disabled device, wrong password, expired session. |
| `forbidden` | 403 | The cashier lacks the permission in `details.permission`. |
| `not_found` | 404 | Not found at this store (other merchants' data answers the same). |
| `conflict` | 409 | Id or order number already used. |
| `invalid_state` | 409 | Not possible now, e.g. `details.reason` `no_open_shift`, `shift_closed`, `shift_open`, `has_payments`, `unpaid`, `open_shifts`, `test_order`. |
| `price_changed` | 409 | `expectedGrandTotal` differs; `details.totals` has the new totals. |
| `unavailable` | 409 | A dish or option is off or out of stock. |
| `unprocessable` | 422 | Against a business rule (customization rules, overpayment, gateway-only method). |
| `rate_limited` | 429 | Too many pairing attempts from one network. Wait and try again. |

## Setting up a device

1. Register the device for a store: `npm run counter:register-device -- --merchant <slug> --store <code> --code POS-01 --name "Kasir depan"` prints a pairing code valid for 24 hours. Servana Studio will get a page for this.
2. `POST devices/pair` `{ pairingCode, appVersion? }` returns `{ deviceToken, device }`. Keep the token in encrypted storage; it is shown once. `--reset` on the script issues a new code and cuts off the old token and its sessions. The pairing code is kept readable (not hashed) on purpose, so Studio can show it again to staff with `device.manage` until the tablet pairs. It is single-use, expires after 24 hours, and `devices/pair` allows 10 attempts per network address per 15 minutes, which keeps guessing an 8-character code out of reach. A stolen or lost tablet is cut off with re-pairing, which clears its token.
3. `POST auth/login` `{ email, password }` returns `{ sessionToken, expiresAt, cashier }` (18 hours). Several cashiers can hold sessions on one device; the app switches between them. `POST auth/logout` ends the current one.

## Endpoints

Reads:

| Method and path | Returns |
| --- | --- |
| `GET me` | Device, store, merchant, brand (name, logos, palette, display font, social links; ADR-023), cashier and permissions. |
| `GET sync/pull?cursor=` | Offline snapshot: store config, brand, channels, full menu with price and availability per channel, customizations at every level, charge rules and rounding per channel, payment methods, printers and routes, tables, current shift. With the cursor from the last pull and nothing changed, only `{ unchanged: true, cursor, shift, tables, cashier }`. |
| `GET sync/rejects` | Offline commands the server refused and nobody resolved yet. |
| `GET orders?scope=open\|today\|scheduled&date=` | Open orders (any earlier day included), one business day, or scheduled takeaway orders still to be picked up, soonest pickup first (ADR-043). Rows and `GET orders/:id` carry `scheduledAt`; the order also has `kitchenHeldUntil` while its kitchen ticket and POS push wait, and `kitchenAwaitsPayment` (true while a guest order paid at the counter waits for its payment before the kitchen, stock and the POS get it; the payment that settles it releases it, #442) with `stockShort`, the names of its dishes the store's stock no longer covers while it waits, for a warning on the pay sheet that never blocks the payment. Each row has `modeName` when the guest ordered through a store order mode such as room service (ADR-038). Rows and the order carry `nothingDue`: true for an Rp0 order nothing was or will be taken for (still owed at the till or on a table bill, or a bill closed at Rp0). Counter asks for no payment on it and tags it "Tidak perlu bayar"; the guest's page and checkout read the same rule (#534). Rows and the order carry `isTest`: a test order from Studio's "Coba" (ADR-058), shown as UJI; it takes no payment (`payment.create` answers `invalid_state`), no void, cancel, discount or manager approval (`invalid_state`, `details.reason` `test_order`), and is gone from the list once its 24 hours are up. |
| `GET orders/:id` | Order with items, customizations, charges, discounts, payments, `paidTotal` and `outstanding`, plus `modeName` and `formAnswers` (`[{ label, value }]`, the guest's answers to the order form as saved on the order, ADR-038). `customerPhoneMasked` is the order's number, masked, or null: paying from Pesanan offers the receipt to it (`order.send_receipt` with `orderPhone`, #606) without the till holding the full number. Each payment has `kept` (its amount less every refund on it not marked failed) and `orderId` (null for a bill payment). On an order of a table bill, `payments` are the bill's too; `paidTotal` stays the order's own. `keptTotal` is what the payments keep and `owedTotal` what the order, or its bill, owes now: a void or cancel gives back the difference (#158). `serverNow` is the server's time of the read, and each top-level item has `pinFree`: `{ until }` while voiding it, or cancelling its order, needs no PIN on either count of ADR-057: the kitchen does not have it yet (the 2-minute window on the server's clock, `until` null while a scheduled order, or a guest order paid at the counter, is held (#442)) and no money would go back (`pinFree` is null as soon as the order's or its bill's payments keep anything, since a refund always needs a manager's PIN). Otherwise null. The app counts `until - serverNow` down from when the answer arrived (#363). |
| `GET payment-methods` | Cash and EDC methods the store takes at the counter. |
| `GET customers/lookup?phone=`, `GET orders/:id/member` | The guest at the till: a masked lookup, and with a proof their points and vouchers (see "The guest at the till"). |
| `GET payments/:id` | A counter QRIS payment: checks it with Midtrans when it is still waiting, then returns `{ payment, order, tableSession }` like a payment command; `payment.qrString` is set only while the code can still be paid (#154). |
| `GET tables` | Tables with their open bill, if any. |
| `GET table-sessions/:id` | A table's bill with its orders and payments. |
| `GET reservations` | `{ enabled, date, today, upcoming }`: today's reservations in every state, and the next 7 days' still booked, by time. The guest's phone is masked (ADR-046). |
| `GET service-requests` | Guests' open requests from their tables (`call_waiter`, `request_bill`), oldest first, with the table and `requestCount` (ADR-040). |
| `GET shifts/current`, `GET shifts/:id` | Shift report with expected cash, payments per method and order totals. |
| `GET kitchen/items?status=queued,preparing` | Items the kitchen still has to finish, oldest first. |
| `GET stock`, `GET stock/:dishId/movements` | Stock on hand per tracked dish, and its movements. |
| `GET print-jobs` | Jobs for printers this device drives that are not finished: `queued`, `printing`, `failed`, `uncertain`. |
| `GET store-config`, `GET printers` | Store settings and printers. |
| `GET pickup-slots` | Takeaway pickup slots the store offers now (ADR-043): `{ enabled, timeZone, slots: [{ at, date, time }] }`; `slots` is empty when pre-order is off. `at` is what `order.create` takes as `scheduledFor`. |
| `GET reports/day?date=` | The day's report as it would be if closed now; nothing is saved. Needs `report.read`. |
| `GET day-closings/:date` | The current closed report for a date, or `null`. |

Writes (each is a command; the command type is what a sync push uses):

| Method and path | Command | Body | Permission |
| --- | --- | --- | --- |
| `POST shifts` | `shift.open` | `{ id, openingCash, note? }` | `shift.manage` |
| `POST shifts/:id/close` | `shift.close` | `{ countedCash, note?, print? }` | `shift.manage`. The answer's `shift.releasedVoucherHolds` counts the orders left open whose member voucher went back to the guest (ADR-077); say "N pesanan masih terbuka, vouchernya dikembalikan ke pelanggan." |
| `POST cash-movements` | `cash_movement.create` | `{ id, type: cash_in\|cash_out, amount, reason, shiftId? }` | `shift.manage` |
| `POST orders` | `order.create` | see below | `order.create` (+ `order.discount` with discounts, + `order.open_price` with an open-price dish) |
| `POST orders/:id/void` | `order.void_items` | `{ itemIds? \| lines?: [{ itemId, qty, wasted? }], reason, wasted?, approvalId? }` (top-level items; `qty` below the line's voids part of it; `wasted`, per line or for the body, is optional and defaults to `false`) | `order.create` for items the kitchen does not have yet; once it has them (ticket out, item or order moved on from the queue, or 2 minutes after the order, or after its release for a scheduled order, on one clock: the server's for an order placed online, the tablet's own from order to void for an offline order voided offline on the same tablet within 2 minutes of its sync, and always past for an online void of an offline order, #301) `order.void` or a manager's approval |
| `POST orders/:id/discounts` | `order.discount` | `{ id, amount \| percent, reason, name?, approvalId? }` | `order.discount` or a manager's approval; above the store's limit (default 20% of the subtotal, counting every manual discount on the order) a manager's approval even with `order.discount`, except offline. On a new order (`POST orders` with `discounts`) the same limit applies: the answer is `403` `approval_required` with `limitPercent`; ask `POST approvals` with `newOrder: true` and the order's `id`, then send the same order with `approvalId` (ADR-070). One approval covers one discount, so an over-limit order with several is `422` `one_discount_per_approval`: send it with one, then add the next on the order |
| `DELETE orders/:id/discounts/:discountId` | `order.remove_discount` | none | `order.discount`, or `order.create` for the cashier whose manager approval the discount carries, or who used the member voucher; anyone else gets `403` with `details.reason` `manager_required` and a message naming who can. A member voucher used at the till (`discounts[].memberVoucher`) is removed only before any payment and goes back to the guest; each removal is written to the audit log; a guest's own voucher is `409` `member_voucher_locked` (ADR-077) |
| `POST orders/:id/member-voucher` | `order.member_voucher` | `{ code }`; online only | `order.create` and a live proof for the order (see "The guest at the till") |
| `POST orders/:id/member-reward` | `order.member_reward` | `{ id, programId }` (`id`: the purchase's key); online only | `order.create` and a live proof for the order |
| `POST orders/:id/receipt` | `order.send_receipt` | `{ phone }`, or `{ orderPhone: true }` for the number already on the order (#606) | `order.create`. Online only. "Kirim struk ke WA" on the Lunas screen (#402): the number goes onto the order for points (as `customerPhone` at order time) and, when the snapshot's `whatsappReceipt.available` is true, a WhatsApp receipt with a link to its own page (`/order/{slug}/struk/{token}`) is queued once per order and number. Answers `{ orderId, phone, receipt }` (with `orderPhone`, `phone` is masked: the till never gets a number it did not type; neither on the order is `400 invalid_input`) with `receipt`:<br>• `queued`: the WhatsApp message is in CRM's queue now (the order is applied to CRM in the command); show "Struk masuk antrean ke …", never "dikirim". A struk the sender gave up on is put back in the queue (the same message, receipt row and link, attempts reset), and one CRM held back is tried again; either answers `queued` when it is in the queue.<br>• `already_sent`: this number's struk is queued, being sent, sent, delivered or read, for example a web order's after payment; nothing more is sent.<br>• `unavailable`, with two meanings: WhatsApp not connected (snapshot `whatsappReceipt.available` false; show "Struk WA belum aktif"), or connected but CRM will not message this guest (erased, inactive or opted out; show "Struk tidak bisa dikirim ke nomor ini").<br>• `table_bill`: the order is on a table's bill, which gets no struk until a bill receipt page exists (#598); show "Struk untuk pesanan di bill meja belum tersedia".<br>• `failed`: the server could not make the struk now (a CRM error, reported to Sentry); show "Struk belum bisa dikirim, coba lagi" and send again with a new idempotency key.<br>In every case the number is saved on the order. Refused (`invalid_state`, with nothing written), by `details.reason`: `test_order`; `not_paid` (a struk is proof of payment, #595; a partly refunded order still counts as paid); `refunded` (refunded in full); `cancelled` (cancelled, even if paid); `expired` (expired, even if paid). A failed struk CRM would no longer send (its guest erased since, its template no longer approved) is asked again from the start like a held-back one, and answers `unavailable` while the reason stays. Show the error's message. The full table of states and answers is ADR-071's amendment in DECISIONS.md. |
| `POST orders/:id/cancel` | `order.cancel` | `{ reason, wasted?, lines?: [{ itemId, wasted }], approvalId? }` (`wasted` per line in `lines`, else the body's, else `false`) | `order.create` if the kitchen has nothing; otherwise `order.void` or a manager's approval, as for a void (#363). The answer is the order plus `refundsGiven`, the refunds this cancel made; the order's `refunds` lists every refund on it, so the "kembalikan" notice reads `refundsGiven` (#426) |
| `DELETE orders/:id` | `order.delete_test` | none; online only; test orders only (`invalid_state` for any other order) | `order.cancel` |
| `POST orders/:id/print-kitchen` | `print.kitchen` | `{ reprint? }` | A reprint of a guest order still waiting for its counter payment (`kitchenAwaitsPayment`) is `409 invalid_state` with `details.reason: "awaits_payment"`: it reaches the kitchen once paid (#442, #523), and the order sheet hides the button meanwhile. A reprint of a cancelled or expired order is `409 invalid_state` with `details.reason: "closed"`, checked first (#534) |
| `POST payments` | `payment.create` | `{ id, orderId \| tableSessionId, method, amount, tendered?, referenceNo?, edcTerminalId?, cardLast4?, confirmDuplicateReference?, printReceipt?, shiftId? }` | `payment.take` |
| `POST table-sessions` | `table_session.open` | `{ id, tableId, guestCount? }` | `table.manage` |
| `POST table-sessions/:id/move` | `table_session.move` | `{ toTableId }` | `table.manage` |
| `POST table-sessions/:id/bill` | `table_session.request_bill` | `{ print? }` | `table.manage` |
| `POST table-sessions/:id/close` | `table_session.close` | `{ reason? }` | `table.manage`. A paid bill closes; a bill with no live order is cancelled; a bill that owes nothing (only Rp0 rounds, or comped to Rp0) is settled, its orders paid and sent to the POS, then closed, which also needs `payment.take` (403 `forbidden` with `details.permission: "payment.take"` otherwise, #556); a bill that owes money answers 409 `unpaid`. |
| `POST reservations/:id/mark` | `reservation.mark` | `{ outcome: "arrived" \| "no_show" }`; online only; no-show only after the start time | `table.manage` |
| `POST service-requests/:id/done` | `service_request.resolve` | none; online only | `table.manage` |
| `POST kitchen/items/status` | `kitchen.update` | `{ itemIds, status: preparing\|ready\|served }` | `order.kitchen` |
| `POST stock/movements` | `stock.movement` | `{ id, dishId, type: stock_in\|stock_out\|waste\|adjustment, qty, reason?, unitCost? }` | `stock.manage` |
| `POST stock/counts` | `stock.count` | `{ id, dishId, countedQty, reason? }` | `stock.manage` |
| `PATCH stock/:dishId` | `stock.settings` | `{ lowStockAt?, autoSoldOut? }` | `stock.manage` |
| `POST print-jobs` | `print.document` | `{ kind: receipt\|bill\|table_qr\|shift_report\|table_checker, orderId?, tableSessionId?, tableId?, shiftId?, printerId?, reprint? }` | `table.manage` for `table_qr` |
| `POST print-jobs/:id/claim` | `print.claim` | none | |
| `PATCH print-jobs/:id` | `print.status` | `{ attempt, outcome: printed\|failed\|uncertain, errorCode?, error? }` | |
| `POST print-jobs/:id/resolve` | `print.resolve` | `{ outcome: printed\|reprint\|cancel\|move, printerId? }` | |
| `PATCH store-config` | `store.update` | `{ isPaused?, pausedUntil?, receiptFooter? }` | `store.write` |
| `POST dishes/:id/availability` | `dish.availability` | `{ isAvailable, channels? }`; answers `printJobs` (see Printing) | `menu.availability` |
| `PUT printers/:id` | `printer.save` | `{ name, role: receipt\|kitchen\|receipt_kitchen\|label, driver, connection, address?, paperWidthMm: 58\|80, copies, isActive, onThisDevice, opensDrawer? }` | `store.write` |
| `PUT printers/:id/routes` | `printer.routes` | `{ categoryIds, dishIds }`, on `kitchen` and `receipt_kitchen` printers | `store.write` |
| `POST day-closings` | `day.close` | `{ businessDate?, note?, allowOpenShifts? }` | `report.close_day`. The report adds `releasedVoucherHolds`, as for a shift close. |

### The guest at the till

Counter finds the guest by number and, once the guest proves the number, uses their voucher or reward on the order (#403, ADR-077). The snapshot's `memberLookup` (`{ available, codeAvailable, mode }`, `mode` `points` or `stamps` for the panel's words) says whether the points programme is on and whether a WhatsApp code can be sent; without codes only the member QR proves the number. Lookup and proof are routes, not commands, so a wrong code is counted even though the answer is a refusal; none of them can be queued offline.

- `GET customers/lookup?phone=` answers `{ state: "off" }`, `{ state: "new", phone }` or `{ state: "member", phone, name, tier, mode }`, with the number and name masked and `tier` null in stamp mode. An erased guest and another merchant's member read `new`. `429` after 60 lookups from the device in 15 minutes.
- `POST orders/:id/member/code` with `{ phone }` sends the guest's WhatsApp code, valid 10 minutes, in its own message ("Kode {brand} kamu: … Sebutkan kode ini ke kasir {cabang} …"), and answers `{ state: "code_sent", phone, expiresAt }` (masked). Only a member gets one: a number with no member or an erased guest's is `422 unprocessable` `no_member`, nothing sent. Refused `409 unavailable` with `details.reason` `verification_unavailable` (no WhatsApp: use the QR), `send_failed` or `program_inactive`; `429` after 3 codes to a number (the guest page's limit) or 20 from the device in 15 minutes.
- `POST orders/:id/member/verify` with `{ phone, code }` or `{ memberToken }` (the `svm_…` text of the QR in "Poin saya", which a scanner types; it works once and lasts 90 seconds) answers the member view below. Refused `422 unprocessable` with `details.reason`: `code_wrong` (and `attemptsLeft`), `code_expired`, `code_too_many`, `code_no_code`, or `qr_invalid`. `409 invalid_state` with `one_voucher` when another guest's member voucher is on the order. A member erased between the code and its check answers `{ verified: true, phone, member: null }`: the order collects on the number and has nothing to use.
- `GET orders/:id/member` answers `{ verified: false, phone, applied }` without a live proof (the order's number masked or null, and the member voucher on it, so paying from Pesanan shows them), else `{ verified: true, phone, expiresAt, member: { name, mode, points, tier, stampCard, vouchers, rewards }, applied }`: masked name and number, the vouchers usable at this store, the rewards with `affordable`, and `applied`, the member voucher already on the order (`removable` when it was used at the till and the order is not over and has no payment, as `DELETE` decides). Each voucher and reward has `usable` and `why`: whether this order can take it now and, if not, why in the cashier's words; turn its button off and show `why`. Never the full number, the history or the ledger.
- The proof is for this order only and lasts 10 minutes (`expiresAt`). The proven number becomes the order's number.
- `order.member_voucher` and `order.member_reward` refuse without a live proof (`403` `verification_required`: prove again), with the guest erased since (`404` `member_gone`), with a member voucher already on the order (`409` `one_voucher`) or a bill promo (`409` `bill_promo`), on an order that cannot change (`assertChangeable`: paid in part, being paid online, cancelled, test), and with the reason a voucher or reward does not fit (`422`, e.g. expired, used, min spend, store), worded for the cashier. The hold lasts until the store's payment timeout plus a business day, and is given back when the order's shift or day is closed with the order still open; the discount stays, and a payment after that settles as in ADR-062. A reward whose voucher the order cannot use spends no points. They answer the order like `order.discount` (the reward adds `pointsSpent`). No manager PIN.
- A test order is refused everywhere with `invalid_state` `test_order`; another store's order is `404`.

### Manager approval

A cashier without `order.void` (for a void or a cancel after the kitchen) or `order.discount` gets `403` with `details.reason` `approval_required` (or `no_manager_pin` when no manager of the store has a PIN, or `offline` for a synced command). The app then asks a manager for their PIN (ADR-057):

- `GET approvers?action=void|cancel|discount` lists who can approve at this store: `[{ membershipId, name, roleName, lockedUntil }]`.
- `POST approvals` with `{ action, orderId, newOrder?, subtotal?, managerId, pin, reason, itemIds? | lines? (void: whole items, or `[{ itemId, qty }]`), amount? | percent? (discount) }` answers `{ approvalId, expiresAt, approvedBy }`. `newOrder: true` (discount only, ADR-070) approves a discount for the order the app is about to send: `orderId` is the id the app made for it, and `subtotal` (required with it) is the cart subtotal shown to the manager. `POST orders` spends it only for the same subtotal (see the command below). It is refused `409` `conflict` when an order already has that id, `400` for another action, and `403` with `permission: "order.discount"` for a cashier who may not discount a new order at all; `POST orders` then carries `approvalId` and spends it. Not a command and never queued offline: every attempt is recorded and counted, right or wrong. Refusals are `403` with `details.reason` `wrong_pin` (and `left`), `locked` (and `lockedUntil`), `no_pin` or `not_allowed`, and `429` `rate_limited` after 20 tries on the device in 15 minutes.
- A void approval names `lines` (`[{ itemId, qty }]`) or whole `itemIds`; the command must void exactly those quantities.
- The command then carries `approvalId`. It is used once, within 5 minutes, by the same cashier on the same device, for exactly the items, amount or percent it was given for; otherwise `403` with `approval_invalid`, `approval_used`, `approval_expired` or `approval_mismatch`. For a new order's approval, `POST orders` first checks `expectedGrandTotal`, so a price that moved since the PIN answers `409` `price_changed` (reprice the cart, then send again; #401); then any other subtotal than the one the manager was shown answers `403` `approval_basket_changed`, "Isi pesanan berubah. Minta PIN lagi." An approval for this order and cashier but another action (a void's, sent with a cancel) is `approval_invalid` with "Izin manajer ini untuk tindakan lain. Minta lagi."

### Void events

Each void is one event: a whole line, or part of it ("1 dari 3"), which splits the voided quantity off as its own voided item with its customizations. After the kitchen ticket the app asks whether the food was made and sends `wasted`: `true` ("Sudah dibuat / bahan terbuang") keeps stock and ingredients out and records them as waste; `false` gives them back. `wasted` is optional and defaults to `false`, so a body without it (an app from before #158) gives the food back, as it always did. Before the ticket everything comes back. The answer is per line: one dish of a cancel can be made while another is still queued, so `lines[].wasted` wins over the body's `wasted`, which covers the lines without one. A line with no answer either way comes back (`false`), and its void event is stored with `answer_defaulted = true` (0060), so a defaulted "not made" stays distinguishable from an answered one. Before the ticket `answer_defaulted` is always false: there is no question to answer. A dish promo on the line (ADR-044) is cut by the voided units' share, so a Rp30.000 promo on 3 plates is Rp20.000 after one plate is voided; voiding the whole line removes it. Each order item says `sentToKitchen`, so the app knows when to ask.

### Void and cancel after payment

A void or cancel of a paid order, or of an order on a paid bill, gives back what the order (or bill) then holds above what it owes, from the newest payment first (ADR-057). It always needs a manager's approval, from holders of the permission too: without one the answer is `403` `approval_required` with `details.refund: true` and the message "Pengembalian uang perlu PIN manajer." Offline it is refused ("Internet putus. Pengembalian uang hanya bisa saat online."). Cash goes back from the drawer of the shift open on the device, and is refused with `422` when the drawer holds less. EDC and QRIS refunds wait in Studio "Refund menunggu". `order.void_items` answers `refunds: [{ id, paymentId, amount, status: "succeeded" | "pending", cash }]`. The order view carries `refunds` (`{ id, paymentId, method, amount, status, reason, createdAt }`) and `refundTotal`, and its `paymentStatus` becomes `partially_refunded` or `refunded`; on a bill only the order changed, the other orders keep `paid`. The shift summary has `cashRefunds` and `cashRefundCount`, and `expectedCash` is net of them. Each `payments[]` row keeps `amount` gross (what the shift's payments took, a later-cancelled order's included) and adds `refunded`, what went back on those payments since (`succeeded` refunds, money that left; `refunds_payment`, 0069; a cash refund given from a later shift's drawer is that shift's, in its `cashRefunds`, and not on this row), and `refundPending`, what still waits in Studio "Refund menunggu" (EDC, QRIS), shown as "menunggu dikembalikan" and never taken off "bersih"; `salesTotal` is net (cancelled orders left out, each order at its total after voids). The day report reads refunds the same way (0071, ADR-057): `refundTotal` and each method's `refundAmount` carry a cash refund on the business date of the shift whose drawer gave it, and a refund without a shift (EDC, QRIS) on the date of its payment; a refund on a cancelled order is left out, as its payment is. Counter labels them "Tunai diterima", "<method> dikembalikan", "<method> bersih" and "Penjualan bersih", and the printed shift report carries the "Uang dikembalikan" row (QA round 1). A cancelled order keeps the totals it had before the cancel (also when its last item is voided) and reads `outstanding: 0`; the app shows "Total semula" and "Total setelah batal Rp0". A receipt document of a cancelled order carries `cancelled: true` and `refunds: [{ method, amount, pending }]`. A discount on a paid order is still `409` `has_payments`.

### Creating an order

```json
{
  "id": "uuid",
  "channel": "dine_in",
  "tableSessionId": "uuid, dine in on a table's bill only",
  "guestCount": 3,
  "customerName": "Sari",
  "customerPhone": "0812 3456 7890",
  "notes": "text",
  "items": [
    {
      "id": "uuid",
      "dishId": "uuid",
      "qty": 2,
      "note": "text",
      "options": [
        { "id": "uuid", "optionId": "uuid", "qty": 1, "options": [ { "id": "uuid", "optionId": "uuid", "qty": 1 } ] }
      ]
    }
  ],
  "discounts": [{ "id": "uuid", "percent": "10", "reason": "Pelanggan tetap" }],
  "expectedGrandTotal": 129800,
  "printKitchen": true
}
```

`customerPhone` is optional. It is stored in E.164 (`+6281234567890`), and CRM credits the order's points to the member with that number. A value that is not a phone number is `invalid_input`. An option's `qty` is per unit of the line above it. The answer is `{ order, printJobs, unroutedItemIds }`: the kitchen tickets were already routed and queued (turn off with `printKitchen: false`). An order needs an open shift on the device. `shiftId` is optional online; when sent it must be the shift open on the device (`shift_closed` otherwise).

An open-price dish (the snapshot's dish has `openPrice: { min, max }`) needs `unitPrice` on its item: the whole-rupiah price the cashier typed for one unit. Online it must lie within the range (`unprocessable` otherwise, with `min`, `max` and `unitPrice` in `details`), and the cashier needs `order.open_price`. Offline (sync) the price must still be a whole rupiah and the cashier still needs the permission, but a price outside the range is kept as charged, because the sale already happened: the order item keeps the range (`openPrice` on the item, `outsideOpenPrice: true`), Counter's order screen marks the line for the manager, and a `settings_audit_log` row (`table_name` `orders`, `changed_via` `system`, `new_value.reason` `open_price_out_of_range`) lists the lines. That price is the line's price in the totals, on the receipt and in the POS order push. The ESB menu push does not carry the range: ESB's field for it is not known and the menu payload has no free-text field, so the dish goes with its base price (ASSUMPTION in `toEsbMenu`). A fixed-price dish ignores `unitPrice` online. Servana Order never shows or accepts an open-price dish. The snapshot's `buttonColor` is the dish's tile colour (`#rrggbb` or null); the app picks white or near-black text for it (`src/lib/counter/button-color.ts`).

`scheduledFor` (optional, ISO 8601 with zone) makes a takeaway order a scheduled pickup (ADR-043). It must equal one of the slots from `GET pickup-slots` at the time of the call; the order then keeps the business date it was taken on, and its kitchen tickets and POS push wait until the store's kitchen lead before pickup (`printJobs` comes back empty). A time that is no longer offered is `unprocessable` with `details.reason = slot_gone`; a time on dine in, or when the store's pre-order is off, is `unprocessable` with `not_offered`. Both carry `details.slots`, the slots open now. It is `invalid_input` with a table session and offline, where slots cannot be checked.

### Payments and split bill

A payment is cash (`cash_at_counter`, shown as "Tunai"; `tendered` optional, change is returned) or an EDC card (`edc_debit`, `edc_credit`, `referenceNo` required). When the store lists its EDC machines in Studio (snapshot `edcTerminals`, `[{ id, bank, name }]`), a card payment also needs `edcTerminalId`, one of those machines (`invalid_input` with `details.reason` `edc_terminal_required`; `unprocessable` with `edc_terminal_unknown` for a machine of another store, `edc_terminal_inactive` for one switched off). Online the approval code is 4 to 8 letters or digits (stored upper case) and `cardLast4`, when sent, is 4 digits. The same code on the same machine in the store on the same business day (the shift's) is refused with `invalid_state` and `details.reason` `edc_reference_used`; send the payment again with a new idempotency key and `confirmDuplicateReference: true` once the cashier has checked the slip. Offline replays keep a machine switched off since, and a card payment without one, and skip the code checks (ADR-055). Changes to EDC machines and payment methods arrive on the `config` live topic; reload the snapshot. The shift report and the day report carry `edcTerminals`: `[{ terminalId, bank, name, count, amount }]` (the day report adds `refundAmount`), with `terminalId: null` for card payments taken without a machine. Several payments can go against one order or one table's bill until they add up to its total; an amount above what is left is refused. When the last one lands, the order (or every order on the bill) becomes `paid`, and an order whose items were all served becomes `completed`. A Rp0 order outside a table's bill owes nothing, so it becomes `completed` as soon as its items are all served, with no payment (#439). Counter QRIS (online only): `POST payments/qris` with `{ id, orderId | tableSessionId, amount, shiftId? }` creates one QRIS code through the payment provider for that amount and returns the same answer with `payment.qrString` and `payment.expiresAt` (15 minutes). `id` is the payment's id and the idempotency key: the same id returns the same code, and Midtrans is never charged twice; the same id for another bill or amount is `conflict` with `payment_id_reused`. The snapshot's `counterQris.available` says whether the merchant's Midtrans account takes QRIS; if not, `unprocessable` with `qris_unavailable`. Midtrans not answering is `unavailable` with `qris_retry` (send the same id again); Midtrans refusing is `unprocessable` with `qris_charge_failed`. Poll `GET payments/:id` every 3 seconds while the code shows; `POST payments/:id/cancel` cancels the code at Midtrans and then locally, unless Midtrans says it was already paid. The payment becomes `paid` only from an authenticated Midtrans notification or a server status check, after the amount and transaction id match; never from the app. While a counter QRIS code is open on a bill, other payments on that bill are refused with `invalid_state` and `counter_qris_open`. A QRIS paid after its bill was settled another way is kept and flagged for refund. The store's range for QRIS (Studio min/max) applies as for cash and card (`unprocessable` with `min` or `max`); the snapshot carries it as `counterQris.minAmount` and `counterQris.maxAmount` so the app can warn before it asks for a code. A QRIS that clears the bill queues the receipt (the bill, for a table) on the receipt printer of the device that made the code, with the same takeaway rule as `printReceipt`; `GET payments/:id` on a paid code then answers `printError` (why nothing printed) and `printSkipped` as a cash payment does; within 5 seconds of settlement, with a receipt printer in place but no job yet, it answers `printPending: true` instead (not known yet, neither sent nor failed) with `printPendingUntil` (ISO, settlement plus 5 seconds), and a missing job is reported as `printError` only after that moment, so read it again just after `printPendingUntil`. An order counts in exactly one shift's `orderCount` and `salesTotal`: the shift that took it, or, for an order without a shift (a guest's QR order paid at the till), the shift that took its first payment at the till. For a table's bill, every order on the bill counts in the shift that took the bill's first payment at the till. Any other shift that takes money for it counts only the payment (its cash or card totals), so the shifts' sales add up to the orders' totals (#154). The shift summary breaks `salesTotal` down as the day report does (#451): `grossSales` (subtotals), `discountTotal`, `chargeTotal` and `roundingTotal`, with `grossSales - discountTotal + chargeTotal + roundingTotal = salesTotal`. Counter and the printed shift report show them in the day sheet's order: Penjualan kotor, Diskon, Pajak & biaya, Pembulatan, Penjualan bersih; a zero line is left out. The shift report's `otherShiftPayments` (`{ count, amount }`, already inside `payments`) is the money a shift took for orders that count in another one.

### Printing

ADR-022 has the reasons, `src/lib/printing` the code the app uses, and `docs/COUNTER_PRINTING.md` how each printer SDK maps onto this contract.

`printReceipt` on a payment, and `print` on a bill request or a shift close, add `{ printJob, printError }` to the answer. When the device has no printer for the document, the payment, bill or shift is still recorded: `printJob` is `null` and `printError` says why, so the app can tell the cashier and print later. A store can turn off the receipt for takeaway in Studio (`store-config` → `printing.takeawayReceipt`); a takeaway payment then answers `printJob: null`, `printError: null` and `printSkipped: "takeaway_receipt_off"`. A receipt asked for through `POST print-jobs` still prints. With `printing.shiftSalesInfo` off, a shift report's document carries `salesInfo: false` and the layout prints the cash count without the sales section; with it on, the document has no `salesInfo` field, as before.

Two more papers are off unless Studio turns them on (#122):

- `printing.tableChecker`: the first kitchen send of a table order also queues one `table_checker` job on the store's receipt printer (this device's own, else one no device holds, else any receipt printer). Its document has the table, order number, queue number, customer, time, order note and every line with its options, without prices. `print.kitchen` returns it among its `jobs`. Each order gets one; a reprint is `POST print-jobs` `{ kind: "table_checker", orderId, reprint: true }`, which refuses an order without a table (`unprocessable`, `reason: "no_table"`).
- `printing.soldOutNotice`: `dish.availability` (and a save in Studio) queues an `availability_notice` job on every kitchen printer of the store, or on the receipt printer when it has none, and answers `printJobs` with them. The document is `{ available, dishName, storeName, channels, changedAt, changedBy, via }`: `available: false` prints HABIS, `true` prints TERSEDIA LAGI, `channels` is `null` when the change covers all the store's channels, `via` is `counter` or `studio`. Only channels whose availability really changed count, so marking a sold-out dish sold out again prints nothing, and an offline replay never prints. With no suitable printer, no job is queued.

`printJobs` and `GET print-jobs` return `{ id, type, status, isReprint, attempts, errorCode, error, claimedByDevice, printer: { driver, connection, address, paperWidthMm, copies, deviceId, opensDrawer, acceptUnconfirmed }, document }`. `acceptUnconfirmed` goes to the shell with the print request: on a plain ESC/POS printer that cannot confirm, a job whose bytes were all written counts as printed (ADR-027). The app lays out `document` (a receipt, kitchen ticket, void ticket, bill, table QR with its Servana Order URL, shift report, Table Checker or sold-out notice) for the paper width and prints it through the Android shell. Bluetooth, USB and built-in printers belong to the device that drives them; LAN printers can be driven by any device of the store.

A receipt's `document.template` carries the merchant's receipt design from Servana Studio (ADR-026), with its images as one-colour rasters, so the job prints the same on any device and on a reprint. The layout reads it with `resolvedBlocks` in `src/lib/printing/template.ts` and falls back to the default design when it is missing or does not check out.

| Driver | Connections | SDK in the Android shell |
| --- | --- | --- |
| `escpos` | `bluetooth`, `lan`, `usb` | Raw ESC/POS: Xprinter, Rongta, Gprinter, Panda and other generic printers |
| `sunmi` | `sunmi_builtin` | Sunmi printer service (`com.sunmi:printerx`) |
| `epson` | `lan`, `bluetooth`, `usb` | Epson ePOS SDK for Android |
| `star` | `lan`, `bluetooth`, `usb` | Star Micronics StarXpand (`com.starmicronics:stario10`) |
| `imin` | `imin_builtin` | iMin printer library |

Each job goes through these steps, so it is printed once and never lost:

1. Read the printer's status. If it is not ready (no paper, cover open…), show the problem and wait; nothing is claimed.
2. `POST print-jobs/:id/claim`. The answer is `{ claimed: true, attempt, job }`, or `{ claimed: false, reason, job }` with `reason` `claimed_elsewhere`, `uncertain`, `printed`, `cancelled`. A claim lasts two minutes. Claiming a job this device already holds makes it `uncertain`: the app lost track of it.
3. Print, then `PATCH print-jobs/:id` with the attempt number and the outcome. `failed` means nothing reached the paper and needs an `errorCode`; the app may try again with a new claim. `uncertain` means the printer may have printed it; the job waits for a person. A report for an old attempt, or after a person decided, is answered `{ applied: false }` and changes nothing.
4. A job whose claim ran out without a report becomes `uncertain`.
5. `POST print-jobs/:id/resolve`: for an `uncertain` job, `printed` or `reprint` (queued again with `reprint: true`, so the paper says CETAK ULANG; `printerId` picks another printer). A `queued` or `failed` job can be `move`d to another printer. The other printer must print that kind of job: kitchen and void tickets need a `kitchen` or `receipt_kitchen` printer, everything else a `receipt` or `receipt_kitchen` one. Any unfinished job can be `cancel`led. A void or a cancel lays a kitchen ticket that is still `queued` out again without the voided lines, and cancels it when no line is left. A line whose ticket never left the queue gets no void ticket (#420).

`errorCode` is one of `printer_offline`, `not_found`, `busy`, `timeout`, `disconnected`, `service_disconnected`, `bluetooth_off`, `permission_denied`, `paper_out`, `paper_near_end`, `cover_open`, `cutter_error`, `overheated`, `mechanical_error`, `auto_recover_error`, `unrecoverable_error`, `battery_low`, `wait_removal`, `bad_response`, `memory`, `unconfirmed`, `unsupported`, `invalid_job`, `invalid_address`, `unknown`. `src/lib/printing/errors.ts` gives each one its Indonesian title, what the cashier should do, and whether the app retries by itself.

## Live socket

A signed-in device keeps a WebSocket open at `/api/counter/v1/live` (ADR-027, `src/lib/counter/live-protocol.ts`). It only says that something changed; the device reads the change through the endpoints above.

1. Open the socket and send `{ "type": "auth", "deviceToken", "sessionToken" }` within 5 seconds. The server answers `{ "type": "ready", "heartbeatMs" }`, or closes with code `4401` when either token is not valid (sign in again; the app waits 30 seconds before trying the socket again).
2. Events: `{ "type": "event", "topic" }` with `print` (read `GET print-jobs`), `orders` (read the orders on screen), `tables` (read `sync/pull`), `service` (read `GET service-requests`), `reservations` (read `GET reservations`), `config` (payment methods or EDC machines changed in Studio: read `sync/pull` for a new snapshot, ADR-055), or `resync` (the server may have missed changes: read everything). The app reads everything after every `ready` too.
3. Send `{ "type": "ping" }` every `heartbeatMs`; the server answers `{ "type": "pong" }`. Either side drops a connection that stays silent for two intervals. The server checks the session again every minute and closes the socket of a signed-out cashier or a disabled device.

While the socket is down the app reads `print-jobs` every second, and every 15 seconds while it is up. The order and table screens read again with each snapshot poll: every 30 seconds while the socket is down, every 60 seconds while it is up. It reconnects after 1, 2, 5 and 10 seconds, then every 20 seconds, and at once when the network comes back.

## Offline

Before going offline the app keeps the last `GET sync/pull` snapshot. It can then sell, take cash and EDC payments, run tables, void, discount, move stock and kitchen status on its own, and queues each of those as a command:

```json
{
  "appVersion": "1.0.1",
  "commands": [
    {
      "commandId": "uuid",
      "type": "order.create",
      "membershipId": "the cashier who did it",
      "deviceCreatedAt": "2026-09-26T13:00:00+07:00",
      "payload": { "...same body as the online endpoint..." }
    }
  ]
}
```

`POST sync/push` runs the commands oldest first (up to 500 per push) and answers each with `applied`, `replayed` or `rejected` and its reason. The app sends its queue before any new online write, so the server sees events in the order they happened, and keeps sending a command until it is `applied` or `replayed`. A rejected command stays in `GET sync/rejects` for staff to fix.

Offline rules:

- An offline order carries the prices the device charged: `unitPrice` on every item and option, plus `offline: { orderSeq, charges, roundingAmount, grandTotal }` worked out with the snapshot's `pricing` for the channel. The server keeps the item prices, but prices the charges and the rounding itself, with the store's charge rules for the channel; the charges the device sent are not stored. When the device's `grandTotal` differs from that total, the order is refused (`unprocessable`, `details.reason` `offline_total_mismatch`, with both breakdowns) and waits in `sync/rejects`. The server also records how far the current menu would differ (`offlinePriceDiff`). Its number is `<device code>-<orderSeq>`, e.g. `POS-01-0012`.
- Offline `order.create`, `payment.create` and `cash_movement.create` carry `shiftId`, the shift the device was in. The work is filed under that shift even when it was closed before the command arrived; a closed shift's expected cash is worked out again to include late cash. A shift of another device or store is refused (`not_found`). Without `shiftId` the work goes to the shift open now.
- Online-only: `print.kitchen`, `print.document`, `store.update`, `stock.settings`, `printer.save`, `printer.routes`, `day.close`, `service_request.resolve`. Offline prints are recorded with `print.record` `{ id, printerId, type, orderId?, itemIds?, ..., isReprint, status, errorCode? }`. A kitchen ticket needs `orderId` and `itemIds`, the top-level items it carried; only those count as sent to the kitchen.
- A command is accepted only if its cashier had a live session on this device at `deviceCreatedAt`, and the device clock is at most 10 minutes ahead of the server and at most 30 days behind it (`reason` `clock_ahead` or `clock_behind`).
- Offline payments are cash or standalone EDC only (ADR-014); counter QRIS needs the server and is shown disabled with "Perlu internet".

## Not in v1

Refunds, e-wallet payments through a payment gateway, moving items between orders or bills, printing labels, and ingredient stock. Counter roles in Servana Studio belong to the Studio work.

Servana Studio manages the same devices and printers per store at `/admin/m/[merchant]/stores/[storeId]/devices` (`src/server/stores/devices.ts`): adding a device shows its pairing code until the tablet pairs or the code expires, disabling signs it out, re-pairing a replaced tablet signs the old one out, channels per device, printers with the same driver and connection rules as `printer.save`, kitchen routes, and failed or uncertain jobs with their `errorCode` explanation. Changing device channels, printers or kitchen routes bumps the store's config version, so devices pick it up on their next `sync/pull`. Adding, disabling or re-pairing a device does not: those act on the device's own token and sessions right away. A printer with print history is switched off instead of deleted.
