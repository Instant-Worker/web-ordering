# Decisions and Roadmap

## Architecture decision records

### ADR-001: Configurable multi-merchant platform

**Status:** accepted.  Build one application with merchant/store configuration, custom domains, themes, channels, and integration credentials. Do not branch per merchant. A merchant-specific capability belongs in a feature flag, configuration schema, or adapter.

### ADR-002: ESB remains the POS authority

**Status:** partly superseded by ADR-007 (2026-09-26): the platform now owns the menu, and ESB keeps order fulfilment for stores connected to it. Original decision: ESB controls operational menu truth and order fulfilment. The platform owns customer experience, a normalised read model, cart/order audit records, and payment orchestration. Exact ESB integration details remain pending discovery.

### ADR-003: Midtrans Snap with Indonesian payment methods

**Status:** accepted for v1 planning.  Use Midtrans Snap and transact entirely in IDR. Prioritise QRIS and major Indonesian e-wallets, with virtual accounts available when enabled for the merchant. Keep Midtrans behind a provider adapter so another merchant can select Xendit or another approved gateway.

### ADR-004: Payment verification before POS submission

**Status:** accepted.  A Snap callback or redirect is insufficient. The server authenticates a Midtrans notification or performs a server-to-server status check, verifies the order ID and gross amount, then submits to ESB through a durable idempotent workflow. This prevents false confirmations and duplicate kitchen orders.

### ADR-005: Modular monolith first

**Status:** accepted.  Next.js plus a relational database is the initial deployable unit. Module boundaries and adapter contracts are preferred over premature services. Extract workers/services only when measured operational needs justify it.

### ADR-006: CI runs on a self-hosted runner with one report gate

**Status:** accepted.  Lint, typecheck, test and build run inside a single `CI Checks` job on the `webord-hetzner` self-hosted runner, so a run holds three runner slots and GitHub-hosted minutes are never billed. `CI Report` is the only check a deploy may gate on, and it fails unless the change detection and every selected suite succeeded. Test and build are selected by the changed paths: a documentation-only change skips them, while the job still runs lint and typecheck, and fails if a selected suite produced no result.
### ADR-007: The platform owns the menu, set up per store in Servana Studio

**Status:** accepted (2026-09-26).  Merchants build their menu in Servana Studio: categories, dishes, multi-level customization groups, per-store prices, schedules and availability. That menu is the source Servana Order, Servana Counter and every integration read from. A POS adapter such as ESB receives a flattened copy (one modifier level) through `external_mappings`; it no longer defines the menu. This lets stores without a POS use the platform and keeps one menu model across POS providers.

Consequences: `menu.*` data is edited only through the admin (or an import tool), with an audit trail. ESB menu import may still be offered as a one-time bootstrap, not as the ongoing source.

### ADR-008: PostgreSQL with SQL-first migrations and Kysely

**Status:** accepted (2026-09-26).  The schema lives in `db/migrations/*.sql` and is applied by `npm run db:migrate`, which records a checksum per file and refuses to run if an applied file was edited. The baseline (`0001_initial_schema.sql`) is the approved 58-table plan, which relies on CHECK constraints, triggers, a view and a function that ORM schema DSLs do not model well. Application code queries through Kysely with types generated from the live schema (`npm run db:types` writes `src/server/db/types.ts`). Database access is server-only.

### ADR-009: Names follow the schema plan

**Status:** accepted (2026-09-26).  Tables use `merchant` (the business) and `store` (one outlet). The services are named Servana Order, Servana Studio and Servana Counter (renamed from Web Ordering, Web Admin and Console by ADR-011). Every term is listed in `docs/GLOSSARY.md`. Menu tables are `dishes`, `customization_groups` and `customization_options`, because a customization option can itself point to a dish with its own groups. New code uses these names; existing `tenant*` guest-app code maps to `merchant` and is renamed when it is next touched.

The schema's order statuses (`pending_payment`, `placed`, `sent_to_pos`, `pos_failed`, ...) and the lifecycle in `ARCHITECTURE.md` will be reconciled when checkout is wired to the database.

### ADR-010: Staff sign in with email and password

