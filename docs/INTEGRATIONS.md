# Integration Notes

## ESB POS / OMS

ESB publicly describes OMS as enabling external systems to interact with POS in real time or scheduled integrations. The exact API capability, authentication model, data schema, and commercial entitlement for Nostro are not public inputs to this project. Do not assume an ESB Order page URL is an integration API.

### Required discovery with ESB/Nostro

| Topic | Questions to resolve |
| --- | --- |
| Access | OMS/API product enabled? sandbox? base URL, auth scheme, credentials, rate limits, IP allow-list? |
| Menu | How are categories, items, images, price overrides, modifier groups, min/max rules, stock, and scheduled availability represented? Push webhook or pull/sync? |
| Orders | Exact payload for room service; how are room number, guest identity, notes, taxes, service charge, payment status, and idempotency represented? |
| Lifecycle | Can we receive accepted/preparing/ready/cancelled updates? How are failed submissions and refunds/cancellations handled? |
| Operations | Menu sync SLA, outage behaviour, reconciliation export, support owner, and test merchant/location. |

### Implementation stance

- The platform menu is authoritative (ADR-007). ESB receives a flattened copy mapped through `external_mappings`, and stays authoritative for submitted order status.
- An ESB menu import may bootstrap a new store, after which the web admin owns the data.
- At checkout, call ESB validation if available; otherwise refresh/revalidate according to an agreed freshness SLA.
- Keep ESB source IDs alongside normalised records; never use menu labels as identifiers.
- ESB errors must result in a recoverable customer message and an operator-visible event, never a duplicate payment.

## Midtrans Snap

Midtrans is the selected launch payment provider. Snap is the recommended first integration because it provides a hosted, mobile-ready payment interface while the Nostro site retains control over discovery, cart, order review, and confirmation. Midtrans supports the Indonesian methods relevant to this product, including QRIS, GoPay, ShopeePay, DANA, OVO, virtual accounts, cards, and retail outlets; actual availability depends on the merchant account.

### Launch channel policy

- Prioritise QRIS for broad app compatibility and low-friction mobile payment.
- Enable GoPay, ShopeePay, DANA, and OVO when activated for Nostro.
- Offer virtual accounts if the merchant wants bank-transfer coverage.
- Keep cards and pay-later disabled until the merchant explicitly approves their fees, refund process, and operational implications.
- Configure enabled methods per tenant/location; do not hard-code Nostro's list into components.

### Integration requirements

- Environment variables: `MIDTRANS_ENVIRONMENT`, `MIDTRANS_MERCHANT_ID`, `MIDTRANS_CLIENT_KEY`, and server-only `MIDTRANS_SERVER_KEY`. Validate required configuration at startup.
- Generate a unique immutable provider `order_id` for every payment attempt; never reuse a successfully created payment ID for a changed cart.
- Create the Snap token on the server only after ESB/menu availability, modifiers, charges, and the final IDR total are validated.
- Treat Snap success/pending/error/close callbacks only as UX signals. They must never set authoritative payment state.
- Authenticate and process Midtrans HTTP notifications idempotently. Verify amount and status, and use the server-side status API when the notification is ambiguous.
- Record Midtrans transaction ID, provider order ID, payment type, transaction status, fraud status when present, gross amount, event receipt time, and verification source.
- Keep a reconciliation worker for missed/delayed notifications and `PAID_PENDING_POS` recovery.

### Payment and order failure matrix

| Situation | Customer outcome | System action |
| --- | --- | --- |
| Snap is closed, expires, or remains unpaid | Offer retry/new payment attempt | Expire or retain the pending intent according to provider status; do not submit to ESB. |
| Callback says success but notification/status is not verified | Show “confirming payment” | Query Midtrans server-to-server; do not submit to ESB yet. |
| Amount/order ID/status mismatch | Do not accept payment as valid | Quarantine the event for review and alert operations. |
| Verified payment; ESB submission succeeds | Show order confirmation | Store POS receipt and begin status tracking. |
| Verified payment; ESB is temporarily unavailable | Show payment received / order being confirmed | Retry idempotent submission and alert operations. |
| Verified payment; ESB rejects order | Never collect a second payment | Mark `POS_EXCEPTION`; operator resolves/refunds per merchant policy. |

### Future payment expansion

The provider-neutral payment contract allows a future tenant to use Xendit or another Bank Indonesia-compatible gateway. Adding a provider must be a new adapter plus tenant configuration, not a fork of checkout or ordering logic.

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.
