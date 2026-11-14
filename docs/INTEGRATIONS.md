# Integration Notes

## ESB POS / OMS (removed)

Servana does not use ESB (owner, 2026-11-06, ADR-100). The ESB code was deleted in step B1 of the removal (ADR-102): the adapter, the HTTP and fixture transports, the menu flattening, the push jobs for orders and menus, and the Studio screens for them. A paid order stays `placed` with `payment_status = paid`, and Counter and the kitchen take it from there.

What stays, on purpose and untouched:

- The statuses `sent_to_pos` and `pos_failed`, and the tables `integrations`, `integration_jobs`, `external_mappings` and `pos_followups`. Old orders keep their status and Counter shows its label as it is. Nothing is migrated or dropped until the owner approves a production schema change.
- The per-minute tick, `POST /api/internal/pos/tick`, which now only releases the kitchen tickets of scheduled orders (ADR-043).

### Scheduling the tick

Production needs one scheduled job next to the CRM tick, set up in Coolify (not in this repository):

- every minute: `POST https://<app domain>/api/internal/pos/tick` with `Authorization: Bearer <POS_CRON_SECRET>`;
- `POS_CRON_SECRET` set on the `servana` app, at least 32 characters. Without it the route answers 404 and scheduled kitchen tickets are not released;
- the answer is 200 with `{ kitchen: { released }, errors }`, or 500 when a release failed (the order is retried on the next tick).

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
- A member's voucher or points held at checkout (ADR-035) are committed in the transaction that marks the payment paid, or the counter paid in full, and released in the one that expires or fails the payment, or where the counter ends it or cancels the order. A settlement flagged for a refund in full commits nothing. A refund of money the order never kept (a late second payment, or the part over what was owed) does not take back the order's points.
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
| Payment expires, fails, or the counter ends it, for an order with a member's voucher | The voucher can be used again | Release the order's voucher and point holds in the same transaction. A late settlement that revives the order commits the voucher again, unless another order has redeemed it since (reported). |
| Verified payment settles after the order expired, and the store has closed since, or an item is unavailable or costs a different price now (#366) | The status page says the payment came in after the time to pay ran out (`paid_after_expiry`), or after the order ended with its own payment (`paid_after_payment_end`), and that the money will be returned; never asks to pay again | Leave the order `expired`; record the payment paid with a pending `refunds` row for all of it and the reason; nothing to the kitchen or ESB; Studio "Hari ini" counts it. When the store is open and every item is available at its price, the order is revived through the normal paid path instead. |
| Verified payment settles for more than the order still owes (partial cash at the counter, or a lowered total) | Show the order as paid | Pay the order; a pending `refunds` row for the excess; the same alerts and Studio list. |
| Verified payment; ESB push succeeds | Show order confirmation | Store POS receipt and begin status tracking. |
| Verified payment; ESB is temporarily unavailable | Show payment received / order being confirmed | Retry the idempotent push and alert operations. |
| Verified payment; ESB rejects order | Never collect a second payment | Mark the order `pos_failed`; operator resolves/refunds per merchant policy. |

### Future payment expansion

The provider-neutral payment contract allows another merchant to use Xendit or another Bank Indonesia-compatible gateway. Adding a provider must be a new integration adapter plus merchant configuration, not a fork of checkout or ordering logic.

## CRM messages: WhatsApp and email (ADR-035)

CRM campaigns, automations and guest verification codes go through the sender interface in `src/server/crm/sender.ts`. Each provider is an adapter that calls the provider's HTTP API with `fetch` through an injectable transport; no provider SDK is installed.

Providers: email through Resend (decided 2026-09-29); WhatsApp through a self-hosted OpenWA gateway, the only WhatsApp provider (ADR-073; owner decision of 2026-10-21).

### WhatsApp through OpenWA (ADR-073)

The adapter is `src/server/crm/providers/openwa.ts`, written from OpenWA's published [`openapi.json`](https://github.com/rmyndharis/OpenWA/blob/main/openapi.json) (version 0.25.0). ASSUMPTION until the first send on the owner's instance: every route below.

- `POST /api/sessions/{OPENWA_SESSION_ID}/messages/send-text` with `X-API-Key`, body `{ chatId: "628…@c.us", text, linkPreview: false }`, and the queue row id as `Idempotency-Key`. Answer 201 `{ messageId, timestamp }`; `messageId` is stored as the provider id. 201 means handed to the session, not delivered.
- Errors are `{ statusCode, message, code? }`. 409 (session not connected), 429 and 5xx are retried; 400, 401, 403 and the idempotency codes `IDEMPOTENCY_OUTCOME_UNKNOWN` and `IDEMPOTENCY_KEY_REUSED` are final.
- Free text: the rendered body is sent; a verification code goes as `otpText(code)`. No template ids are needed anywhere: every message style can be sent once WhatsApp is connected, and the owner's daily summary goes out as the text Servana renders.
- Delivery status is not read (OpenWA reports it by webhook, not built).
- Replies: `POST /api/whatsapp/openwa/inbound` reads the daily summary's activation keyword and BERHENTI / STOP / STOP PROMO (ADR-071) from the webhook, signed with `X-OpenWA-Signature: sha256=<HMAC-SHA256 of the raw body>` (ADR-073). `message.ack` and `session.status` deliveries are acknowledged and not read; a dropped session is noticed by the 409 of the next send.
- Anti-ban guards (ADR-071): WhatsApp promos leave one per minute tick at most, after a random 30–90 s gap, within today's limit for the number (30 a day in its first week, 100 in its second, then 200) and inside 09.00–20.00 in the branch's time. Codes, receipts and account messages go first and are not counted. More than 5% failures within an hour, or a 409, pauses promos on the number for 60 minutes; they start again only when `GET /api/sessions/{OPENWA_SESSION_ID}` answers `status: "ready"`. A second pause on the same Jakarta day stops promos until the next day. Every promo ends with "Balas BERHENTI kalau tidak mau terima promo lagi." `WA_PROMO_*` in `.env.example` change the numbers.
- Receipts (ADR-071 amendment, #402): a paid web or QR order with a number gets "Struk pesanan … bisa dilihat di {link}" linking its status page, once Studio shows "Kirim struk digital lewat" again. A Counter order gets one when the cashier taps Kirim on the Lunas screen, linking `/order/{slug}/struk/{token}`. Links use `ORDER_BASE_URL`; without it no receipt is sent.

#### What to set up

1. In the OpenWA dashboard, create an API key for Servana with the OPERATOR role, scoped to the session of Servana's WhatsApp number. Never give Servana the admin key.
2. On the `servana` app in Coolify: `OPENWA_BASE_URL=http://openwa:2785` (the service name inside Coolify's network; the public dashboard is VPN-only), `OPENWA_API_KEY` and `OPENWA_SESSION_ID`. With all three set, WhatsApp is live.
3. For replies: register `https://<host>/api/whatsapp/openwa/inbound` as the session's webhook (event `message.received`) with its own HMAC secret, and put that secret in `OPENWA_WEBHOOK_SECRET`. Put the session's phone number in `WHATSAPP_SENDER_NUMBER`; that makes the "Bagikan link aktivasi" button appear. The webhook belongs to one session id, so relinking the number means registering it again on the new session and checking that `lastTriggeredAt` moves: a session without a webhook still sends and drops every reply (`docs/solutions/crm/inbound-webhook-missing.md`).
4. Send a sample from Studio (Ringkasan harian, Kirim contoh) to your own number and check it arrives; then reply to an activation link and check the event in `whatsapp_inbound_events`.

### Email through Resend

Email uses Resend (`POST /emails`, `Idempotency-Key` set to the CRM message ID). The sending domain must be verified in Resend and `CRM_EMAIL_FROM` must use it.

Unsubscribe, footer and suppression (ADR-076, #535):

- **Headers.** A promo email is sent with `headers` holding `List-Unsubscribe` (https) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. `from` is the merchant's name on `CRM_EMAIL_FROM`'s address, `reply_to` is `CRM_EMAIL_REPLY_TO`, and only `text` is sent (no `html` yet).
- **Unsubscribe secret.** `CRM_UNSUBSCRIBE_SECRET` signs the unsubscribe links. Until it is set, and one of `STUDIO_BASE_URL`, `SITE_URL` or `ORDER_BASE_URL` is https (the first https one is used), promo email waits in the queue. It also signs the 48-hour email confirmation links from Poin saya (ADR-080); without it Poin saya offers no email field. Rotating it ends every link already sent, so rotate it only if it leaked.
- **Webhook.** In Resend's dashboard, add the endpoint `https://<host>/api/crm/email/resend` for `email.delivered`, `email.bounced` and `email.complained`, and put its signing secret (`whsec_…`) in `RESEND_WEBHOOK_SECRET`. Without it the endpoint answers 503 and nothing is suppressed automatically.
- ASSUMPTION, from Resend's documentation and not yet seen on our account:
  - Resend passes both `List-Unsubscribe` headers through unchanged;
  - webhook bodies look like `{type, created_at, data: {email_id, to: [address], bounce: {type: "Permanent" | "Transient"}}}`.
  
  Check the first real promo in Gmail ("Unsubscribe" next to the sender), and the first stored row of `crm_email_events`.

#### DNS checklist for the sending domain

No secret goes into DNS or into this repository; Resend shows the exact records for the domain.

- [ ] **SPF.** The domain (or the subdomain Resend sends from) has one SPF record that includes Resend's sending host, as Resend's domain page shows. There is only one `v=spf1` record per name.
- [ ] **DKIM.** The DKIM records Resend gives are published, and the domain shows as verified in Resend.
- [ ] **DMARC.** `_dmarc.<domain>` exists. Start with `v=DMARC1; p=none; rua=mailto:<an inbox you read>` to collect reports. Move to `p=quarantine` once the reports show only Resend and your own mail servers passing.
- [ ] **Alignment.** `CRM_EMAIL_FROM` uses the verified domain, so SPF or DKIM aligns with the From address.
- [ ] **Unsubscribe host.** `STUDIO_BASE_URL` (else `SITE_URL`, else `ORDER_BASE_URL`) is https with a valid certificate. Gmail ignores a non-https one-click link, and the app refuses to send promos without it.
- [ ] **Bounces and complaints.** The Resend webhook above is on, so a bounce or complaint stops further mail to that address.

### Behaviour without credentials

| Setting | Development and tests | Production |
| --- | --- | --- |
| Channel credentials set (WhatsApp: `OPENWA_BASE_URL`, `OPENWA_API_KEY` and `OPENWA_SESSION_ID`) | Real adapter | Real adapter |
| No credentials | Fake sender: marks messages sent and prints verification codes to the server log | Messages stay queued; guests cannot verify their number, so a programme that asks for it is hidden from guests |
| `CRM_MESSAGE_SENDER=off` | Messages stay queued | Messages stay queued |

### What is kept

Each send stores the request and the provider's answer in `crm_messages.provider_log` (and `crm_phone_otps.provider_log` for codes), with the API keys and the verification code replaced by `[redacted]`. Provider errors with status 408, 409, 429 or 5xx, and network failures, are retried by the message queue; other refusals fail the message at once.

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.

### Merchant's own WhatsApp number (OpenWA sessions, ORD2-08 e2)

The merchant scans a QR code in Studio (Kak Servi > Nomor pengirim). Servana creates one OpenWA session per merchant number with `OPENWA_BASE_URL` and `OPENWA_API_KEY` (the key must be allowed to create sessions, not only to send from one session). For replies and BERHENTI to reach Servana on those sessions, also set `OPENWA_WEBHOOK_SECRET` (16 characters or more) and an https `SITE_URL` or `ORDER_BASE_URL`; each new session then registers `<address>/api/whatsapp/openwa/inbound`. Each session uses server memory (ORD2-08 risk). ASSUMPTION: routes as in OpenWA `openapi.json` 0.30.0, not yet run on the owner's instance.