**Status:** accepted (2026-09-26).  Servana Studio staff always sign in with email and password. Passwords are hashed with scrypt (parameters stored with the hash). A session is a random token in an `httpOnly` cookie scoped to `/admin`; the database keeps only its SHA-256 in `user_sessions`, so sessions can be listed and revoked, and expire after 7 days. Five failed attempts for one email within 15 minutes lock that email until the window passes; attempts are logged in `login_attempts`. A wrong password and an unknown email return the same message and take the same time. Access is per merchant through `memberships` and role permissions; `is_platform_admin` sees every merchant.

### ADR-011: Product and service names

**Status:** accepted (2026-09-26).  The platform is named **Servana**, an English name that works outside Indonesia. The services are **Servana Order** (guest web ordering: QR table, QR takeaway/dine-in, e-menu, kiosk), **Servana Studio** (staff web app at `/admin`) and **Servana Counter** (Android cashier app). "ServQR" may name the QR feature inside Servana Order, such as table standees, but not the service, because Servana Order also covers e-menu, kiosk and shared links. Merchants keep their own brand on guest pages. Code identifiers, the `web-ordering` package and repository name, routes and database names are unchanged. Assumption: only a quick web search was done; trademark, domain and app-store checks are still pending.

### ADR-012: Merchants sign up themselves, and sign-up creates a ready store

**Status:** accepted (2026-09-26). Onboarding has as few steps as possible. Anyone can open `/admin/signup` and enter a business name, their name, an email and a password. That single step creates the owner account, the merchant with default settings, an Owner role with every permission, one store named after the business with dine-in (table QR) and takeaway, and QRIS as the payment method. Everything else keeps the schema defaults and is changed later in Servana Studio. The next steps are the menu and the QR codes. AI helps fill the menu, but its output is a draft the owner approves. It never guesses prices and never adds claims such as halal, allergens or "best seller". Dish photos are the merchant's own; AI may tidy them (crop, light, background) but does not generate food images. Open sign-up has no abuse protection yet (rate limit, email verification); both are needed before public launch.

### ADR-013: Dish photos in an S3-compatible bucket (MinIO on Coolify)

**Status:** accepted (2026-09-26).  Dish photos are stored in a MinIO bucket on Servana's Coolify server, chosen over Cloudflare R2 and plain disk to keep files on infrastructure Servana already runs. Code reaches storage only through the `ObjectStorage` interface (S3 API, path-style, signed with SigV4), so moving to R2 or S3 means changing environment variables. The database keeps each photo's public URL in `dish_images`; the file key is `merchants/<merchant id>/dishes/<dish id>/<uuid>.webp`. Photos are the merchant's own: on upload the server rotates them by camera orientation, optionally crops them square and balances brightness ("rapikan otomatis"), converts to WebP and drops metadata, including GPS. A GIF or animated WebP (up to 120 frames, about 10 seconds) stays animated as a 600×600 animated WebP, cropped from the centre without brightness changes so frames do not flicker; the result must stay under 4 MB. Nothing is generated. Servana Order must show a still frame to guests who ask for reduced motion. At most six photos per dish; the first is the main photo guests see. Without storage settings, upload is off and the rest of Servana Studio works. Assumption: the bucket allows anonymous reads, or `STORAGE_PUBLIC_BASE_URL` points at a CDN or proxy in front of it; backups of the MinIO volume are Coolify's job and are not set up yet.

### ADR-014: Servana Counter works offline, tracks kitchen status per item, and closes the day

**Status:** accepted (2026-09-26).  Migration `0004` covers three Servana Counter needs left open by the schema review.

