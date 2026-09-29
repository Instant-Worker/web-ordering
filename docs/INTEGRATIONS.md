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

- Environment variables: `MIDTRANS_ENVIRONMENT`, `MIDTRANS_MERCHANT_ID`, `MIDTRANS_CLIENT_KEY`, and server-only `MIDTRANS_SERVER_KEY`. Validate required configuration at startup.
- Generate a unique immutable provider `order_id` for every payment; never reuse a successfully created payment ID for a changed cart.
- Create the Snap token on the server only after dish availability, customizations, charges, and the final IDR total are validated.
- Treat Snap success/pending/error/close callbacks only as UX signals. They must never set authoritative payment state.
- Authenticate and process Midtrans HTTP notifications idempotently. Verify amount and status, and use the server-side status API when the notification is ambiguous.
- Record Midtrans transaction ID, provider order ID, payment type, transaction status, fraud status when present, gross amount, event receipt time, and verification source.
- Keep a reconciliation worker for missed/delayed notifications and recovery of paid orders whose POS push failed.

### Payment and order failure matrix

| Situation | Customer outcome | System action |
| --- | --- | --- |
| Snap is closed, expires, or remains unpaid | Offer a retry as a new payment | Expire or keep the pending payment according to provider status; do not submit to ESB. |
| Callback says success but notification/status is not verified | Show “confirming payment” | Query Midtrans server-to-server; do not submit to ESB yet. |
| Amount/order ID/status mismatch | Do not accept payment as valid | Quarantine the event for review and alert operations. |
| Verified payment; ESB push succeeds | Show order confirmation | Store POS receipt and begin status tracking. |
| Verified payment; ESB is temporarily unavailable | Show payment received / order being confirmed | Retry the idempotent push and alert operations. |
| Verified payment; ESB rejects order | Never collect a second payment | Mark the order `pos_failed`; operator resolves/refunds per merchant policy. |

### Future payment expansion

The provider-neutral payment contract allows another merchant to use Xendit or another Bank Indonesia-compatible gateway. Adding a provider must be a new integration adapter plus merchant configuration, not a fork of checkout or ordering logic.

## CRM messages: WhatsApp and email (ADR-035)

CRM campaigns, automations and guest verification codes go through the sender interface in `src/server/crm/sender.ts`. Each provider is an adapter that calls the provider's HTTP API with `fetch` through an injectable transport; no provider SDK is installed.

Providers, as decided on 2026-09-29: email through Resend (confirmed); WhatsApp through Mekari Qontak "for now" (`CRM_WHATSAPP_PROVIDER=qontak`, the default), with Meta's WhatsApp Cloud API kept as the alternative (`CRM_WHATSAPP_PROVIDER=meta`). No credentials are set yet.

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

1. Connect the merchant's WhatsApp Business number in Qontak and copy its channel integration id into `QONTAK_CHANNEL_INTEGRATION_ID`.
2. Create an Open API access token and put it in `QONTAK_ACCESS_TOKEN` (a secret; never in the browser or the repository).
3. Submit an authentication template in Indonesian whose `{{1}}` is the code, preferably with a copy-code button, and put its template id in `QONTAK_OTP_TEMPLATE_ID` once approved. Until then guests cannot verify their number, and a programme that asks for verification is not offered to guests.
4. For each CRM WhatsApp template in Studio (CRM, Pesan), submit a matching template in Qontak. Once approved, enter its template id in "ID template Qontak", and in "Urutan variabel di template Qontak" list the CRM variables that fill `{{1}}`, `{{2}}` and so on (for example `nama, poin`). Left empty, the variables are used in the order they first appear in the CRM body. Messages from a template without an id wait in the queue, with the reason shown on the message, and go out within the hour after the id is added.

Qontak does not call us back in this set-up: the minute tick (`/api/internal/crm/tick`) asks Qontak for the status of sent messages for 3 days after sending, with growing gaps between checks.

### WhatsApp through Meta (alternative)

- ASSUMPTION: messages use Meta's WhatsApp Cloud API (`POST /{version}/{phone-number-id}/messages`, bearer token), selected with `CRM_WHATSAPP_PROVIDER=meta`.
- ASSUMPTION: CRM templates are sent as approved Meta templates with named parameters matching the CRM template variables. A template without an approved Meta name is sent as plain text, which Meta accepts only inside the 24-hour customer service window.
- ASSUMPTION: verification codes use a Meta "authentication" template with a copy-code button (`CRM_WHATSAPP_OTP_TEMPLATE`). Until one is approved, a programme that asks for verification is not offered to guests.
- Delivery receipts would come from Meta's webhook, which is not built.

### Email through Resend

Email uses Resend (`POST /emails`, `Idempotency-Key` set to the CRM message ID). The sending domain must be verified in Resend and `CRM_EMAIL_FROM` must use it.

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
