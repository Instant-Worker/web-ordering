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

### What is built

ESB is in phase 1 (confirmed 2026-09-26). Everything below runs today against a fixture, and against ESB once an integration is set up as live (below). **Assumption:** every path, field name, header name, the auth scheme and the status values are placeholders until ESB supplies the OMS contract; only `src/server/pos/esb/` and an integration's `config` change when it does.

- `src/server/pos/types.ts`: the provider-neutral `PosAdapter` and `PosError` (`retryable` says whether a retry can help).
- `src/server/pos/flatten.ts`: flattens multi-level customizations to ESB's one level. Level-1 choices are always sent with their own code. Deeper choices follow `external_mappings.send_as`: `extra` becomes another modifier on the line, `note` goes into the line note and its price is added to the level-1 modifier above it. Without a mapping, a priced choice is an `extra` and a free one a `note`. Sent totals always equal the order's totals. A missing ESB code stops the push and names every missing dish or option.
- `src/server/pos/esb/adapter.ts`: `EsbPosAdapter` over an `EsbTransport`, with the placeholder paths `POST /oms/orders`, `POST /oms/menu` and `GET /oms/orders/{id}`. It records every call it makes for the job row.
- `src/server/pos/esb/http-transport.ts`: `HttpEsbTransport`, JSON over https with a timeout (30 s by default, 1 to 50 s) that aborts the request; for an order push it is the only timeout, so the order row stays locked until the request has really ended, no redirects, the credential in one header and the order id in an idempotency header. A reply that echoes the token has it cut out of every string at any depth after it is parsed, together with its JSON-escaped forms (`\/`, `\+`, `\uXXXX`) in text that is not JSON, so an escape cannot hide it.
- `src/server/pos/esb/fixture-transport.ts`: a fake ESB that answers a repeated order with 409 and the first order id, and can be told to fail.
- `src/server/pos/factory.ts`: picks the adapter for an integration (below).
- `src/server/pos/jobs.ts`: one `integration_jobs` row per order push, keyed by the order id. Only orders that are paid, paid by a partner, on an open bill, pay-at-counter or partly refunded (still a sale) are queued; a fully refunded one is not. A claimed job is leased to its worker for three times the transport timeout (at least 60 s; the fixture gets the 60 s); a job still `running` after that means the worker died, and the next tick takes it again. Network errors, timeouts, 408, 429 and 5xx retry with backoff (30 s doubling, capped at 30 min) up to 8 attempts; other failures stop at once. A stopped push marks the order `pos_failed` and leaves `payment_status` alone. The order becomes `sent_to_pos` on success. Once the POS has accepted, the push is never retried: the success is written in a savepoint of the send's transaction; if that write fails it is written again on its own after the commit, and if even that fails the job ends `dead` with the POS order id and "accepted by POS as …, recording the success failed" (reported to Sentry), never `failed`. Queueing the order again returns that job. If marking the order `sent_to_pos` fails, the error goes to Sentry and the job stays as recorded. Just before sending, the job reads the order again, scoped to the integration's merchant and store, and locks its row (`SELECT … FOR UPDATE`) until the push is recorded: an order that has since been cancelled, has expired or been fully refunded, or whose payment is no longer one of those above, is not sent. The job ends `dead` with the reason (for example `order cancelled before push`), the tick counts it as skipped, and the order is left as it is. A Counter cancel, void or refund that arrives while the push is on the wire waits for the row until the request has ended (answered, or aborted by the transport at `timeout_ms`) and then lands on a `sent_to_pos` order, or on an unsent one whose retry then sees the cancel. **Assumption:** ESB does not accept a request the client aborted; the sandbox has to confirm it. the push waits at most 10 s for a Counter transaction that holds the row, then retries later. An order whose every item was voided is not sent either (`order has no items before push`). Queueing a stopped order again (settling a bill queues every order on it) revives its stopped job once the order is pushable and has an item; a job that failed at the POS is not revived, a new one is queued. An order the kitchen has already moved on (`preparing`, `ready`, `completed`) is still sent.
- `src/server/pos/menu-jobs.ts`: one `push_menu` job per store, queued from Servana Studio's store page ("Kirim menu ke POS", needs `menu.write`). The job reads the store's menu when it runs: every active dish in a category, the store's price for the integration's price channel (`config.price_channel`, dine-in by default; else the base price), and customizations down to six levels, flattened as above. A dish or add-on the store has switched off for that channel (`store_dish_prices.is_available = false`) is left out. That is the only availability rule applied: stock sold-out, dish schedules and the guest menu's hide-or-grey-out setting are not, because the POS menu is the store's catalogue and ESB's availability model is not known yet. Same retries as orders; a missing code, or a store with no dish to send, stops at once with the reason. A store has at most one waiting push: asking again brings the newest forward and drops older waiting ones. One push may wait behind a running one (which may have read the menu before the change), and a push that fails while a newer one exists is dropped rather than retried. Two pushes for one store never run at once.
- `src/server/pos/runner.ts` and `POST /api/internal/pos/tick`: run every due order and menu push (ADR-036). A pass's limit is shared: each integration with due work gets up to `ceil(limit / integrations with due work)` jobs, and capacity one does not use goes to the others, so one merchant's backlog does not hold up another's.