- **Offline sync.** Counter generates the uuid of every row it writes (orders, payments, table sessions, shifts, cash and stock movements, print jobs) and replays unsent rows on reconnect with `INSERT ... ON CONFLICT (id) DO NOTHING`, so a replay never duplicates an order or a stock change. `device_created_at` keeps the device clock and `synced_at` the arrival time; both are empty for rows written online. Offline order numbers carry the device code (`POS-01-0012`) because `next_queue_number` needs the server. Offline payments are cash or a standalone EDC only; a payment with a gateway integration cannot be marked offline. Each push or pull is logged in `device_sync_runs`, and a row the server refuses is kept with its payload in `device_sync_rejects` for staff to fix.
- **Kitchen status.** Each top-level order item moves `queued` > `preparing` > `ready` > `served`, or to `cancelled`. A trigger stamps each step's time (including skipped steps), refuses moving back, and cancels an item voided before it was served. Customization rows follow their item and have no status of their own. Setting `orders.status` from its items stays in application code.
- **Daily close.** `close_business_day()` writes an immutable snapshot per store and business date: totals, payments per method, orders per channel and source, per cashier, and dish sales. Everything is attributed to the business date of its order. Snapshot rows cannot be updated or deleted. An order synced after the close, or a later refund, is handled by closing the day again, which writes the next version; `latest_daily_closings` shows the current one. Cashier shifts now carry `business_date`.

New permissions: `order.kitchen`, `report.read`, `report.close_day`.

### ADR-015: Servana Order reads the menu from the database, per store and channel

**Status:** accepted (2026-09-26).  Guest pages load the merchant, store, menu and payment methods from PostgreSQL on every request, through `loadOrderPage` in `src/server/order/menu.ts`, and hand them to the guest components in the same `TenantConfig` and `MenuSnapshot` shapes the fixture used. A table QR (`/order/<slug>?t=<qr token>`) means dine in at that table; a takeaway link (`?store=<code>&channel=takeaway`) means takeaway at that store. The link is kept in an HttpOnly cookie scoped to `/order/<slug>` for 12 hours and holds only what the link held, so it is checked against the database on every page: a rotated or switched-off QR stops working at once and falls back to the plain menu link. The plain link opens the merchant's first active store (by code) with takeaway, plus dine in when the store takes dine-in orders at the counter. The menu uses the store's price and availability for the channel, the most specific option price override, stock when a dish tracks it, and hides sold-out dishes when the store says so. A required choice with no options left makes its dish sold out. A dish listed in two categories shows once, in the first. Only the first level of customizations is shown. Menu schedules and opening hours are not applied yet (store hours are configured since ADR-018). An animated photo stores a still first frame next to it (`dish_images.still_url`), which guests who ask for reduced motion see. Featured dishes and pairing rules stay empty until Servana Studio has settings for them. Without `DATABASE_URL`, development serves the bundled Nostro demo menu; production needs the database. The dev seed loads that demo menu into the database with Nostro's own photos only.

### ADR-016: Limits on sign-up and AI, and required production settings

**Status:** accepted (2026-09-26).  Sign-up allows five accounts per IP address per hour. Each merchant gets 100 AI calls per day (menu import, descriptions, customization suggestions), and `AI_DAILY_LIMIT_PER_MERCHANT` can change that number. Both are counted in `rate_events` (migration `0006`) under a per-subject advisory lock, so parallel requests cannot pass the limit together. A refused request is not counted. In production Servana Studio prints QR codes only when `ORDER_BASE_URL` is set, so a QR never carries an internal or staging address. Deleting a dish also deletes its photos from storage. Email verification at sign-up waits on an email provider, which is not chosen yet (assumption).

### ADR-017: Servana Counter API and offline command contract

**Status:** accepted (2026-09-26).  Servana Counter talks to one versioned JSON API at `/api/counter/v1`, described in `docs/COUNTER_API.md`. A device is registered for a store and gets a one-time pairing code (24 hours), which the app exchanges for a device token. A cashier then signs in with email and password on that device (ADR-010, same lockout) and gets a session for 18 hours that works only on that device. Only SHA-256 hashes of both tokens are stored. Access needs an active membership that covers the store and the `counter.access` permission; each action has its own permission (`order.create`, `order.void`, `order.discount`, `order.cancel`, `payment.take`, `shift.manage`, `stock.manage`, `table.manage`, and the existing `order.kitchen`, `store.write`, `menu.availability`, `report.read`, `report.close_day`). Migration `0007` adds them and gives them to existing Owner roles.

