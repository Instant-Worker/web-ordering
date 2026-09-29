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

## Sources consulted

- [ESB developer portal](https://developers.esb.co.id/) describes ESB OMS and ESB Order capabilities, but does not provide Nostro's contract.
- [Midtrans payment-method documentation](https://docs.midtrans.com/docs/apa-saja-metode-pembayaran-yang-disediakan-oleh-midtrans) lists its Indonesian payment channels.
- [Midtrans Snap/API overview](https://docs.midtrans.com/reference/quick-start-1) recommends Snap as its fastest hosted integration and Core API for a custom payment interface.
- [Midtrans pricing](https://midtrans.com/pricing) provides public reference pricing; Nostro's signed merchant terms remain authoritative.
- [Midtrans API idempotency](https://docs.midtrans.com/reference/api-headers) documents retry protection and its limits.
- [Xendit Indonesia pricing](https://help.xendit.co/hc/id/articles/360039086452-Bagaimana-rincian-biaya-untuk-produk-Xendit) was reviewed as a viable future provider alternative.
