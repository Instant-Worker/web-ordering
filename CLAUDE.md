# Project Instructions: Nostro Ordering Platform

## Product context

Build a beautiful, frictionless restaurant web ordering experience. Nostro Cafe is the launch tenant. It uses ESB POS for order fulfilment. The menu (items, prices, customisation, availability) is managed per store in our web admin and sent to ESB in flattened form (ADR-006). The product must later be configurable for other restaurant brands without forking the codebase.

The initial payment provider is Midtrans Snap, transacting in IDR. Launch with QRIS and the Indonesian payment channels activated for the merchant. Use the payment-provider interface in `docs/ARCHITECTURE.md`; no UI or order-domain code may depend directly on the Midtrans SDK.

## Required implementation defaults

- Next.js App Router, TypeScript strict mode, React Server Components by default.
- Use server-side route handlers/services for ESB, Midtrans transaction creation/status checks, payment notifications, and database operations. Browser code may receive a Snap token/client key but may never receive the Midtrans Server Key.
- PostgreSQL with SQL migrations in `db/migrations` and Kysely for queries (ADR-007). Every merchant-owned query must scope by `merchant_id` (and `store_id` where relevant). Never edit an applied migration; add a new one and run `npm run db:types`.
- Generate public restaurant URLs from a tenant slug or custom domain; do not hard-code `nostro` beyond seed/demo configuration.
- Model IDR money as integer rupiah, never JavaScript floating point. Convert to Midtrans's required representation only at the integration boundary.
- Validate externally supplied data at every boundary. Preserve raw ESB/payment events for audit and debugging, redacting secrets.
- Use idempotency keys for payment creation, payment webhooks, and ESB order submission.

## Ordering rules

- Revalidate item availability and prices immediately before a payment intent or order submission. A cart is not a reservation.
- Resolve customisation eligibility and min/max selection server-side from the menu in the database.
- Do not mark an order paid from a Snap browser callback or redirect. Accept payment state only from an authenticated Midtrans notification or a server-to-server status check, and verify order ID, gross amount, transaction status, and fraud status where applicable.
- Do not send an order to ESB until payment reaches the configured finality policy, unless a future tenant explicitly enables pay-at-counter.
- If payment succeeds but ESB submission fails, retain a `PAID_PENDING_POS` order and retry safely; do not ask the customer to pay again.

## Quality bar

- Use the installed `ui-ux-pro-max` skill for every customer-facing UI/UX task. Apply its research and design-system guidance before selecting visual patterns; keep any resulting design decisions aligned with the tenant configuration model.
- Use the installed `no-ai-slop` skill for customer-facing copy, product prose, and project documentation. Keep the writer's voice, cut generic filler, and never invent claims or menu details. Follow `docs/CONTENT_STANDARDS.md`.
- Design for a one-hand mobile journey: landing/menu → item configuration → cart → checkout → live order status.
- All interactive elements need accessible names, keyboard support, visible focus states, and sufficient contrast.
- Use real image assets supplied or licensed by the merchant. Do not invent food claims, allergy information, menu availability, or prices.
- Write tests for currency conversion, modifier rules, idempotency, payment verification, and ESB adapter mapping before/with each integration.

## Documentation discipline

Before changing an architectural decision, update `docs/DECISIONS.md`. Keep unknown third-party details explicitly marked as assumptions and do not invent ESB endpoints or payment credentials.
