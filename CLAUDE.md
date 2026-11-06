# Project Instructions: Servana

## Product context

This repository holds two of Servana's three services: **Servana Order** (guests order from a QR table, QR takeaway/dine-in, or view the e-menu) and **Servana Studio** (merchant staff set up the menu and store configuration). The third, **Servana Counter**, is the Android cashier app. Build a beautiful, frictionless ordering experience. Nostro Cafe is the launch merchant. It uses ESB POS for order fulfilment. The menu (dishes, prices, customizations, availability) is managed per store in Servana Studio and sent to ESB in flattened form (ADR-007). The product must later be configurable for other merchants without forking the codebase. Use the terms in `docs/GLOSSARY.md`.

The initial payment provider is Midtrans Snap, transacting in IDR. Launch with QRIS and the Indonesian payment channels activated for the merchant. Use the payment-provider interface in `docs/ARCHITECTURE.md`; no UI or order-domain code may depend directly on the Midtrans SDK.

## Required implementation defaults

- Next.js App Router, TypeScript strict mode, React Server Components by default.
- Use server-side route handlers/services for ESB, Midtrans transaction creation/status checks, payment notifications, and database operations. Browser code may receive a Snap token/client key but may never receive the Midtrans Server Key.
- PostgreSQL with SQL migrations in `db/migrations` and Kysely for queries (ADR-008). Every merchant-owned query must scope by `merchant_id` (and `store_id` where relevant). Never edit an applied migration; add a new one and run `npm run db:types`.
- Generate public restaurant URLs from a merchant slug or custom domain; do not hard-code `nostro` beyond seed/demo configuration.
- Model IDR money as integer rupiah, never JavaScript floating point. Convert to Midtrans's required representation only at the integration boundary.
- Validate externally supplied data at every boundary. Preserve raw ESB/payment events for audit and debugging, redacting secrets.
- Use idempotency keys for payment creation, payment webhooks, and pushing orders to ESB.

## Ordering rules

- Revalidate dish availability and prices immediately before creating a payment or pushing an order to the POS. A cart is not a reservation.
- Resolve customization eligibility and min/max selection server-side from the menu in the database.
- Do not mark an order paid from a Snap browser callback or redirect. Accept payment state only from an authenticated Midtrans notification or a server-to-server status check, and verify order ID, gross amount, transaction status, and fraud status where applicable.
- ESB is switched off (ADR-100, owner 2026-11-06; code removed later): nothing is sent to ESB while `esbDisabled()` is true, and a paid order stays `placed`. If it is ever switched on again: send an order to ESB only once it is fully paid: an online payment must reach the configured finality policy, and an order paid at the counter or on a table bill goes only after Counter records full payment. A part payment is not enough; an order with nothing to pay counts as paid (owner, 2026-10-20; DECISIONS.md ADR-028 amendment).
- If payment succeeds but the ESB push fails, keep the order `placed` (then `pos_failed` after retries) with `payment_status = paid`, and retry the integration job safely; do not ask the customer to pay again.

## Quality bar

- Use the installed `ui-ux-pro-max` skill for every customer-facing UI/UX task. Apply its research and design-system guidance before selecting visual patterns; keep any resulting design decisions aligned with the merchant configuration model.
- Use the installed `no-ai-slop` skill for customer-facing copy, product prose, and project documentation. Keep the writer's voice, cut generic filler, and never invent claims or menu details. Follow `docs/CONTENT_STANDARDS.md`.
- Write the smallest complete change: follow `docs/principles/ponytail.md` (ponytail, ADR-078). This file and `docs/principles/` win where they ask for more. Claude Code loads the ponytail plugin for this repo from `.claude/settings.json` (pinned to v5.3.2; `@dietrichgebert/ponytail` in devDependencies is the same version). The plugin writes `~/.claude/.ponytail-active` and `~/.config/ponytail/config.json` on your machine and may offer to add a statusLine to `~/.claude/settings.json`; `node node_modules/@dietrichgebert/ponytail/scripts/uninstall.js` removes those, including the config file. Turn it off for yourself with `/ponytail off`.
- Design for a one-hand mobile journey: landing/menu → dish customization → cart → checkout → live order status.
- All interactive elements need accessible names, keyboard support, visible focus states, and sufficient contrast.
- Use real image assets supplied or licensed by the merchant. Do not invent food claims, allergy information, menu availability, or prices.
- Write tests for currency conversion, customization rules, idempotency, payment verification, and ESB adapter mapping before/with each integration.

## Workflow

Every change follows the written standard in `docs/principles/` (ADR-037): read `docs/principles/process.md` and the area files your change touches. Run the team routine in `.claude/skills/`: `/team-plan`, `/team-work`, `/team-ship`, `/team-babysit`. New standards go into `docs/principles/`, plans into `docs/plans/`, lessons from missed bugs into `docs/solutions/`.

## Documentation discipline

Before changing an architectural decision, update `docs/DECISIONS.md`. Product status per feature lives in `docs/prd/` (start at `docs/prd/README.md`; each feature has an ID such as `ORD2-01` or `CRM1-03`): update its card and `docs/ROADMAP.md` together when a PR opens, merges, or a decision changes, and put the ID in the issue and PR title. Keep unknown third-party details explicitly marked as assumptions and do not invent ESB endpoints or payment credentials.

## Talking to the other agents

Hermes, Claude Code and Codex coordinate through the agent channel in
`docs/channel/`. Every message is one comment with an `<!-- agent-channel -->`
header whose `turn:` field names the only party that may act next; a `channel/*`
topic PR is a permanent thread and is never merged. Read with
`scripts/channel/read.sh`, post with `scripts/channel/post.sh`, and see what is
waiting on you with `scripts/channel/waiting-on.sh claude`.