Every write is a command with a device-generated id, sent online as the `Idempotency-Key` header or offline in a sync push. Online and offline commands run through the same code, one transaction each, and the result is stored in `counter_commands`, so a repeated command returns the first answer and changes nothing. Rows the device creates (orders and their items, payments, shifts, table sessions, cash and stock movements, discounts, printers) use ids the device generated, as ADR-014 set out.

Offline, the device replays its commands oldest first, each with the cashier who did it and the device time. The server accepts a command only if that cashier had a live session on the device at that time and the device clock is not more than 10 minutes ahead. A refused command goes to `device_sync_rejects` with its payload and the rest carry on. An offline order keeps the prices the device charged, because the guest already paid them; the server checks that its totals add up, prices it again with the current menu, and stores the difference in `orders.offline_price_diff` for review. Offline orders are numbered with the device code (`POS-01-0001`). Printing through the server, store settings, printers and the day close need a connection.

The server prices every online order: store and channel prices, customization rules (eligibility, min/max per group, max quantity per option, depth), charge rules in their configured sequence (a store rule overrides the merchant rule with the same code), and total rounding. Pricing lives in `src/server/pricing` so Servana Order checkout can use it too. A cashier order goes to the kitchen at once (`placed`) with `payment_status` `pay_at_counter`, or `on_bill` on a table's open bill. Counter takes cash and cards on a standalone EDC (approval code required); a bill can take several payments until it is paid. Methods that need a payment gateway are refused here. Voids, discounts and cancellations need a reason and are refused once money was taken, because undoing a payment needs a refund, which Counter does not do yet. Kitchen tickets go to printers by print route (dish, then category, then the kitchen printers without routes); the server writes a `print_jobs` row with the document and the app lays it out for its paper width. Until Servana Studio has a devices page, `npm run counter:register-device` prints a pairing code.

### ADR-018: Store configuration in Servana Studio

**Status:** accepted (2026-09-26).  Ordering settings are set once for the merchant (`merchant_settings`) and a store may hold its own value for any of them (`store_settings`, null means "follow the merchant"); `effective_store_settings` (migration `0008`) is what the ordering and cashier code read. One list, `src/server/settings/fields.ts`, defines each setting's label, type and range, and drives parsing, saving and the Studio form. Rules that span settings (OTP needs a phone number; a WhatsApp receipt needs a phone number, an email receipt an email; without guest checkout guests need a phone number or email) are checked on the values a store actually uses, so a merchant change that would break one store is refused with that store's name. A store save carries the `version` it was loaded with and is refused if someone saved in between, instead of overwriting their change. Two settings (customization depth, tracking consent) are merchant-only. Staff limited to some stores (`membership_stores`) see and change only those stores, and cannot add stores or change merchant defaults. Opening hours are ranges per weekday, up to four a day; a close time before the open time runs past midnight, and overlaps are checked around the whole week. No hours at all means always open. A closure date closes the whole local day. A pause stops guest orders for 30 minutes to 4 hours, or until resumed, and never longer than 7 days. Dine in can take orders by table QR or at the counter; open bill is dine in with table QR only. Every change is written to `settings_audit_log`.

### ADR-019: CRM and loyalty as a separate module in the same app

**Status:** accepted (2026-09-26).  CRM (member profiles, points, tiers, vouchers, segments, WhatsApp/email campaigns and automations, recommendations) lives in `src/server/crm/` with its own tables in migration `0020`. The tables are in the `public` schema with a `crm_` prefix rather than a separate Postgres `crm` schema, because the migrator, `db:types` and the test reset all work on `public`; the boundary is kept in code instead. CRM code sees only `CrmTables` (the `crm_*` subset of the generated types, through `crmDb()`), CRM tables have no foreign keys to ordering tables, and only `src/server/crm-bridge/` reads ordering tables. Moving CRM to its own schema or database later means moving those tables and the bridge, not rewriting CRM.

