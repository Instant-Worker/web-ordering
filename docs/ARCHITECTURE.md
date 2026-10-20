# Architecture

## Recommended shape

Start as a modular Next.js application and relational database, not microservices. Keep provider integrations behind ports so the application can evolve without coupling the customer experience to ESB or Midtrans SDK details.

## Design-system practice

All customer-facing UI/UX work must use the installed [`ui-ux-pro-max`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) skill as its design research and implementation guide. It informs visual direction, interaction patterns, component composition, responsive behaviour, and accessibility checks; it does **not** override this platform’s merchant configuration, menu data, payment-safety rules, or the merchant’s licensed brand assets.

The resulting interface should be implemented as themeable tokens and reusable primitives (for example: type scale, colour roles, spacing, surfaces, buttons, cart controls, dish cards, customization controls, checkout steps, and status states). A Nostro visual treatment belongs in merchant configuration and assets, so a second merchant receives a distinct experience without duplicated UI code.

Use the installed [`no-ai-slop`](https://github.com/petergyang/no-ai-slop) skill for product copy and documentation. Copy is part of the merchant content layer: the platform supplies structure and safe defaults, while each merchant supplies its own voice and approved facts. The rules in `docs/CONTENT_STANDARDS.md` apply to menus, checkout instructions, empty states, errors, confirmations, onboarding, and project documentation.

```
Servana Order + Servana Studio (Next.js)    Servana Counter (Android)
       │ HTTPS                             │ HTTPS
Order application ── PostgreSQL
       │                 ├─ merchants, stores, channels, settings
       │                 ├─ dishes, categories, customization groups/options
       │                 ├─ table sessions, orders, order items
       │                 └─ payments, integration jobs, webhook events
       ├─ POS integration: ESB
       └─ Payment integration: Midtrans Snap
                         └─ QRIS / e-wallet / virtual account / card rails
```

Terms and service names follow [GLOSSARY.md](GLOSSARY.md), which matches the database schema.

### Suggested modules

| Module | Responsibility |
| --- | --- |
| `merchants` | Resolve the merchant and store from hostname/slug; load channels, settings, theme and feature flags. |
| `menu` | Dishes, categories and multi-level customizations managed in Servana Studio; enforce min/max selection rules. |
| `ordering` | Cart validation, IDR pricing, charge rules, order status, and the jobs that push orders to the POS. |
| `payments` | Provider-neutral payments, checkout sessions, server-side payment verification, refunds/manual review. |
| `integrations/esb` | ESB request/response mapping, menu flattening, authentication, retries, and capability isolation. Lives in `src/server/pos` (neutral contract, flattening, push jobs) and `src/server/pos/esb`. |
| `integrations/midtrans` | Snap token creation, status mapping, notification verification, refunds, and reconciliation. Lives in `src/server/payments/midtrans`; the provider-neutral payment lifecycle is `src/server/payments/online.ts`. |
| `counter` | Servana Counter API (`/api/counter/v1`, `docs/COUNTER_API.md`): device pairing, cashier sessions, orders, payments, tables, printing, stock, shifts, day close and offline sync. Lives in `src/server/counter`; order pricing it shares is in `src/server/pricing`. |
| `costing` | Ingredients, recipes, ingredient stock per store, and food cost (ADR-051). A paid order takes its recipes' ingredients once; `src/server/costing/report.ts` gives the food cost of a period for reports. Lives in `src/server/costing` and `src/lib/costing`. |
| `operations` | Audit trail, reconciliation, alerts, support tools, and retries. |

## Multi-merchant data model

Every merchant-owned table carries `merchant_id`; store-scoped data also carries `store_id`, and composite foreign keys stop a row pointing at another merchant's store. Scope database access through merchant-aware queries and enforce row-level security when the deployment model supports it.

Core entities: `merchant`, `store`, `channel`, `dish`, `category`, `customization group`, `customization option`, `dining table`, `table session`, `order`, `order item`, `payment`, `integration`, `integration job`, and `webhook event`. See [GLOSSARY.md](GLOSSARY.md).

The menu lives in the database and is edited in Servana Studio (ADR-007). A cart lives only in the guest's browser; it records dish and customization option IDs, and checkout revalidates them against the current menu, prices and availability. Store the exact price, tax, service charge and settings used to create an order on the order itself.

## Order status

```
pending_payment ──(15 min, unpaid)──→ expired
       │ payment verified
       ▼
    placed ──(integration job: push_order)──→ sent_to_pos → preparing → ready → completed
       │ failed after retries
       ▼
   pos_failed (operator reconciliation)
```

`orders.status` and `orders.payment_status` are separate columns. A payment is verified on its own row in `payments`; the order moves to `placed` in the same transaction that queues the `push_order` integration job for the POS. `cancelled` and `refunded` can follow from several states. Dine-in open bill orders are paid through their table session instead (`payment_status = on_bill`).

## Midtrans payment design

Use Midtrans Snap for the launch integration. Our application owns the menu, cart, customer context, totals, and the transition into checkout; Snap owns the payment-method selection and sensitive payment interaction. QRIS and mobile e-wallets are the priority methods, with virtual accounts and cards enabled only when approved by the merchant.

The server creates a `payments` row with a unique, immutable Midtrans `order_id` (its idempotency key) after revalidating the cart. It then creates a Snap transaction using the exact IDR gross amount and line-item breakdown. The browser receives only the Snap token and approved public configuration.

Snap callbacks and redirect query parameters are presentation signals only. A server notification handler must authenticate the notification and idempotently store the raw event, then verify all of the following before marking the payment successful:

1. the Midtrans `order_id` maps to exactly one payment;
2. the IDR `gross_amount` equals the stored final order total;
3. the provider transaction ID has not been applied to another payment;
4. the transaction status represents successful payment; and
5. fraud status is acceptable for channels that provide it.

When notification authenticity or state is uncertain, fetch transaction status from Midtrans server-to-server before transitioning the order. Only a verified payment can move the order from `pending_payment` to `placed`. Use Midtrans sandbox fixtures until merchant onboarding and production activation are complete.

Keep the domain behind a provider-neutral contract so another merchant may select another Indonesian gateway:

```ts
interface PaymentProvider {
  createCheckout(input: PaymentRequest): Promise<CheckoutSession>
  getStatus(providerPaymentId: string): Promise<ProviderPaymentStatus>
  cancel?(providerPaymentId: string): Promise<void>
  refund?(input: RefundRequest): Promise<RefundResult>
}
```

`createCheckout` and `getStatus` are built (`src/lib/integrations/payment-provider.ts`, ADR-034), and so are `cancel` and `refund` (ADR-074): `refund` takes an idempotency key and answers `refunded`, `cancelled` or `refused` with the gateway's redacted answer; it is used for a late payment on an order its own payment ended, and a refusal leaves the refund for staff. Each merchant connects its own gateway account in Servana Studio. `src/server/payments/gateway.ts` picks the provider for a merchant; the order and payment domain (`src/server/payments/online.ts`) and the guest pages see only this contract, and `src/server/payments/midtrans/` is the only code that knows Midtrans. A pay-first order is saved as `pending_payment` with `payment_status = pending` and holds no stock; the transaction that verifies its payment moves it to `placed`, takes its stock and queues `push_order`.

## POS integration contract

The application consumes a provider-agnostic interface:

```ts
interface PosAdapter {
  getCapabilities(storeId: string): Promise<PosCapabilities>
  pushMenu(input: PosMenuPush): Promise<PosMenuReceipt>
  validateOrder(input: PosOrderDraft): Promise<ValidatedOrder>
  submitOrder(input: PosOrderSubmission): Promise<PosOrderReceipt>
  getOrderStatus?(posOrderId: string): Promise<PosOrderStatus>
}
```

`EsbPosAdapter` is the only module allowed to know ESB endpoint shapes. Use an adapter fixture for development until ESB's contract is provided. `pushMenu` sends the platform menu flattened to the POS's customization depth. Every outgoing request is an `integration_jobs` row with its own idempotency, and ESB codes live in `external_mappings`. A minute tick (`POST /api/internal/pos/tick`, ADR-036) runs the due jobs with the adapter each integration's config picks.