Every job row keeps what was sent and received: `request` is `{ payload, sent }` (our neutral payload, then each HTTP request with its URL and headers) and `response` is `{ outcome, received }`. Credentials, phone numbers and emails are replaced by `[redacted]` at any depth, by key name; the integration's token is also cut out of every string (message text, array items, header values). A failure's message and detail are scrubbed the same way before they are stored or sent to Sentry. The guest's phone is never sent to ESB in the first place (#58); only the name goes, to call the order out.

### Connecting a store to ESB

There is no Studio screen for integration credentials yet; a platform admin sets them in the database and the server environment.

1. An `integrations` row: `provider_code = 'esb'`, the merchant, and `store_id` for one store or NULL for all of them. Codes go in `external_mappings` (the store, every dish and every customization option).
2. While ESB's sandbox is not available, leave `config` as `{}` (or `{"mode": "fixture"}`). The integration runs on the fixture: orders become `sent_to_pos` with a `FIXTURE-` id and Studio shows the store as "Mode uji". Nothing leaves Servana. `mode` must be exactly `"live"` or `"fixture"`, or left out; any other value (`"Live"`, `"LIVE"`, `true`) is a configuration error, never a quiet fall back to the fixture. The factory reads `mode`, `base_url`, `price_channel`, `auth_header`, `auth_scheme`, `idempotency_header` and `timeout_ms`. A key that looks like a misspelling of one of them (another case or spelling, one letter off, or cut short: `"Mode"`, `"mode_"`, `"baseUrl"`, `"priceChannel"`, `"timeout"`) is a configuration error, because it would silently change what runs. Any other key is ignored: the tick reports it under `warnings` and logs it once per pass at warning level (still 200), and Studio's POS panel lists it.
3. To go live, set `config` to `{"mode": "live", "base_url": "https://<host from ESB>"}` and `credentials_ref` to `env:ESB_<NAME>`, and put the token in that environment variable on the server. Optional, all placeholders until the OMS docs say otherwise: `auth_header` (default `Authorization`), `auth_scheme` (default `Bearer`, empty for the token alone), `idempotency_header` (default `Idempotency-Key`), `timeout_ms` (1000 to 50000, default 30000).
4. In either mode, `price_channel` picks the channel whose store prices the menu push carries: `dine_in` (the default) or `takeaway`, the only channels a store can switch on. Studio's POS panel warns when the store does not have that channel switched on (a takeaway-only store sending dine-in prices, say).
5. A `mode` or `price_channel` that is not valid, or a live integration without an https `base_url` on a public host (not localhost, a private or link-local address, or a cloud metadata name such as `metadata.google.internal`), a `credentials_ref` or the variable it names, never falls back to the fixture: its jobs stay queued and the tick answers 500 until it is fixed, and Studio's POS panel shows "Pengaturan salah" with the reason (it runs the same checks as the runner, so it never says "Tersambung" while the jobs are held). Its orders stay `placed` and paid.

### Scheduling the POS tick

Production needs one more scheduled job next to the CRM tick, set up in Coolify (not in this repository):