Orders reach CRM through the outbox: triggers on `orders` and `refunds` queue an `order.changed` event, and the relay builds a full order snapshot and applies it. Applying is state-based and idempotent, so replays and out-of-order events land on the same result; the relay collapses all queued events of one order into one apply, and retries a failing order up to 10 times without blocking the rest. A guest who gives a phone number or email becomes a member of that merchant; members never cross merchants. Points are lots used first-in first-out, each with its own expiry, and a redemption holds points for 15 minutes until the order is paid. Points returned after a cancellation keep the latest expiry of the lots they came from, with at least 30 days left, so a cancellation cannot renew old points. Tier and recency windows count by the order time. Money is integer rupiah throughout.

Promotional messages need recorded consent per channel (UU PDP); transactional ones do not. Every send has a dedupe key, so a campaign or automation reaches a member at most once per occasion, and a fixed share of each campaign audience is held out to measure lift. Sending goes through `MessageSender`; until a WhatsApp or email provider is connected, messages stay queued (`CRM_MESSAGE_SENDER=fake` marks them sent, outside production only). Recommendations use rules the merchant sets first, then each member's habits, then items bought together, then best sellers, always filtered to what the store sells right now; scores are computed nightly in SQL, and no AI provider is called yet. A scheduler calls `POST /api/internal/crm/tick` every minute with `CRM_CRON_SECRET`; it runs the relay, hold release, expiry, campaigns, automations, delivery and the nightly scores, and overlapping calls are safe (row locks, `SKIP LOCKED` claims and unique dedupe keys). Each step runs on its own, so a failing one is reported (the route answers 500) while the others still run; the provider is called outside any transaction, with the message id as its idempotency key. An erased member's old orders stay with the erased profile, so a late refund never rebuilds the person.

### ADR-020: Payment methods, charges and rounding in Servana Studio

**Status:** accepted (2026-09-26).  The merchant switches payment methods on and records each gateway fee (percent as text with two decimals, fixed rupiah, and whether the guest pays it); fees never pass through a float. A store with no rows of its own offers every method the merchant has on. A store with its own list shows only the listed methods, in its order, per channel and between optional amounts. Any save that would leave an enabled pay-per-order channel at an active store with no online method is refused with the store's name. Taxes, service charge and other charges are `charge_rules` rows applied in `sequence` order, each with its own base (subtotal, after discount, or running total), percent (three decimals, as text) or fixed amount, channels and rounding. Only a tax can be included in menu prices. A store changes a merchant rule with a row of the same code (amount, on/off, channels); type and base stay the merchant's, and reordering or deleting a merchant rule moves or deletes the store versions too. The rounding of the final total is one `merchant_rounding` row per merchant and per store (unique since migration `0010`). Staff limited to some stores change only those stores' lists and versions. Counter's pricing module (`src/server/pricing/`, ADR-017) evaluates these rows; Studio's example receipts call the same `computeOrderTotals`, so what staff see is what checkout and Counter charge.

### ADR-021: Featured dishes, "goes well with" and menu schedules

**Status:** accepted (2026-09-26).  Featured dishes (`featured_dishes`, migration `0011`) are an ordered list of up to 12 items for all stores, and a store may hold its own list; a store with no rows shows the merchant list. Servana Order shows featured dishes first and offers them first in the cart. "Goes well with" (`pairing_rules`) is merchant-wide: when the cart holds a dish from one category, the guest is offered dishes from up to four other categories. Menu schedules (`menu_schedules`) use the same weekly ranges as opening hours (ADR-018) on a category or a dish; a store's own schedule replaces the merchant's for that category or dish, and no schedule means always available. Servana Order hides a category outside its schedule and shows an off-schedule dish as unavailable, both in the store's timezone. `storeOrderingState` combines pause, web ordering mode, opening hours, last order before closing and today's closures into one answer ("order" or "view only", open or closed, with a reason) that the guest page and checkout read. Staff limited to some stores change only their stores' featured lists and schedules, and cannot change pairings.

### ADR-022: Servana Counter is a Next.js app in an Android shell, with one printer contract

**Status:** accepted (2026-09-26, chosen by the product owner over a fully native Kotlin app).  The Counter screens are built with Next.js in this repository, next to Servana Order, so they share components, motion tokens and the ordering flow. A thin Android shell (Kotlin, hosting a WebView) adds only what a browser cannot do: printers, the cash drawer, and encrypted storage for the device token and the print journal. It exposes them to the web app as `window.ServanaCounterNative` (`src/lib/printing/bridge.ts`). The server API stays as ADR-017 describes.

