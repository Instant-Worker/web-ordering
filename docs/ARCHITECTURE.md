# Architecture

## Recommended shape

Start as a modular Next.js application and relational database, not microservices. Keep provider integrations behind ports so the application can evolve without coupling the customer experience to ESB or Midtrans SDK details.

## Design-system practice

All customer-facing UI/UX work must use the installed [`ui-ux-pro-max`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) skill as its design research and implementation guide. It informs visual direction, interaction patterns, component composition, responsive behaviour, and accessibility checks; it does **not** override this platform’s tenant configuration, POS truth, payment-safety rules, or the merchant’s licensed brand assets.

The resulting interface should be implemented as themeable tokens and reusable primitives (for example: type scale, colour roles, spacing, surfaces, buttons, cart controls, item cards, modifier controls, checkout steps, and status states). A Nostro visual treatment belongs in tenant configuration and assets, so a second merchant receives a distinct experience without duplicated UI code.

Use the installed [`no-ai-slop`](https://github.com/petergyang/no-ai-slop) skill for product copy and documentation. Copy is part of the tenant content layer: the platform supplies structure and safe defaults, while each merchant supplies its own voice and approved facts. The rules in `docs/CONTENT_STANDARDS.md` apply to menus, checkout instructions, empty states, errors, confirmations, onboarding, and project documentation.

```
Guest web app (Next.js)
       │ HTTPS
Order application ── PostgreSQL
       │                 ├─ tenants, locations, configuration
       │                 ├─ menu snapshots, carts, orders
       │                 └─ payment intents/attempts, event ledger
       ├─ POS adapter: ESB OMS/API
       └─ Payment adapter: Midtrans Snap
                         └─ QRIS / e-wallet / virtual account / card rails
```

### Suggested modules

| Module | Responsibility |
| --- | --- |
| `tenancy` | Resolve hostname/slug, location, theme, feature flags, and configuration. |
| `catalog` | Normalise ESB menus into a versioned internal read model and enforce item/modifier rules. |
| `ordering` | Cart validation, IDR pricing, order lifecycle, and POS submission orchestration. |
| `payments` | Provider-neutral intents/attempts, checkout sessions, server-side payment verification, refunds/manual review. |
| `integrations/esb` | ESB request/response mapping, authentication, sync, retries, and capability isolation. |
| `integrations/midtrans` | Snap token creation, status mapping, notification verification, refunds, and reconciliation. |
| `operations` | Audit trail, reconciliation, alerts, support tools, and retries. |

## Multi-tenant data model

All merchant business tables contain `tenant_id`; location-scoped data also contains `location_id`. Scope database access through a tenant-aware repository/service and enforce database row-level security when the deployment model supports it.

Core entities: `Tenant`, `Location`, `ServiceMode`, `MenuSnapshot`, `MenuItem`, `ModifierGroup`, `ModifierOption`, `Cart`, `Order`, `OrderLine`, `PaymentIntent`, `PaymentAttempt`, `IntegrationEvent`, and `PosSubmission`.

Menu snapshots are immutable versions. A cart records the menu snapshot and chosen modifier option IDs, but checkout revalidates against the latest eligible data. Store the exact price, tax, service charge, quote, and configuration used to create an order.

## Critical order lifecycle

```
DRAFT → CHECKOUT_PENDING → PAYMENT_AWAITING
                              │
                 expired/failed ─→ PAYMENT_FAILED
                              │ verified
                              ▼
                       PAID_PENDING_POS ─→ POS_SUBMITTED → ACCEPTED → FULFILMENT STATES
                              │ failed after retries
                              ▼
                         POS_EXCEPTION (operator reconciliation)
```

Payment state is not inferred from order state. A payment attempt is verified separately, then the order transition is written atomically with an outbox/retry job for ESB submission.

## Midtrans payment design

Use Midtrans Snap for the launch integration. Our branded application owns menu, cart, customer context, totals, and the transition into checkout; Snap owns the payment-method selection and sensitive payment interaction. QRIS and mobile e-wallets are the priority methods, with virtual accounts and cards enabled only when approved by the merchant.

The server creates a `PaymentIntent` and a unique, immutable Midtrans `order_id` after revalidating the cart. It then creates a Snap transaction using the exact IDR gross amount and line-item breakdown. The browser receives only the Snap token and approved public configuration.

Snap callbacks and redirect query parameters are presentation signals only. A server notification handler must authenticate the notification and idempotently store the raw event, then verify all of the following before marking the payment successful:

1. the Midtrans `order_id` maps to exactly one payment intent;
2. the IDR `gross_amount` equals the stored final order total;
3. the provider transaction ID has not been applied to another attempt;
4. the transaction status represents successful payment; and
5. fraud status is acceptable for channels that provide it.

When notification authenticity or state is uncertain, fetch transaction status from Midtrans server-to-server before transitioning the order. Only a verified payment can move the order to `PAID_PENDING_POS`. Use Midtrans sandbox fixtures until merchant onboarding and production activation are complete.

Keep the domain behind a provider-neutral contract so future tenants may select another Indonesian gateway:

```ts
interface PaymentProvider {
  createCheckout(input: PaymentRequest): Promise<CheckoutSession>
  getStatus(providerPaymentId: string): Promise<ProviderPaymentStatus>
  cancel?(providerPaymentId: string): Promise<void>
  refund?(input: RefundRequest): Promise<RefundResult>
}
```

## POS adapter contract

The application consumes a provider-agnostic interface:

```ts
interface PosAdapter {
  getCapabilities(locationId: string): Promise<PosCapabilities>
  syncMenu(input: MenuSyncRequest): Promise<MenuSnapshot>
  validateOrder(input: PosOrderDraft): Promise<ValidatedOrder>
  submitOrder(input: PosOrderSubmission): Promise<PosOrderReceipt>
  getOrderStatus?(posOrderId: string): Promise<PosOrderStatus>
}
```

`EsbPosAdapter` is the only module allowed to know ESB endpoint shapes. Use an adapter fixture for development until ESB's contract is provided. Every outgoing request has an application idempotency key that maps to a durable `PosSubmission` record.