- every minute: `POST https://<app domain>/api/internal/pos/tick` with `Authorization: Bearer <POS_CRON_SECRET>`;
- `POS_CRON_SECRET` set on the `servana` app, at least 32 characters. Without it the route answers 404 and pushes wait in the queue;
- the answer is 200 with counts, or 500 with `errors` when an integration is set up wrongly or the database failed. PostHog's `pos-background-jobs` flag pauses it.

### Still needed from ESB

- The OMS contract: base URL per environment, auth scheme and credentials, the order and menu payloads, the idempotency behaviour (header name, what a repeat returns), error codes and rate limits.
- How ESB models channel prices (the menu carries one channel's price, `price_channel`), availability, stock and schedules (a `set_availability` job is not built; for now an unavailable dish is left out of the menu push), and whether menu sync is push or pull.
- Order status updates (webhook or polling); `getOrderStatus` exists but nothing calls it yet.
- A sandbox and a test store, to replace the placeholders and run the fixture tests against the real thing.
- ESB's production and sandbox host names, to allow-list them. **Assumption:** until then only the URL's host is checked; a public name that resolves to a private address (DNS rebinding) is not caught.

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

Providers, as decided on 2026-09-29: email through Resend (confirmed); WhatsApp through Mekari Qontak "for now" (`CRM_WHATSAPP_PROVIDER=qontak`, the default), with Meta's WhatsApp Cloud API kept as the alternative (`CRM_WHATSAPP_PROVIDER=meta`). On 2026-10-20 the owner set up a self-hosted OpenWA gateway (`CRM_WHATSAPP_PROVIDER=openwa`, ADR-073).

### WhatsApp through Qontak

The adapter is `src/server/crm/providers/qontak.ts`. Everything below about Qontak's API comes from these public sources, not from a tested account:

- [Qontak: WhatsApp outbound message, direct API](https://docs.qontak.com/docs/omnichannel-hub/08dd8ed375f87-whats-app-outbound-message-direct-api)
- [Go client `impack-pratama/qontak`, direct message](https://pkg.go.dev/github.com/impack-pratama/qontak/whatsapp/broadcasts/direct_message)
- [Mekari `qontak-api-js`, WhatsApp broadcast API](https://github.com/mekari-engineering/qontak-api-js/blob/main/WhatsAppBroadcastAPI.md)

- ASSUMPTION: the API is at `https://service-chat.qontak.com/api/open/v1` with `Authorization: Bearer <access token>`. Qontak also offers the Mekari API at `api.mekari.com`, signed with HMAC; it is not built.
- ASSUMPTION: a message is sent with `POST /broadcasts/whatsapp/direct` and the body `{ to_name, to_number, message_template_id, channel_integration_id, language: { code }, parameters: { body: [{ key: "1", value: "<variable name>", value_text: "<text>" }, ...] } }`. `to_number` is the number with the country code and no `+` (`628…`; a local `08…` number becomes `628…`). `to_name` is the member's first name when the message has one, else the number.
- ASSUMPTION: the answer is `{ status: "success", data: { id, ... } }`; `data.id` (the broadcast id) is stored as the message's provider id.
- ASSUMPTION: the status is read with `GET /broadcasts/{id}/whatsapp/log`, whose `data` is a list of entries with `status` (`pending`, `sent`, `delivered`, `read` or `failed`), `whatsapp_error_message` and `created_at`. The newest entry is the message's state.
- ASSUMPTION: an authentication template takes the code as body parameter `{{1}}` and, when it has a copy-code button, again in `parameters.buttons` as `{ index: "0", type: "url", value: <code> }`. Set `QONTAK_OTP_COPY_BUTTON=false` for a template without the button.
- ASSUMPTION: 401, 403, 404 and 422 answers are final; 408, 409, 429, 5xx and network failures are retried by the queue.
- Qontak sends only approved templates. There is no free-text fallback.

#### What to set up in Qontak

1. Connect the merchant's WhatsApp Business number in Qontak and copy its channel integration id into `QONTAK_CHANNEL_INTEGRATION_ID`. Put that number in `QONTAK_WHATSAPP_NUMBER`: the daily summary's activation link (ADR-054) is a wa.me link to it. The reply to that link is read by Qontak's inbound webhook; see step 6.
2. Create an Open API access token and put it in `QONTAK_ACCESS_TOKEN` (a secret; never in the browser or the repository).
3. Submit an authentication template in Indonesian whose `{{1}}` is the code, preferably with a copy-code button, and put its template id in `QONTAK_OTP_TEMPLATE_ID` once approved. Until then guests cannot verify their number, and a programme that asks for verification is not offered to guests.
4. For each CRM WhatsApp template in Studio (CRM, Pesan), submit a matching template in Qontak. Once approved, enter its template id in "ID template Qontak", and in "Urutan variabel di template Qontak" list the CRM variables that fill `{{1}}`, `{{2}}` and so on (for example `nama, poin`). Left empty, the variables are used in the order they first appear in the CRM body. Messages from a template without an id wait in the queue, with the reason shown on the message, and go out within the hour after the id is added.

5. For the owner's daily summary (ADR-054), submit two utility templates in Indonesian with exactly the text of `SUMMARY_TEMPLATE_TEXT` (`{{1}}` the header, `{{2}}` to `{{7}}` the six lines) and `CONSENT_TEMPLATE_TEXT` (`{{1}}` name, `{{2}}` business, `{{3}}` link) in `src/lib/owner-summary/content.ts`, and put their template ids in `OWNER_SUMMARY_WHATSAPP_TEMPLATE` and `OWNER_SUMMARY_CONSENT_WHATSAPP_TEMPLATE`. ASSUMPTION: a template parameter cannot hold a line break, which is why each line is its own parameter. Until the ids are set, summaries and confirmations wait in the outbox and Studio shows them as not sent.

6. For the daily summary's activation keyword (ADR-054, ADR-065), generate a random secret of at least 24 characters and put it in `QONTAK_WEBHOOK_SECRET`. In Qontak, register `https://<studio host>/api/whatsapp/qontak/inbound?token=<that secret>` as the webhook for incoming WhatsApp messages (or send the secret in an `x-webhook-token` header if Qontak allows custom headers). ASSUMPTION: how Qontak authenticates its webhook and the shape of an inbound text are not documented where we could find them. Before setting `QONTAK_WHATSAPP_NUMBER`, which makes the "Bagikan link aktivasi" button appear, send one message to the number and compare its row in `whatsapp_inbound_events` with the fields ADR-065 assumes. An `unrecognised` outcome means the shape differs and `src/server/crm/providers/qontak-inbound.ts` needs adjusting. The link's text is `AKTIFKAN RINGKASAN <SLUG>`; Servana sends no reply to the message. Inbound events are kept 90 days, activations longer (ADR-065).

For delivery status Qontak does not call us back: the minute tick (`/api/internal/crm/tick`) asks Qontak for the status of sent messages for 3 days after sending, with growing gaps between checks.

### WhatsApp through Meta (alternative)

- ASSUMPTION: messages use Meta's WhatsApp Cloud API (`POST /{version}/{phone-number-id}/messages`, bearer token), selected with `CRM_WHATSAPP_PROVIDER=meta`.
- ASSUMPTION: CRM templates are sent as approved Meta templates with named parameters matching the CRM template variables. A template without an approved Meta name is sent as plain text, which Meta accepts only inside the 24-hour customer service window.
- ASSUMPTION: verification codes use a Meta "authentication" template with a copy-code button (`CRM_WHATSAPP_OTP_TEMPLATE`). Until one is approved, a programme that asks for verification is not offered to guests.
- Delivery receipts would come from Meta's webhook, which is not built.

### WhatsApp through OpenWA (ADR-073)

The adapter is `src/server/crm/providers/openwa.ts`, written from OpenWA's published [`openapi.json`](https://github.com/rmyndharis/OpenWA/blob/main/openapi.json) (version 0.25.0). ASSUMPTION until the first send on the owner's instance: every route below.

- `POST /api/sessions/{OPENWA_SESSION_ID}/messages/send-text` with `X-API-Key`, body `{ chatId: "628…@c.us", text, linkPreview: false }`, and the queue row id as `Idempotency-Key`. Answer 201 `{ messageId, timestamp }`; `messageId` is stored as the provider id. 201 means handed to the session, not delivered.
- Errors are `{ statusCode, message, code? }`. 409 (session not connected), 429 and 5xx are retried; 400, 401, 403 and the idempotency codes `IDEMPOTENCY_OUTCOME_UNKNOWN` and `IDEMPOTENCY_KEY_REUSED` are final.
- Free text: the rendered body is sent; a verification code goes as `otpText(code)`. No template ids are needed anywhere.
- Delivery status is not read (OpenWA reports it by webhook, not built).
- Replies: `POST /api/whatsapp/openwa/inbound` reads the daily summary's activation keyword and BERHENTI / STOP / STOP PROMO (ADR-071) from the webhook, signed with `X-OpenWA-Signature: sha256=<HMAC-SHA256 of the raw body>` (ADR-073). `message.ack` and `session.status` deliveries are acknowledged and not read; a dropped session is noticed by the 409 of the next send.
- Anti-ban guards (ADR-071): WhatsApp promos leave one per minute tick at most, after a random 30–90 s gap, within today's limit for the number (30 a day in its first week, 100 in its second, then 200) and inside 09.00–20.00 in the branch's time. Codes, receipts and account messages go first and are not counted. More than 5% failures within an hour, or a 409, pauses promos on the number for 60 minutes; they start again only when `GET /api/sessions/{OPENWA_SESSION_ID}` answers `status: "ready"`. A second pause on the same Jakarta day stops promos until the next day. Every promo ends with "Balas BERHENTI kalau tidak mau terima promo lagi." `WA_PROMO_*` in `.env.example` change the numbers.

#### What to set up

1. In the OpenWA dashboard, create an API key for Servana with the OPERATOR role, scoped to the session of Servana's WhatsApp number. Never give Servana the admin key.
2. On the `servana` app in Coolify: `OPENWA_BASE_URL=http://openwa:2785` (the service name inside Coolify's network; the public dashboard is VPN-only), `OPENWA_API_KEY`, `OPENWA_SESSION_ID`, then `CRM_WHATSAPP_PROVIDER=openwa`.
3. For replies: register `https://<host>/api/whatsapp/openwa/inbound` as the session's webhook (event `message.received`) with its own HMAC secret, and put that secret in `OPENWA_WEBHOOK_SECRET`. Put the session's phone number in `WHATSAPP_SENDER_NUMBER`; that makes the "Bagikan link aktivasi" button appear.
4. Send a sample from Studio (Ringkasan harian, Kirim contoh) to your own number and check it arrives; then reply to an activation link and check the event in `whatsapp_inbound_events`.

### Email through Resend

Email uses Resend (`POST /emails`, `Idempotency-Key` set to the CRM message ID). The sending domain must be verified in Resend and `CRM_EMAIL_FROM` must use it.

Unsubscribe, footer and suppression (ADR-076, #535):

- **Headers.** A promo email is sent with `headers` holding `List-Unsubscribe` (https) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. `from` is the merchant's name on `CRM_EMAIL_FROM`'s address, `reply_to` is `CRM_EMAIL_REPLY_TO`, and only `text` is sent (no `html` yet).
- **Unsubscribe secret.** `CRM_UNSUBSCRIBE_SECRET` signs the unsubscribe links. Until it is set, and one of `STUDIO_BASE_URL`, `SITE_URL` or `ORDER_BASE_URL` is https (the first https one is used), promo email waits in the queue. Rotating it ends every link already sent, so rotate it only if it leaked.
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
| Channel credentials set (Qontak: access token and channel integration id) | Real adapter | Real adapter |
| No credentials | Fake sender: marks messages sent and prints verification codes to the server log | Messages stay queued; guests cannot verify their number, so a programme that asks for it is hidden from guests |
| `CRM_MESSAGE_SENDER=off` | Messages stay queued | Messages stay queued |

### What is kept

Each send stores the request and the provider's answer in `crm_messages.provider_log` (and `crm_phone_otps.provider_log` for codes), with the access tokens, API key and the verification code replaced by `[redacted]`. Provider errors with status 408, 409, 429 or 5xx, and network failures, are retried by the message queue; other refusals fail the message at once.

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.