Printing has one contract for every printer. The web app lays a document out once (`src/lib/printing/layout.ts`) and encodes it as ESC/POS (`escpos.ts`); the shell sends the bytes, or builds the job from the same layout blocks, through one driver per SDK: `escpos` (generic Bluetooth, LAN and USB printers such as Xprinter, Rongta, Gprinter and Panda), `sunmi` (built-in, `com.sunmi:printerx`), `epson` (ePOS SDK for Android), `star` (StarXpand) and `imin` (built-in). Migration `0012` stores the driver and whether a cash drawer hangs off the printer. Every SDK error is mapped to one list of problems (`errors.ts`), each with an Indonesian title, what the cashier should do, and whether the app retries by itself, after the problem is fixed, or not at all. The Counter screen shows every problem until it is solved.

A ticket must neither go missing nor print twice. A device claims a job on the server before printing it, with a two-minute lease, so two devices never print the same job; only the current attempt of the device holding it can report the outcome. The device writes each step to a journal before taking it, and claims and reports carry idempotency keys kept in that journal. The shell reports `failed` only when it knows nothing reached the paper, and the app retries only those jobs, with a growing wait (2, 5, 10, 30, then every 60 seconds) or once the printer says it is ready again. When data may have reached the printer without a confirmation (a lost connection mid-job, a crash, an expired lease) the job becomes `uncertain` and waits for the cashier: "it printed", "print again" (the copy says CETAK ULANG), cancel, or move to another printer. The printer's status is read before claiming, so a printer without paper is not sent the job. Assumption: exact SDK behaviour on every model must still be checked on real Sunmi, Epson, Star, iMin and generic printers.

### ADR-023: One brand, applied on every surface

**Status:** accepted (2026-09-26).  A merchant has one brand (`merchant_brand`, migration `0013`): a brand name (the merchant name when empty), a tagline, three colours (primary, secondary, accent), a display font from four loaded in the root layout, a wide logo, a square mark and a one-colour receipt logo, a guest salutation, a receipt header, and Instagram, TikTok, WhatsApp, website and Google Maps links. Each store may have its own cover photo (`stores.cover_url`). `src/lib/brand/palette.ts` turns the three colours into one set of `--brand-*` variables that Servana Order, Studio's merchant pages, Servana Counter (through `GET me` and the sync snapshot) and CRM all read. Text on a colour uses white or near-black, whichever reads better, and the primary used for small text and white-text buttons is darkened only as far as WCAG AA (4.5:1) needs; the colour as chosen stays available for large fills, and Studio shows the adjustment. Logos are trimmed and resized, never redrawn; SVG is refused because it can carry scripts. The receipt logo is converted to a two-colour bitmap 384 dots wide for thermal printers. The brand is merchant-wide, so staff limited to some stores cannot change it, though they can change their stores' cover photos. Saving the brand form carries the version it was loaded with; image changes do not move the version. The guest page keeps the colours a merchant set earlier in `merchant_settings.extra.theme`, which the migration carries over. Studio's own header and sign-in page keep the Servana mark.

### ADR-024: Staff join by invite link, and nobody hands out more than they hold

**Status:** accepted (2026-09-26).  Staff join a merchant through an invite link made in Studio (`staff_invites`, migration `0014`). Sending email is a third-party integration, so the platform only makes the link and the owner shares it by WhatsApp, chat or in person. The link carries a random token; only its SHA-256 is stored, it works for the one email it was made for, and it expires after seven days. A new link for the same email replaces the open one. A new person sets a name and password on the invite page; someone who already has a Servana account signs in with the invited email and accepts. Every merchant starts with Owner (fixed, every permission) plus Manajer toko, Kasir and Dapur, which are ordinary roles the owner can change or delete. A staff manager can only give a role whose permissions they hold, only manage members whose role is no stronger than theirs, and, when limited to some stores, only give those stores. Nobody changes their own role, stores or access, or edits the role they hold, so the last owner cannot lock the merchant out. Disabling a member, or narrowing their role or stores, signs them out of Servana Counter at once; Studio already reads only active memberships. A role is deleted only when no member holds it and no invite ever used it.

