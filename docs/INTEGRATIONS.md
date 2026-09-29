# Integration Notes

## ESB POS / OMS

ESB publicly describes OMS as enabling external systems to interact with POS in real time or scheduled integrations. The exact API capability, authentication model, data schema, and commercial entitlement for Nostro are not public inputs to this project. Do not assume an ESB Order page URL is an integration API.

### Required discovery with ESB/Nostro

| Topic | Questions to resolve |
| --- | --- |
| Access | OMS/API product enabled? sandbox? base URL, auth scheme, credentials, rate limits, IP allow-list? |
| Menu | How are categories, dishes, images, price overrides, customization groups and how many levels, min/max rules, stock, and scheduled availability represented? Push webhook or pull/sync? |
| Orders | Exact payload for room service; how are room number, guest identity, notes, taxes, service charge, payment status, and idempotency represented? |
| Lifecycle | Can we receive accepted/preparing/ready/cancelled updates? How are failed order pushes and refunds/cancellations handled? |
| Operations | Menu sync SLA, outage behaviour, reconciliation export, support owner, and test merchant/store. |

### Implementation stance

- The platform menu is authoritative (ADR-007). ESB receives a flattened copy mapped through `external_mappings`, and stays authoritative for submitted order status.
- An ESB menu import may bootstrap a new store, after which Servana Studio owns the data.
- At checkout, call ESB validation if available; otherwise refresh/revalidate according to an agreed freshness SLA.
- Keep ESB source IDs alongside normalised records; never use menu labels as identifiers.
- ESB errors must result in a recoverable customer message and an operator-visible event, never a duplicate payment.

### What is built (fixture only)

ESB is in phase 1 (confirmed 2026-09-26). Until the OMS documentation and sandbox arrive, the adapter runs against a fixture:

- `src/server/pos/types.ts`: the provider-neutral `PosAdapter` and `PosError` (`retryable` says whether a retry can help).
- `src/server/pos/flatten.ts`: flattens multi-level customizations to ESB's one level. Level-1 choices are always sent with their own code. Deeper choices follow `external_mappings.send_as`: `extra` becomes another modifier on the line, `note` goes into the line note and its price is added to the level-1 modifier above it. Without a mapping, a priced choice is an `extra` and a free one a `note`. Sent totals always equal the order's totals. A missing ESB code stops the push and names every missing dish or option.
- `src/server/pos/esb/adapter.ts`: `EsbPosAdapter` over an `EsbTransport`. **Assumption:** every path, field name, status value and the idempotency header are placeholders until ESB supplies its contract; only this file changes when it does.
- `src/server/pos/esb/fixture-transport.ts`: a fake ESB that answers a repeated order with 409 and the first order id, and can be told to fail.
- `src/server/pos/jobs.ts`: one `integration_jobs` row per order push, keyed by the order id. Only orders that are paid, paid by a partner, on an open bill or pay-at-counter are queued. Network errors, 408, 429 and 5xx retry with backoff (30 s doubling, capped at 30 min) up to 8 attempts; other failures stop at once. A stopped push marks the order `pos_failed` and leaves `payment_status` alone. The order becomes `sent_to_pos` on success.

Still needed from ESB: the HTTP transport (base URL, auth), the real payload and status names, the menu push job, and status updates (webhook or polling).

## Midtrans Snap

Midtrans is the selected launch payment provider. Snap is the recommended first integration because it provides a hosted, mobile-ready payment interface while the Nostro site retains control over discovery, cart, order review, and confirmation. Midtrans supports the Indonesian methods relevant to this product, including QRIS, GoPay, ShopeePay, DANA, OVO, virtual accounts, cards, and retail outlets; actual availability depends on the merchant account.

### Launch channel policy

- Prioritise QRIS for broad app compatibility and low-friction mobile payment.
- Enable GoPay, ShopeePay, DANA, and OVO when activated for Nostro.
- Offer virtual accounts if the merchant wants bank-transfer coverage.
- Keep cards and pay-later disabled until the merchant explicitly approves their fees, refund process, and operational implications.
- Configure enabled methods per merchant/store (`merchant_payment_methods`, `store_payment_methods`); do not hard-code Nostro's list into components.

### Integration requirements

