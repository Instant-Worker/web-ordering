# Keep the looked-up number on the order (#608)

## Problem

QA's production test of #607 (`servana-qa/laporan/uji-607-prod.md`, P1) found that after "Cari" in Pelanggan the panel says "Poin pesanan ini masuk ke nomor ini" ("Stempel …" in stamp mode), but the number is not saved on the order unless the guest proves it. A guest who only says their number loses the order's points or stamps, and the Lunas receipt does not offer the number.

## Research

- Only `verifyMember` (`src/server/counter/member.ts`) writes `orders.customer_phone` from the panel. The lookup reads and writes nothing.
- `PaySheet.pay()` makes a new cart's order with `prepare()`, which sends the cart's "No. HP pelanggan (poin)" as `customerPhone` of `order.create`. It does not know the panel's number.
- The CRM relay builds the order snapshot from `orders.customer_phone` alone (`buildOrderSnapshot`, PM ordering on #592). Points and stamps come from `countedSpend`, which needs the order `completed`, and Counter completes an order only once it is paid (`settle`). That holds for every payment path: cash, card, counter QRIS, a table bill, from Pesanan.
- The receipt (`WhatsAppReceipt`) reads the order's masked number when it is given no number (#606).
- ADR-067 and #402: a typed number collects points. Spending needs a code. ADR-077 says the order collects on the number "with nothing more".

## Decision

Option (a) from the issue, as ADR-077 already promised: the looked-up number goes on the order, for earning and the receipt, never for spending.

## Rows

| # | Case | Expected |
|---|---|---|
| N1 | Looked up on an order that exists, no proof | number on the order; view `verified: false` with it masked; voucher refused `verification_required`; points only after payment (real CRM tick before and after) |
| N2 | Stamp card | one stamp after payment |
| N3 | Number with no member | a member with the order's points after payment |
| N4 | A new cart (the sheet makes the order with the number) | points after payment |
| N5 | Another number | replaces it, ends a proof for the earlier one; the same number changes nothing |
| N6 | A member voucher on the order | another number `409 one_voucher`; the owner's number accepted |
| N7 | Completed (N1, after earning), cancelled, test, other store, unknown, invalid number, offline | refused, nothing written |
| N8 | Same command id again | same answer, no second change |
| DOM N1–N7 | Panel | POST before the sentence on an order; no order made for a cart, the number handed to the sheet; refusal shows and no sentence; off: nothing; a number typed after Cari takes it back; a proof hands over to the order's number |

## Units

1. `attachOrderNumber` and the `order.customer_phone` command, `POST orders/:id/customer-phone`, telemetry `counter.customer_number_attached` (no number).
2. MemberPanel: attach on an order before drawing the answer, or `onNumber` for a cart; PaySheet passes it to `prepare`, and the receipt reads the order's number; PosScreen makes the order with it.
3. Docs: COUNTER_API, ADR-077, TELEMETRY.

## PM additions on #610 (R-CTR-3-26)

PM approved the rule: earning and the receipt need no proof, seeing points and using vouchers do, and the number is locked once the order completes. Two additions in the same PR:

1. **Read the number back.** Under the field, before "Cari", the panel shows the typed number in full ("Cocokkan dengan tamu: 0812-3456-7890"), tied to the field with `aria-describedby`. No confirm step, so no extra tap. The name stays masked: a full name on an unproven lookup would let anyone at the till learn whose number it is (#607's `noLeak`).
2. **Earning anomaly.** `number_earn_repeat` (one number, 3 or more earning orders in a cashier shift; `NUMBER_EARN_REPEAT_AT`, a PM assumption) and `staff_number_earn` (a staff or store number earning at all). Flag only. Counted from `counter_customer_number_events` (migration 0098), so only numbers the cashier gave; web guest orders never write a row. `RULES_VERSION` 7, so older shifts are scored again.

| Row | Case | Expected |
|---|---|---|
| E1 | Cart, Cari, Cari on one number, all paid | `number_earn_repeat`, masked |
| E2 | Two orders | nothing |
| E3 | A staff member's summary number on one order | `staff_number_earn`, masked |
| E3b | The store's own phone on one order | `staff_number_earn` |
| E4 | Two given and one number no cashier gave (a guest's own) | nothing |
| E5 | Two paid and one open | nothing |
| DOM N8–N8c | Typed 0812…, +62…, unfinished | full number tied to the field before Cari, nothing sent; nothing for an unfinished number |

## QA M1 and Hermes review (same PR)

Rules: a proven number is replaced only by proof of the new number; an unproven one only after the confirm (`replace: true`); every replacement writes an event and an audit row; the earning WhatsApp goes only to a proven number; the Indonesian mobile format is Counter-only. Origin lives in `orders.customer_phone_origin` (migration 0099). PosScreen holds the panel number so save-without-paying and send-to-table carry it. An order counts for the earning flag in the shift that gave the number and in the shift of its payment.

| Row | Case | Expected |
|---|---|---|
| Q1 | Proven number, Cari with another | `409 proven_number`, nothing changed |
| Q2 | Unproven number, no `replace` / with `replace` | `409 replace_confirm` / replaced, event and audit |
| Q3 | Replacement by proof of the new number | replaced, origin `counter_proven` |
| Q4, Q4b, Q4c | Earning WhatsApp; "Nomor lain" on proven, typed and completed orders | thank-you only for proven; completed keeps its number |
| Q5, Q6 | Guest voucher refusal text; foreign or short number at Counter | cashier sentence; `400` |
| R1, R2 | Number given in one shift, paid in the next | flagged in both |
| DOM Q1–Q5, P1–P5 | Panel confirm and kept number; PosScreen save, send to table, pay | number sent each time |