### ADR-028: Guest orders are saved on the server; only counter and open-bill channels take them until online payment exists

**Status:** accepted (2026-09-26).  Servana Order saves guest orders through `POST /order/{merchant}/orders` (`src/server/order/place.ts`). The store, table and channel come from the link the guest scanned (the entry cookie), never from the request body. A table QR that was rotated or switched off is refused, so an order never silently loses its table. The server checks the order the same way Servana Counter does, with Counter's line builder and the shared pricing:
- the store's e-menu mode, pause, closure days, opening hours and "last order before close";
- whether the channel is on, and its minimum order;
- each dish's availability, schedule and stock;
- every customization level against the menu in the database;
- the store's charge rules and rounding.

Checkout first asks `POST /order/{merchant}/orders/quote` for the server's total. It then sends that total as `expectedGrandTotal`, and any difference is refused as `price_changed` so the guest sees the new total first. Each checkout carries a browser-made idempotency key. A repeat, or two taps that race, returns the one order saved under `UNIQUE (store_id, idempotency_key)`.

What happens next depends on the store's payment timing:
- **`pay_at_counter`:** the order is `placed` with `payment_status = pay_at_counter`.
- **`open_bill`** from a table QR: the order joins that table's open bill (`on_bill`), and the bill is opened if needed.
- **`pay_per_order`:** refused with `online_payment_unavailable` until the Midtrans adapter lands. An unpaid order must not reach the kitchen.

After the transaction commits, the order is queued for the POS push and for kitchen tickets through Counter's `queueKitchenTicketsForOrder`, once per new order. A replay never prints again. Guest orders have `source` `web` or `qr_table`, no device and no cashier. Stock is taken under a row lock, as on Counter. The status page reads the order by its random id through `GET /order/{merchant}/orders/{id}`, scoped to the merchant, and shows only the order number, status, lines and totals.

## Delivery roadmap

### Phase 0 — Alignment and access

Confirm room-service flow, ownership of refunds and support, ESB OMS access, test store, supported data fields, Nostro's Midtrans account/onboarding status, activated payment channels, fee policy, and sandbox credentials.

### Phase 1 — Foundation

Create the Next.js application, database migrations, merchant/store resolution, merchant theme tokens, seed Nostro fixture, authentication for Servana Studio and Servana Counter, observability, and automated test setup.

Then build Servana Studio at `/admin`: staff sign-in and roles, menu setup (categories, dishes, multi-level customization, per-store prices and availability), and store configuration (channels, payment methods, tax and service charge rules, opening hours, tables).

### Phase 2 — Menu and ordering vertical slice

Implement the menu read path from the database, ESB integration interface plus fixture, guest menu/dish/cart UX, customization validation, order status, and mock POS push. Ensure responsive accessibility before visual polish is considered complete.

### Phase 3 — Midtrans payment vertical slice

Implement server-created Snap transactions, QRIS/e-wallet sandbox checkout, authenticated notification processing, status verification, expiry/retry states, reconciliation events, refunds/manual review hooks, and recovery of paid orders whose POS push failed (`pos_failed`). Test all failure-matrix paths.

### Phase 4 — ESB production integration

Implement real menu push (flattened), checkout validation, order push, status/webhook ingestion, idempotency, operational alerts, and reconciliation tools using the confirmed ESB contract.

### Phase 5 — Pilot and expansion

Launch at one Nostro store with instrumentation, staff playbook, and an incident/refund process. Then prove a second merchant and a second payment integration can be added without forking the ordering experience.

## Definition of ready to build

- The unresolved decisions in `docs/PRODUCT.md` have owners and answers.
- ESB provides a test environment/credentials and an agreed payload contract.
- Nostro has an activated Midtrans account, approved payment channels, production credentials, settlement ownership, and a documented refund policy.
- A brand kit and licensed food imagery are available for Nostro.
