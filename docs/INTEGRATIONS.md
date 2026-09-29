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

### Assumptions to confirm with the merchant

- ASSUMPTION: WhatsApp messages use Meta's WhatsApp Cloud API (`POST /{version}/{phone-number-id}/messages`, bearer token). The merchant's WhatsApp Business account, number ID, token and template approvals are not known yet. A BSP (a WhatsApp Business Solution Provider) would be a new adapter behind the same interface.
- ASSUMPTION: CRM templates are sent as approved Meta templates with named parameters matching the CRM template variables. A template without an approved Meta name is sent as plain text, which Meta accepts only inside the 24-hour customer service window.
- ASSUMPTION: verification codes use a Meta "authentication" template with a copy-code button (`CRM_WHATSAPP_OTP_TEMPLATE`). Until one is approved, live WhatsApp sends no codes and a programme that asks for verification is not offered to guests at all: no points button, no voucher field.
- ASSUMPTION: email uses Resend (`POST /emails`, `Idempotency-Key` set to the CRM message ID). The sending domain must be verified in Resend.

### Behaviour without credentials

| Setting | Development and tests | Production |
| --- | --- | --- |
| Channel credentials set | Real adapter | Real adapter |
| No credentials | Fake sender: marks messages sent and prints verification codes to the server log | Messages stay queued; guests cannot verify their number, so a programme that asks for it is hidden from guests |
| `CRM_MESSAGE_SENDER=off` | Messages stay queued | Messages stay queued |

### What is kept

Each send stores the request and the provider's answer in `crm_messages.provider_log` (and `crm_phone_otps.provider_log` for codes), with the access token, API key and the verification code replaced by `[redacted]`. Provider errors with status 408, 409, 429 or 5xx, and network failures, are retried by the message queue; other refusals fail the message at once.

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.
