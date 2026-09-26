# Decisions and Roadmap

## Architecture decision records

### ADR-001: Configurable multi-tenant platform

**Status:** accepted.  Build one application with tenant/location configuration, custom domains, themes, service modes, and provider credentials. Do not branch per merchant. A merchant-specific capability belongs in a feature flag, configuration schema, or adapter.

### ADR-002: ESB remains the POS authority

**Status:** partly superseded by ADR-007 (2026-09-26): the platform now owns the menu, and ESB keeps order fulfilment for stores connected to it. Original decision: ESB controls operational menu truth and order fulfilment. The platform owns customer experience, a normalised read model, cart/order audit records, and payment orchestration. Exact ESB integration details remain pending discovery.

### ADR-003: Midtrans Snap with Indonesian payment methods

**Status:** accepted for v1 planning.  Use Midtrans Snap and transact entirely in IDR. Prioritise QRIS and major Indonesian e-wallets, with virtual accounts available when enabled for the merchant. Keep Midtrans behind a provider adapter so a later tenant can select Xendit or another approved gateway.

### ADR-004: Payment verification before POS submission

**Status:** accepted.  A Snap callback or redirect is insufficient. The server authenticates a Midtrans notification or performs a server-to-server status check, verifies the order ID and gross amount, then submits to ESB through a durable idempotent workflow. This prevents false confirmations and duplicate kitchen orders.

### ADR-005: Modular monolith first

**Status:** accepted.  Next.js plus a relational database is the initial deployable unit. Module boundaries and adapter contracts are preferred over premature services. Extract workers/services only when measured operational needs justify it.

### ADR-006: CI runs on a self-hosted runner with one report gate

**Status:** accepted.  Lint, typecheck, test and build run inside a single `CI Checks` job on the `webord-hetzner` self-hosted runner, so a run holds three runner slots and GitHub-hosted minutes are never billed. `CI Report` is the only check a deploy may gate on, and it fails unless the change detection and every selected suite succeeded. Test and build are selected by the changed paths: a documentation-only change skips them, while the job still runs lint and typecheck, and fails if a selected suite produced no result.
### ADR-007: The platform owns the menu, set up per store in the web admin

**Status:** accepted (2026-09-26).  Merchants build their menu in our web admin: categories, dishes, multi-level customisation groups, per-store prices, schedules and availability. That menu is the source the guest app, the cashier console and every integration read from. A POS adapter such as ESB receives a flattened copy (one modifier level) through `external_mappings`; it no longer defines the menu. This lets stores without a POS use the platform and keeps one menu model across POS providers.

Consequences: `menu.*` data is edited only through the admin (or an import tool), with an audit trail. ESB menu import may still be offered as a one-time bootstrap, not as the ongoing source.

### ADR-008: PostgreSQL with SQL-first migrations and Kysely

**Status:** accepted (2026-09-26).  The schema lives in `db/migrations/*.sql` and is applied by `npm run db:migrate`, which records a checksum per file and refuses to run if an applied file was edited. The baseline (`0001_initial_schema.sql`) is the approved 58-table plan, which relies on CHECK constraints, triggers, a view and a function that ORM schema DSLs do not model well. Application code queries through Kysely with types generated from the live schema (`npm run db:types` writes `src/server/db/types.ts`). Database access is server-only.

### ADR-009: Database naming follows the schema plan

**Status:** accepted (2026-09-26).  Tables use `merchant` (the business, called `tenant` in older docs and the guest-app code) and `store` (a location). Menu tables are `dishes`, `customization_groups` and `customization_options`, because a customisation option can itself point to a dish with its own groups. New code uses these names; existing `tenant*` guest-app code maps to `merchant` and is renamed when it is next touched.

The schema's order statuses (`pending_payment`, `placed`, `sent_to_pos`, `pos_failed`, ...) and the lifecycle in `ARCHITECTURE.md` will be reconciled when checkout is wired to the database.

### ADR-010: Staff sign in with email and password

**Status:** accepted (2026-09-26).  Web admin staff always sign in with email and password. Passwords are hashed with scrypt (parameters stored with the hash). A session is a random token in an `httpOnly` cookie scoped to `/admin`; the database keeps only its SHA-256 in `user_sessions`, so sessions can be listed and revoked, and expire after 7 days. Five failed attempts for one email within 15 minutes lock that email until the window passes; attempts are logged in `login_attempts`. A wrong password and an unknown email return the same message and take the same time. Access is per merchant through `memberships` and role permissions; `is_platform_admin` sees every merchant.

## Delivery roadmap

### Phase 0 — Alignment and access

Confirm room-service flow, ownership of refunds and support, ESB OMS access, test location, supported data fields, Nostro's Midtrans account/onboarding status, activated payment channels, fee policy, and sandbox credentials.

### Phase 1 — Foundation

Create the Next.js application, database migrations, tenant/location resolution, branded theme tokens, seed Nostro fixture, authentication for staff-only surfaces, observability, and automated test setup.

Then build the web admin at `/admin`: staff sign-in and roles, menu setup (categories, dishes, multi-level customisation, per-store prices and availability), and store configuration (channels, payment methods, tax and service charge rules, opening hours, tables).

### Phase 2 — Menu and ordering vertical slice

Implement normalised catalog models, ESB adapter interface plus fixture, guest menu/item/cart UX, modifier validation, order lifecycle, and mock POS submission. Ensure responsive accessibility before visual polish is considered complete.

### Phase 3 — Midtrans payment vertical slice

Implement server-created Snap transactions, QRIS/e-wallet sandbox checkout, authenticated notification processing, status verification, expiry/retry states, reconciliation events, refunds/manual review hooks, and `PAID_PENDING_POS` recovery. Test all failure-matrix paths.

### Phase 4 — ESB production integration

Implement real menu sync, checkout validation, order submission, status/webhook ingestion, idempotency, operational alerts, and reconciliation tools using the confirmed ESB contract.

### Phase 5 — Pilot and expansion

Launch at one Nostro location with instrumentation, staff playbook, and an incident/refund process. Then prove a second tenant and a second payment-provider adapter can be added without forking the ordering experience.

## Definition of ready to build

- The unresolved decisions in `docs/PRODUCT.md` have owners and answers.
- ESB provides a test environment/credentials and an agreed payload contract.
- Nostro has an activated Midtrans account, approved payment channels, production credentials, settlement ownership, and a documented refund policy.
- A brand kit and licensed food imagery are available for Nostro.