- Credentials are per merchant (each uses its own Midtrans account), entered in Servana Studio > Pembayaran by staff with `integration.manage`: environment, client key, server key and optional merchant ID. The server key is encrypted at rest with `PAYMENT_SECRETS_KEY` and never sent to a browser (ADR-034).
- Generate a unique immutable provider `order_id` for every payment; never reuse a successfully created payment ID for a changed cart.
- Create the Snap token on the server only after dish availability, customizations, charges, and the final IDR total are validated.
- Treat Snap success/pending/error/close callbacks only as UX signals. They must never set authoritative payment state.
- Authenticate and process Midtrans HTTP notifications idempotently. Verify amount and status, and use the server-side status API when the notification is ambiguous.
- Record Midtrans transaction ID, provider order ID, payment type, transaction status, fraud status when present, gross amount, event receipt time, and verification source.
- Keep a reconciliation worker for missed/delayed notifications and recovery of paid orders whose POS push failed.

### What is built (ADR-034)

Runs against a fake transport in tests; no sandbox keys have been used yet.

- `src/lib/integrations/payment-provider.ts`: the provider-neutral `PaymentProvider` (`createCheckout`, `getStatus`) in integer rupiah.
- `src/server/payments/midtrans/`: the only Midtrans-aware code. `adapter.ts` creates Snap transactions and reads the status API over an injectable `MidtransTransport` (`transport.ts`, plain `fetch`); `money.ts` converts rupiah at the boundary; `signature.ts` checks notification signatures; `notification.ts` validates and redacts notifications; `notify.ts` handles them; `methods.ts` maps Servana methods to Snap rails.
- `src/server/payments/gateway.ts`: the merchant's account (`integrations` + `integration_secrets`), the Studio save, and the choice of provider. `providers.ts` says which Servana methods a gateway can take: only those are linked to it (`merchant_payment_methods.integration_id`). Cash and EDC cards are never linked, so Counter keeps taking them after a merchant connects Midtrans.
- `src/server/payments/methods.ts`: a store with a pay-first channel must keep at least one method its switched-on gateway can take (a store whose only online method is DANA is refused); without a gateway, any QRIS, e-wallet or VA method counts for the demo.
- `src/server/payments/online.ts`: provider-neutral payment lifecycle: open a payment for a `pending_payment` order, apply a verified status (paid, review, failed, expired), queue the POS push and kitchen tickets when paid, and sweep expired payments.
- Routes: `POST /order/{merchant}/orders` (places the order and returns the Snap token), `POST /order/{merchant}/orders/{id}/payment` (the status page's server-side check), `POST /api/payments/midtrans/notification` (a 6,000-a-minute per-address backstop before the body is read; a notification without a valid signature is answered 401 and not stored; new signed ones are limited to 30 a minute per payment, counted after the signature check and after the dedupe so resends of a stored notification never count, and answered 429 past that), `POST /api/internal/payments/tick` (`PAYMENTS_CRON_SECRET`).
- Counter refuses cash or EDC, and refuses to void, discount or cancel, for an order while the guest has an open (pending) gateway payment for it, so the guest cannot be charged twice or pay a total the order no longer has. Past the payment's time plus two minutes the counter asks Midtrans once: a completed payment is applied and the counter refused ("already paid online"); otherwise the payment is expired (`servana:counter_after_expiry`), the order's `payment_status` becomes `pay_at_counter` (the guest's page shows "pay at the cashier"), and the counter goes ahead. A settlement Midtrans still reports later is applied against what the order still owes (its total less cash or EDC already taken, net of refunds): when it covers that, the order is paid and placed and any excess gets a pending `refunds` row; when the order was paid, cancelled by a cashier, or owes more than the payment, the order is left as it is and the whole payment gets one. Each is reported to Sentry and as `order.payment_needs_refund`. Staff return the money in the Midtrans dashboard and mark it in Studio > Pembayaran > Refund menunggu (`payment.config`), which records who and when.
- Gateway statuses and Counter commands lock an order the same way: the advisory lock `order:<id>`, then the order row, then its payments, so they wait for each other instead of deadlocking.
- A paid transaction that does not match its payment (amount, order or transaction id) is answered 500 so Midtrans resends it; its `webhook_events` row keeps `error = status_mismatch` and no `processed_at` until the payment is settled another way, and it is reported once, not on every resend. A card `capture` counts as paid only with fraud status `accept`; with no fraud status it waits for review.
- `POST /api/internal/payments/tick` is paused by the PostHog flag `payments-background-jobs` (on by default, including when PostHog is not configured). A payment whose gateway can no longer be loaded is expired by the sweep with `servana:gateway_unavailable` and reported, instead of being skipped.
- **Setup order for a merchant:** switch on at least one method Midtrans can take (QRIS, GoPay, ShopeePay or a VA) in Studio > Pembayaran > Metode untuk semua toko, then save the Midtrans account. Saving the account first is refused while a pay-first store has no such method. Cards stay unmapped until a merchant approves them.
- **Production settings:** `PAYMENT_SECRETS_KEY`; `PAYMENTS_CRON_SECRET` with a scheduler calling the tick every minute; `TRUSTED_PROXY_HOPS=1` behind Coolify's Traefik (the client address for the rate limits; set it explicitly).
- The guest page, checkout and Studio's checks share one rule for "gateway on" (`isGatewayOn`: switched on, key stored, `PAYMENT_SECRETS_KEY` present). The guest status page is `/order/{merchant}/status/{id}`, which is also Snap's finish URL.

**Assumptions** from Midtrans's public docs, to confirm with the merchant's sandbox account:

| Topic | Assumption |
| --- | --- |
| Hosts | Snap on `app.sandbox.midtrans.com` / `app.midtrans.com`, status API on `api.sandbox.midtrans.com` / `api.midtrans.com`, script at `{app}/snap/snap.js` with `data-client-key`. |
| Auth | HTTP Basic, server key as user name, empty password. Keys start `SB-Mid-server-` / `SB-Mid-client-` (sandbox) or `Mid-server-` / `Mid-client-` (production). |
| Snap request | `POST /snap/v1/transactions` with `transaction_details` (IDR `gross_amount` as a whole number), `item_details` that add up to it, `enabled_payments`, `expiry: {unit: "minutes", duration}`, `callbacks.finish`; answers 201 with `token` and `redirect_url`. An `Idempotency-Key` header is sent with the payment id; the unique order id protects us whether or not Snap honours it. |
| Status | `GET /v2/{order_id}/status`; `status_code` "404" in the body for a transaction the guest never started; `status_code` "407" with `transaction_status` "expire" for an expired transaction (read as expired, not as an error); `gross_amount` as a decimal string such as "52800.00". |
| Notification | JSON POST with `signature_key` = SHA-512(`order_id` + `status_code` + `gross_amount` + server key), over the strings as sent. The merchant sets the URL in its Midtrans dashboard. |
| Rails | `enabled_payments` codes: `other_qris`, `gopay`, `shopeepay`, `bca_va`, `bni_va`, `bri_va`, `echannel` (Mandiri), `permata_va` (`credit_card` exists but cards are not mapped until a merchant approves them). DANA and OVO have no confirmed Snap code, so they are not offered to a merchant on Midtrans. |

### Payment and order failure matrix

| Situation | Customer outcome | System action |
| --- | --- | --- |
| Snap is closed, expires, or remains unpaid | Offer a retry as a new payment | Expire or keep the pending payment according to provider status; do not submit to ESB. |
| Callback says success but notification/status is not verified | Show “confirming payment” | Query Midtrans server-to-server; do not submit to ESB yet. |
| Amount/order ID/status mismatch | Do not accept payment as valid | Quarantine the event for review and alert operations. |
| Verified payment settles after the order was paid another way, cancelled by the shop, or owes more than it | The status page says the order was cancelled after the guest paid (or shows the order as paid) | Leave the order as it is; record the payment paid with a pending `refunds` row for all of it; alert operations (Sentry, `order.payment_needs_refund`); staff refund in Midtrans and mark it in Studio. |
| Verified payment settles for more than the order still owes (partial cash at the counter, or a lowered total) | Show the order as paid | Pay the order; a pending `refunds` row for the excess; the same alerts and Studio list. |
| Verified payment; ESB push succeeds | Show order confirmation | Store POS receipt and begin status tracking. |
| Verified payment; ESB is temporarily unavailable | Show payment received / order being confirmed | Retry the idempotent push and alert operations. |
| Verified payment; ESB rejects order | Never collect a second payment | Mark the order `pos_failed`; operator resolves/refunds per merchant policy. |

### Future payment expansion

The provider-neutral payment contract allows another merchant to use Xendit or another Bank Indonesia-compatible gateway. Adding a provider must be a new integration adapter plus merchant configuration, not a fork of checkout or ordering logic.

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.
