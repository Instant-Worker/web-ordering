# Telemetry

Servana sends errors to [Sentry](https://sentry.io) and product events and feature flags to [PostHog](https://posthog.com) (ADR-029). This page lists every event, what it carries, and what never leaves Servana.

## Setup

Both tools are optional. With no keys set, neither SDK starts and every telemetry call does nothing, so development, CI and tests need no accounts.

| Variable | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SENTRY_DSN` | build and runtime | Sentry project for the browser and the server. |
| `SENTRY_DSN` | runtime, server | Overrides the DSN on the server only. |
| `SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | runtime / build | Defaults to `production` or `development` from `NODE_ENV`. |
| `SENTRY_TRACES_SAMPLE_RATE`, `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` | runtime / build | Share of requests traced, 0 to 1. Default 0.1; an invalid value falls back to 0.1. |
| `SENTRY_AUTH_TOKEN` | build, secret | Uploads source maps so stack traces show real code. Maps are deleted from the build after upload. Without it the build makes no call to Sentry. |
| `SENTRY_ORG`, `SENTRY_PROJECT` | build | Default to Servana's account on sentry.io: org `pt-mitra-harmoni-solusidno`, project `servana`. Set only to report somewhere else. |
| `NEXT_PUBLIC_POSTHOG_KEY` | build and runtime | PostHog project key. It can only send events, so it is safe in the browser. |
| `NEXT_PUBLIC_POSTHOG_HOST` | build and runtime | PostHog region or a reverse proxy on the merchant-facing domain. Default `https://us.i.posthog.com`. |
| `POSTHOG_SECRET_KEY` | runtime, server, secret | Optional. Lets the server evaluate flags locally instead of asking PostHog on each check. |

`NEXT_PUBLIC_*` values are built into browser code, so the Docker build needs them as build arguments, not only as container variables. On production, `scripts/deploy-coolify.sh` reads them from the running container and passes them as build arguments: the Sentry DSN and environment are required, while `SENTRY_AUTH_TOKEN`, `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` are passed when set. A new value therefore takes effect only on a deploy that runs after the app has restarted with it: set it on the Coolify app, let the app restart, then deploy again. `POSTHOG_SECRET_KEY` is read only by the server at runtime, so it stays a container variable and must not be added to the build-argument list, where it would end up in the image's build history. The key lists live in `scripts/build-args.sh` (`DEFAULT_BUILD_ARG_KEYS`, `DEFAULT_OPTIONAL_BUILD_ARG_KEYS`).

Browser errors are sent to `/monitoring` on the app's own domain, so ad blockers do not drop them. The route handler (`src/app/monitoring/route.ts`) forwards an envelope only when it names our own DSN, and refuses bodies over 1 MB, so it cannot relay events into another Sentry project.

### Connecting the Sentry project

Servana does not use `npx @sentry/wizard`. The wizard writes its own `sentry.*.config.ts` files with `sendDefaultPii: true` and session replay, which would undo the privacy rules below; everything else it sets up is already here. Instead:

1. In Sentry (org `pt-mitra-harmoni-solusidno`, project `servana`, EU data region: events go to `*.ingest.de.sentry.io`), copy the DSN from Settings → Client Keys. The DSN only lets a client send events, so it is not a secret, but it stays in the environment rather than in code so development and CI send nothing.
2. In Settings → Auth Tokens, create an organization token (scope: project releases and source maps).
3. In Coolify, set `NEXT_PUBLIC_SENTRY_DSN` and `SENTRY_AUTH_TOKEN` as variables on the `servana` app. The image is built on the VPS by `scripts/deploy-coolify.sh`, which reads build arguments from the running container: the DSN is required, the token is passed only when set. So the first deploy after adding the token runs without it (the container does not have it yet); every deploy after that uploads source maps. The token is the only Sentry value to set because the org and project fall back to the `next.config.ts` defaults above; a different org or project needs `SENTRY_ORG` and `SENTRY_PROJECT` added to the script's build arguments too. The script also passes the commit as `SENTRY_RELEASE`, so the uploaded release and the release on every event are the same commit; leave `SENTRY_RELEASE` and `NEXT_PUBLIC_SENTRY_RELEASE` unset on the app. With a token set, only a Sentry outage (no answer at all, such as a network, DNS or TLS failure, or a 5xx, 408 or 429) lets the build continue, with a warning; any other upload failure, such as a refused token (401/403), a release the token may not create (400/422), an artifact bundle Sentry refused to assemble, invalid options or a failed map delete, fails the build, and so the deploy, instead of shipping image after image whose maps are gone. An outage costs that one release its maps rather than blocking an unrelated deploy (`src/lib/telemetry/source-map-upload.ts`). For a local build, the token can go in `.env.sentry-build-plugin`, which git ignores.
4. Deploy, then check Sentry: a build shows a new release with source maps, and the first error appears under Issues.

## Where the code lives

- `src/instrumentation-client.ts` starts Sentry and PostHog in the browser. PostHog loads only when its key is set.
- `src/instrumentation.ts` starts Sentry on the server and edge runtimes and reports every error a page, route handler or server action throws (`onRequestError`).
- `src/app/global-error.tsx` reports crashes no nearer boundary caught and offers a reload.
- `src/lib/telemetry/events.ts` is the event catalogue. `track()` and `trackServer()` accept only names from it, with the properties it declares.
- `src/lib/telemetry/browser.ts`: `track`, `setTelemetryContext`, `identifyStaff`, `forgetStaff`, `reportError`.
- `src/server/telemetry/posthog.ts`: `trackServer`, `isFlagEnabled`, `captureServerError`, `captureServerMessage`. None of them throws.
- `src/server/telemetry/staff.ts` records Studio and CRM form actions; `src/server/telemetry/counter.ts` records Counter commands.
- `src/lib/telemetry/scrub.ts` removes personal data from events, URLs and Sentry reports.

## Personal data

Nothing that names or reaches a person goes to either tool: no customer, guest or staff names, phone numbers, emails, addresses, notes, discount or void reasons, search text, passwords or tokens.

- Events carry ids, counts, rupiah amounts, dish and store names, and fixed codes. The catalogue types enforce this.
- `scrubProperties` drops properties named like personal fields (`name`, `customer_name`, `email`, `phone`, `note`, `token`…) and replaces emails and Indonesian phone numbers inside any text with `[redacted]`.
- URLs lose sensitive query values, including the table QR token `t`, before they are sent as page views or breadcrumbs.
- Sentry collects no cookies, request or response bodies, query strings, bound SQL parameters, stack-frame variables or AI prompts. Only the user id stays on a report.
- When autocapture is on in the PostHog project, clicks are recorded with all text and attributes masked. Session recording, surveys and Sentry session replay are off, because the Counter and CRM screens show customer names.
- Guests are anonymous. Staff are identified by their user id, with their role as the only person property. Sign-out on the Counter and opening the Studio sign-in page reset the identity, so a shared tablet does not merge two people.
- The server sends events with GeoIP off, since its address is not the guest's.

## Groups and common properties

Every event carries `service` (`order`, `studio`, `counter`, `crm`, `pos`). Where known it also carries `merchant_id` and `store_id`, and uses them as PostHog groups `merchant` and `store`, so funnels and flags can be read per merchant. Browser events also carry `merchant_slug`, and Counter browser events `device_id`. Money is integer rupiah (`*_rupiah`).

Scheduled work uses a `system:<job>` id (`system:crm`, `system:pos`). Failed Studio sign-ins and sign-ups use `anonymous:studio`, failed pairings `anonymous:counter`, and Counter events with no cashier yet `device:<id>`, so they are counted without an email. None of these create a person profile.

## Servana Order (browser)

| Event | Properties | When |
| --- | --- | --- |
| `order.visit_started` | `entry` (`table`, `store`), `service_mode`, `locale`, `dish_count`, `category_count` | A guest page loads. |
| `order.dish_viewed` | `dish_id`, `dish_name`, `category_id`, `price_rupiah`, `available`, `source` (`menu`, `search`, `featured`, `pairing`, `cart_pairing`, `banner`) | A dish sheet opens. |
| `order.customization_selected` | `dish_id`, `group_id`, `option_id`, `selected`, `level` | A choice is ticked or unticked; `level` is 1 for the dish's own groups, 2 and deeper for groups under a picked option. |
| `order.dish_add_blocked` | `dish_id`, `missing_group_count` | Add was pressed with a required choice missing. |
| `order.kak_servi_sheet` | `dish_id`, `action` (`opened`, `closed`, `added`), `levels` | A dish with choices is opened from Kak Servi's chat, closed without adding, or added. Compared with the same path from the menu (ROB-03b). |
| `order.kak_servi_easy` | `action` (`on`, `off`, `added`, `staff_called`) | Mode mudah di chat Kak Servi dihidupkan atau dimatikan, satu menu ditambah dari daftarnya, atau staf dipanggil. Dasar ukuran #1110: persen sesi Mode mudah yang memanggil staf, dan tamu yang menambah dua menu tanpa mengetik. |
| `order.cart_item_added` | `dish_id`, `dish_name`, `quantity`, `unit_price_rupiah`, `customization_count`, `has_note`, `method` (`quick`, `sheet`) | A dish goes into the cart. The note itself is never sent. |
| `order.cart_item_removed` | `dish_id`, `quantity`, `method` (`quick`, `cart`) | A line or one quick-added dish leaves the cart. |
| `order.cart_quantity_changed` | `dish_id`, `from`, `to` | A line's quantity changes in the cart. |
| `order.cart_viewed` | `line_count`, `item_count`, `subtotal_rupiah` | The cart page opens. |
| `order.menu_searched` | `query_length`, `result_count` | 0.8 s after the guest stops typing a search. |
| `order.category_jumped` | `category_id` | A category chip is tapped. |
| `order.service_mode_changed` | `from`, `to` | Dine-in and takeaway are switched. |
| `order.language_changed` | `from`, `to` | The ID/EN toggle is used. |
| `order.checkout_started` | `line_count`, `item_count`, `subtotal_rupiah` | The guest moves from cart to checkout. |
| `order.payment_channel_selected` | `channel` | A payment method is picked. |
| `order.payment_opened` | `channel`, `total_rupiah`, `demo`, `payment_id` (real payments) | The demo payment sheet opens (`demo: true`), or the order was saved and the Midtrans payment page is being opened (`demo: false`). The payment id joins this browser event to server payment events. |
| `order.payment_cancelled` | `channel` | The payment sheet is closed without paying. |
| `order.payment_completed` | `channel`, `total_rupiah`, `demo` | The demo payment is confirmed (`demo: true`). A real online payment is recorded on the server instead, as `order.payment_verified`, because only the server may say it is paid. |
| `order.order_sent` | `order_id`, `payment_status`, `item_count`, `total_rupiah` | The server accepted an order paid at the cashier or on a table's open bill. |
| `order.order_failed` | `error_code` | The server refused the order (`closed`, `unavailable`, `price_changed`…) or could not be reached (`network`). |
| `order.success_viewed` | `channel`, `total_rupiah`, `payment_status` | The confirmation page shows. `channel` is set for the demo payment, `payment_status` for a saved order. |
| `order.loyalty_opened` | `signed_in` | The points sheet opens. |
| `order.loyalty_signed_in` | `verified` | A guest signs in with their number, with a WhatsApp code (`verified: true`) or without one where the programme does not ask for it. The number and the code are never sent. |
| `order.voucher_chosen` | `source` (`wallet`, `typed`) | A voucher is picked from the points sheet or typed at checkout. The code is never sent. |
| `order.reward_redeemed` | `points_spent` | A guest trades points for a reward voucher. |
| `order.email_optin_requested` | `promo` | A verified member asks for an email confirmation link in Poin saya, with the promo box ticked or not (#630). The address is never sent. |
| `order.email_promo_stopped` | none | A member stops email promos from Poin saya (#630). |

Page views (`$pageview`, `$pageleave`) and, when autocapture is on in the PostHog project, masked clicks (`$autocapture`) are sent by PostHog itself.

### Servana Order (server)

Sent by `POST /order/{merchant}/orders` with a non-person id (`anonymous:<order id>`), so each one is counted once even when the guest's browser blocks PostHog.

| Event | Properties | When |
| --- | --- | --- |
| `order.order_saved` | `order_id`, `merchant_slug`, `channel`, `payment_status`, `item_count`, `total_rupiah`, `replay`, `test` | An order is saved, or a retry with the same idempotency key returns it (`replay: true`). `test: true` is a test order from Studio's "Coba" (ADR-058). |
| `order.order_refused` | `merchant_slug`, `error_code` | The order is refused for a business reason (`GuestOrderError`). Server errors go to Sentry. |
| `order.payment_started` | `order_id`, `payment_id`, `provider`, `total_rupiah` | A gateway payment (Midtrans Snap) is opened for an order paid online first (ADR-034). Uses an anonymous actor scoped to this payment, plus merchant/store groups. |
| `order.payment_verified` | `order_id`, `payment_id`, `source` (`notification`, `status_check`) | The server verified the payment with the gateway and the order went to the kitchen. Uses the same payment actor as `payment_started`. |
| `order.payment_ended` | `order_id`, `payment_id`, `status` (`expired`, `failed`, `cancelled`), `source` (`notification`, `status_check`) | The gateway ended the payment without settlement. Uses the same payment actor as `payment_started`, so started → verified/ended funnels count each payment independently. |
| `order.pay_manual_check` | `order_id`, `payment_id`, `method`, `outcome` (`paid`, `pending`, `ended`, `unavailable`), `seconds_open` | The guest pressed "Saya sudah bayar" and the server asked the gateway now. A `paid` outcome here, when the status page's own polling had not found it, measures how late the gateway's notification was. Same payment actor as `payment_started`. |
| `order.payment_notification_received` | `payment_id`, `provider`, `status` | A new signed Midtrans notification was stored for a payment (a resend is not counted again). Uses the payment actor, so it sits between `payment_started` and `payment_verified`/`payment_ended` in one payment's journey. |
| `order.payment_notification_rejected` | `provider`, `reason`, `payment_id` (when the payment is known) | A gateway notification was not applied (`invalid`, `unknown_payment`, `bad_signature`, `mismatch`). Sent as `system:payments`. |
| `order.payment_needs_refund` | `order_id`, `payment_id`, `reason` (`duplicate_payment`, `needs_refund`, `overpaid`), `refund_rupiah` | A gateway payment settled for more than its order could take. `duplicate_payment` / `needs_refund`: the order was already paid, cancelled by the shop, owes more than the payment, or expired and could not be revived (store closed, item unavailable or price changed, #366), so it is left as it is and the whole payment is to be refunded. `overpaid`: the order was partly paid at the counter (or its total went down), so the payment paid what was outstanding and the rest is to be refunded. Either way a pending `refunds` row waits in Studio > Pembayaran > Refund menunggu. Sent as `system:payments`, with a Sentry error. |
| `order.payment_fraud_signal` | `signal` (`failed_payments_per_phone`, `open_orders_per_phone`, `auto_refunds_per_merchant`), `subject` (a short hash of the phone, or `merchant`), `count`, `window_minutes` | Payment behaviour that looks like abuse: 3 failed payments from one number in an hour, 4 orders from one number waiting for payment, 3 automatic refunds for one merchant in a day. A warning for staff and admins only (a Sentry warning too); nothing is blocked. Once per signal and subject per hour, sent as `system:payments`. |
| `order.payment_tick_skipped` | `reason` (`flag_off`) | The `payments-background-jobs` flag paused the payment expiry sweep. Sent as `system:payments`. |
| `order.payment_tick_completed` | `checked`, `expired`, `paid`, `failed`, `counter_qris_checked`, `counter_qris_ended`, `counter_qris_paid`, `counter_qris_failed`, `test_orders_deleted`, `pay_cashier_sent`, `pay_cashier_retry`, `pay_cashier_failed`, `duration_ms` | Each authorized expiry tick finished, including guest payments, Counter QRIS, expired test orders and Counter cash/EDC sent to Servana Pay. A failed payment check is also reported to Sentry. Sent as `system:payments`. |
| `order.feedback_submitted` | `order_id`, `merchant_slug`, `rating` | A guest rated a completed order from its status page (ADR-041). The comment and contact details are never sent. |

## Public site (browser)

Servana's own marketing pages (`/`, `/en`, `/produk/*`, `/integrasi`, `/demo`) tag events with `service: site`. Nothing a visitor types in the demo form is sent; the request itself goes to WhatsApp or email from the visitor's device.

| Event | Properties | When |
| --- | --- | --- |
| `site.whatsapp_clicked` | `placement` (`header`, `hero`, `float`, `start`, `contact`, `cta_band`, `product_hero`, `integrations`), `locale`, `page` (path) | A WhatsApp button to Servana's sales team is pressed. |
| `site.demo_form_sent` | `channel` (`whatsapp`, `email`), `locale`, `form` (`full`, `short`), `outlets` (the chosen range), `interest_count` | The demo form opens WhatsApp or email with the request. |
| `site.demo_form_blocked` | `locale`, `form` | Send is pressed with the name or restaurant empty. |

## Servana Studio (server)

| Event | Properties | When |
| --- | --- | --- |
| `studio.signed_in` | `method` | Sign-in succeeded. |
| `studio.sign_in_failed` | `reason` (`missing`, `invalid`, `locked`, `rate_limited`) | Sign-in was refused. |
| `studio.signed_out` | none | A staff member signed out. |
| `studio.merchant_signed_up` | `merchant_id` | A new merchant account was created. |
| `studio.sign_up_failed` | `reason` (`missing`, `invalid`, `rate_limited`, `email_taken`) | Sign-up was refused. |
| `studio.<action>` | `merchant_id`, `role` | A Studio form saved (list below). |
| `studio.action_denied` | `merchant_id`, `role`, `action` | The staff member lacks the permission. |
| `studio.action_rejected` | `merchant_id`, `role`, `action`, `reason` (`input`, `rule`, `storage`) | Invalid input, a business rule, or photo storage failed. The message shown to staff is not sent. |
| `studio.ai_used` | `merchant_id`, `feature` (`describe_dish`, `suggest_customizations`, `extract_menu`, `draft_message`, `pick_promo`), `ok`, `reason` (`provider`, `unreadable`, `empty`), `dish_count`, `file_count` | An AI helper was called. |
| `studio.invite_accepted` | `new_account` | Someone joined a merchant through an invite link. |
| `studio.menu_bulk_summary` | `merchant_id`, `source` (`table`, `paste`, `csv`, `ai`, `undo`), `row_count`, `change_count`, `field_count`, `store_count` | A bulk menu edit was applied or undone (ORD2-09). Counts only, never names or prices. |
| `studio.menu_imported` | `merchant_id`, `dish_count`, `category_count` | A menu read by AI or from a CSV file was saved. |
| `studio.onboarding_profile_saved` | `merchant_id`, `business_type`, `store_band`, `guest_channels` | "Ceritakan usaha" was answered during onboarding. The store name is not sent. |
| `studio.test_order_started` | `merchant_id` | "Coba pesan sebagai tamu" opened the guest page with a test pass (ADR-058). |
| `studio.platform_action` | `action` (a `platform_audit_log` action, such as `merchant_created`) | A platform admin changed something in the platform console. |
| `studio.platform_action_rejected` | `action` | The platform console refused a change for bad input or a platform rule. |
| `studio.platform_admin_joined` | `new_account` | Someone became a platform admin through an invite link. |
| `studio.password_reset_used` | none | Someone set a new password with a link from a platform admin. |
| `studio.password_reset_asked` | `limited` | Someone asked for a password link on the "Lupa kata sandi" page. `limited` is true when the address asked too often; the event never says whether the address has an account. |
| `studio.password_reset_mail_failed` | none | The reset link for a real account could not be emailed (email off, no public https address, or the provider refused). Never carries the address or whether it was asked for. |

Studio form actions, each sent as `studio.<action>`:

- menu: `category_created`, `category_renamed`, `category_deleted`, `category_moved`, `category_dishes_added`
- menu: `dish_quick_added` (every new item, from quick add; it replaced `dish_created`), `dish_quick_add_undone`, `dish_change_undone` ("Batalkan" in the item editor), `dish_updated`, `dish_deleted`, `dish_synonyms_saved` (Nama lain untuk Kak Servi), `menu_bulk_previewed` ("Tinjau perubahan" in the bulk menu table), `menu_bulk_applied`, `menu_bulk_undone`, `menu_ai_suggestion_discarded`, `dish_counter_settings_saved`
- menu: `customization_group_created`, `customization_group_updated`, `customization_group_deleted`, `customization_group_unshared` (one item leaves a shared group, ADR-056), `customization_group_moved`, `customization_groups_reused`
- menu: `customization_option_added`, `customization_option_updated`, `customization_option_removed`, `customization_option_moved`
- menu: `suggested_group_added`, `store_prices_saved`
- menu: `dish_photo_uploaded`, `dish_photo_made_primary`, `dish_photo_deleted`
- menu: `featured_dishes_saved`, `dish_pairings_saved`, `menu_schedule_saved`
- menu: `menu_tag_created`, `menu_tag_updated`, `menu_tag_moved`, `menu_tag_deleted`, `dish_tags_saved`
- menu: `banner_saved`, `banner_deleted`
- stock: `dish_stock_tracking_changed`, `stock_recorded`, `stock_settings_saved`
- ingredients and recipes: `ingredient_saved`, `ingredient_archived`, `ingredient_stock_recorded`, `ingredient_store_price_saved`, `recipe_saved`
- operating costs: `operating_cost_saved`, `operating_cost_deleted`
- stores, channels, tables: `store_created`, `store_updated`, `store_colors_saved`, `channel_saved`, `hours_saved`, `closure_added`, `closure_removed`
- stores, channels, tables: `store_paused`, `agent_switch_saved`, `merchant_settings_saved`, `store_settings_saved`, `table_updated`
- stores, channels, tables: `tables_added`, `table_qr_rotated`, `table_qr_restored`, `store_setup_copied` (one source to many stores), `store_copy_undone`
- reservations: `reservation_settings_saved`, `reservation_hours_saved`
- order forms and order modes: `form_template_saved`, `form_template_deleted`, `order_mode_saved`, `order_mode_deleted`
- devices: `device_enabled_changed`, `device_channels_saved`, `queue_screen_created`, `queue_screen_rotated`, `queue_screen_revoked`, `print_station_saved` (station cetak dibuat atau diganti namanya, KSR-02), `print_station_removed`, `print_station_routes_saved`
- charges and payments: `charge_created`, `charge_updated`, `charge_deleted`, `charge_moved`, `store_charge_saved`, `rounding_saved`
- charges and payments: `merchant_payment_methods_saved`, `store_payment_methods_saved`, `store_payment_order_saved`, `payment_gateway_saved`, `payment_refund_marked`, `store_edc_terminal_saved`, `pay_gateway_connected`, `pay_account_saved`, `pay_method_saved`, `pay_store_method_saved`, `pay_refund_requested`, `pay_refund_completed`, `pay_test_started`, `store_pay_channels_saved`, `store_pay_channels_copied`
- promotions: `promotion_created`, `promotion_updated`, `promotion_active_changed`
- brand: `brand_saved`, `brand_image_saved`, `store_cover_saved`, `brand_created`, `brand_deleted`, `store_brands_saved`, `brand_theme_changed`
- receipt: `receipt_template_saved`, `receipt_image_uploaded`
- staff and roles: `staff_invited`, `staff_invite_renewed`, `staff_invite_revoked`, `staff_member_updated`, `staff_member_active_changed`, `staff_pin_set`, `staff_pin_cleared`, `staff_reset_link_created` (manajer membuat tautan atur ulang kata sandi untuk staf, KSR-12), `order_buzzer_changed` (staff set, changed or released a buzzer number, ORD2-13a), `role_created`, `role_updated`, `role_deleted`
- reports: `shift_anomaly_labeled`, `shift_anomalies_recomputed`, `shift_anomaly_thresholds_saved`, `shift_anomaly_thresholds_reset`
- reconciliation: `recon_explained`, `recon_explained_undone`
- daily summary: `owner_summary_saved`, `owner_summary_recipient_added`, `owner_summary_consent_resent`, `owner_summary_recipient_removed`, `owner_summary_sample_sent`
- order by WhatsApp settings: `wa_order_saved`, `wa_order_staff_added`, `wa_order_staff_removed`, `wa_order_handed_back`, `wa_number_requested`, `wa_number_cancelled`, `wa_number_qr_started`
- Kak Servi settings: `robot_character_saved`, `robot_avatar_saved`, `robot_offers_saved`, `robot_wa_saved`, `robot_bundle_saved`, `robot_bundle_removed`, `robot_web_saved`, `robot_quota_saved`, `robot_quota_requested`, `robot_trial_run`, `robot_menu_book_built`, `robot_menu_book_style_saved`

Every form action runs through the page's `run` helper, which records saved, denied and rejected outcomes. A new action must be given a name in `STUDIO_ACTIONS`; a test checks that every name is used and every `run` call has one.

## CRM

Changes made on the CRM pages in Studio, each sent as `crm.<action>` with `merchant_id` and `role` (denied and rejected ones use `studio.action_denied` and `studio.action_rejected`):

- `program_saved`, `tiers_saved`, `voucher_program_saved`, `voucher_issued`, `voucher_voided`, `points_adjusted`
- `customer_profile_updated`, `customer_consent_changed`, `customer_erased`, `erased_marker_revoked` (owner only, #748), `test_customer_added` (owner only, ADR-079)
- `segment_saved`, `segment_deleted`, `template_saved`, `style_text_saved`, `style_text_reset` (#539: a promo or automatic message text saved or reset in Isi pesan), `style_text_tested` (#539: "Kirim tes" sent a text to the staff member's own email or WhatsApp; no address in the event)
- `campaign_saved`, `campaign_scheduled`, `campaign_cancelled`
- `automation_saved`, `automation_toggled`
- `offer_rule_saved`, `offer_rule_toggled`, `offer_rule_deleted`
- `feedback_settings_saved` (guest feedback switch and public review link, ADR-041)
- `review_invite_settings_saved` (Ulasan Google card: switch, who is invited, review link per branch; #406, ADR-094)
- `review_invite_tested` (#878: "Kirim tes ke nomor uji" on the Ulasan Google card sent the invite to the Owner's own WhatsApp; no number in the event)
- `win_campaign_saved` (a self-order prize campaign, ADR-048)
- `starter_pack_applied`, `starter_pack_undone` ("Pakai pengaturan yang disarankan" and its "Batalkan", #400)
- `points_reward_added` ("Tambah hadiah" on Poin & hadiah: a free item for points, #558)
- `suggestion_sent`, `points_reminder_switched_on` (ready suggestions on the CRM Ringkasan, #400 unit 6)

Downloads from the CRM "Laporan" tab:

| Event | Properties | When |
| --- | --- | --- |
| `crm.report_exported` | `merchant_id`, `role`, `report` (`members`, `points`), `rows`, `full_contact` | A staff member downloaded the member report or the point ledger as CSV. The rows themselves are not sent. |

Background work:

| Event | Properties | When |
| --- | --- | --- |
| `crm.tick_completed` | `relayed`, `relay_failed`, `released_point_holds`, `released_voucher_holds`, `expired_points`, `expired_vouchers`, `campaigns_run`, `campaign_messages`, `automation_messages`, `sent`, `failed`, `waiting`, `nightly_merchants`, `owner_summaries_built`, `owner_summaries_sent`, `failed_steps`, `duration_ms` | Each minute's tick finished. `owner_summaries_built` and `owner_summaries_sent` count the owner's daily summaries made and WhatsApp messages of the summary sent (ADR-054). `waiting` counts messages kept queued until the set-up is finished (an email promo without its unsubscribe link). `sent` and `failed` include the confirmation emails from Poin saya (#630, ADR-080). `status_checked` and `status_updated` were dropped on 2026-10-21 (#585): no provider is polled for delivery status (ADR-035 as amended), so both were always 0. |
| `crm.tick_skipped` | `reason` (`flag_off`) | The `crm-background-jobs` flag paused the tick. |
| `crm.whatsapp_inbound` | `outcome`, `status`, `reply` | OpenWA's inbound webhook answered a call (ADR-065, ADR-073). `outcome` is what it decided: `activated`, `promo_stopped` (a BERHENTI, STOP or STOP PROMO reply, ADR-071; `reply` then says whether its answer was `sent`, `failed` or had `no_sender`), `not_keyword`, `not_locked`, `ambiguous`, `unknown_merchant`, `other_channel`, `not_customer`, `unrecognised`, `duplicate`, `unauthorized`, `not_configured`, or `ignored` (an OpenWA delivery ack or session event). The message, the number and the merchant are not sent. Counting by `outcome` shows whether the first real OpenWA message was read. |

A failed maintenance step and a failed order relay also go to Sentry, tagged with the `step` or `job`.

## Servana Counter

Every write the Counter app makes is a command (docs/COUNTER_API.md). Each command that is applied, online or from the offline queue, sends one event. A repeated request answered from the stored result is not counted again. Every command event carries `merchant_id`, `store_id`, `device_id`, `offline`, `command`, and when the command has them: `channel`, `item_count`, `amount_rupiah`, `method`, `kind`, `outcome`, `status`, `movement_type`, `error_code`, `reprint`. Customer names, notes and reasons are never read from the command.

| Command | Event |
| --- | --- |
| `shift.open` | `counter.shift_opened` |
| `shift.close` | `counter.shift_closed` |
| `cash_movement.create` | `counter.cash_moved` |
| `order.create` | `counter.order_created` |
| `order.void_items` | `counter.items_voided` |
| `order.discount` | `counter.discount_applied` |
| `order.remove_discount` | `counter.discount_removed` |
| `order.cancel` | `counter.order_cancelled` |
| `order.delete_test` | `counter.test_order_deleted` |
| `order.send_receipt` | `counter.receipt_sent` (no number; "Kirim struk ke WA", #402) |
| `order.customer_phone` | `counter.customer_number_attached` (no number; "Cari" in Pelanggan keeps the looked-up number on the order, #608) |
| `order.member_voucher` | `counter.member_voucher_used` (no number, no voucher code; #403) |
| `order.member_reward` | `counter.member_reward_redeemed` (no number; #403) |
| `order.wa_code` | `counter.wa_code_redeemed` (no number, no code; #745) |
| `payment.create` | `counter.payment_taken` |
| `table_session.open` | `counter.table_opened` |
| `table_session.move` | `counter.table_moved` |
| `table_session.request_bill` | `counter.bill_requested` |
| `table_session.close` | `counter.table_closed` |
| `table_session.customer_phone` | `counter.bill_number_attached` (no number; "Cari" on a table bill, #611) |
| `table_session.member_voucher` | `counter.bill_member_voucher_used` (no number, no voucher code; #611) |
| `table_session.member_reward` | `counter.bill_member_reward_redeemed` (no number; #611) |
| `reservation.mark` | `counter.reservation_marked` |
| `service_request.resolve` | `counter.service_request_resolved` |
| `refund.complete` | `counter.refund_completed` |
| `kitchen.update` | `counter.kitchen_status_changed` |
| `stock.movement` | `counter.stock_moved` |
| `stock.count` | `counter.stock_counted` |
| `stock.settings` | `counter.stock_settings_saved` |
| `print.kitchen` | `counter.kitchen_tickets_printed` |
| `print.document` | `counter.document_printed` |
| `print.claim` | `counter.print_job_claimed` |
| `print.status` | `counter.print_job_reported` |
| `print.resolve` | `counter.print_job_resolved` |
| `print.record` | `counter.offline_print_recorded` |
| `store.update` | `counter.store_updated` |
| `store.channel` | `counter.store_channel_changed` |
| `dish.availability` | `counter.dish_availability_changed` |
| `device.stations` | `counter.device_stations_saved` |
| `day.close` | `counter.day_closed` |

| Event | Properties | When |
| --- | --- | --- |
| `counter.command_rejected` | command properties plus `error_code` | The server refused a command. A `server_error` also goes to Sentry. |
| `counter.cashier_signed_in` | `merchant_id`, `store_id`, `device_id`, `role` | A cashier signed in on a device. |
| `counter.cashier_sign_in_failed` | `error_code` | Sign-in on a device was refused. |
| `counter.device_enrolled` | `merchant_id`, `store_id`, `device_id` | A manager paired a new device inside the app (KSR-11). |
| `counter.device_enroll_refused` | `error_code` | A pairing sign-in or pairing call was refused (wrong credentials, no permission, rate limit, expired). |
| `counter.cashier_signed_out` | `merchant_id`, `store_id`, `device_id` | A cashier signed out. |
| `counter.sync_pushed` | `merchant_id`, `store_id`, `device_id`, `commands`, `applied`, `rejected`, `app_version` | An offline queue was sent to the server. |
| `counter.screen_viewed` | `screen` (`sell`, `orders`, `reservations`, `tables`, `prints`, `shift`, `pair`, `setup`, `signin`) | A tab or gate shows (browser). |
| `counter.connection_changed` | `online` | The app went offline or came back (browser). |

Command events are keyed by the cashier's user id. The Counter browser code tags its events with the merchant, store and device but does not identify the cashier, since the snapshot carries only a membership id.

Native crashes in the Android shell (outside the WebView) need the Sentry Android SDK in `android/`, with the same DSN and `service=counter`. That is not part of this change.

## POS integration

| Event | Properties | When |
| --- | --- | --- |
| `pos.tick_completed` | `kitchen_released`, `errors`, `duration_ms` | Each minute's tick finished: how many scheduled orders had their kitchen tickets released (ADR-043). A tick with errors also sends a Sentry warning. The ESB push counts it carried were removed with the ESB code (ADR-102). |

## Other errors sent to Sentry

- Anything a page, route handler or server action throws (`onRequestError`).
- Browser crashes, through `global-error.tsx`, and unexpected errors the Counter app catches while calling its API.
- Counter API `500` answers, tagged with the route without ids.
- A dish photo or brand image left in storage after a failed save (warning).
- A PostHog capture or flag request that failed (warning), so broken analytics is noticed.

## Following one payment

Everything about a payment carries its `payment_id` (also the Midtrans order id and `payments.id`), so one id finds the whole story:

1. PostHog: filter events by `payment_id`: `order.payment_opened` (browser) → `payment_started` → `payment_notification_received` (one per distinct gateway status) → `payment_verified`, `payment_ended` or `payment_needs_refund`. A rejected notification (`bad_signature`, `mismatch`) carries the id too.
2. Sentry: payment errors are tagged `payment_id` (and `order_id`); search `payment_id:<id>`.
3. Database: `payments` (status, `provider_status`), `webhook_events` (the stored notifications, `error` = why one was not applied) and `refunds` by `payment_id`.

A payment that has `payment_started` but no later event is still open or lost its notification: the expiry tick checks it with the gateway once its time is up.

## Coverage for common product and operations metrics

- **Onboarding funnel:** `studio.merchant_signed_up` → Studio setup actions such as `studio.dish_created`, `studio.tables_added`, and `studio.payment_gateway_saved` → first `order.order_saved`. The app does not emit one synthetic “setup complete” event; use the real setup actions so partial completion stays visible.
- **Errors and crashes:** browser/server exceptions, route errors, and handled integration failures go to Sentry. PostHog autocapture of exceptions is not enabled in this app; PostHog product events should not be used as a substitute for Sentry issues.
- **Feature usage:** use the typed service events listed above, including Studio action events, Counter commands/screens, Order interactions, and CRM/POS jobs. Existing event coverage should be extended when a feature adds a new user-visible action.
- **Payment funnel abandonment:** `order.payment_opened` includes `payment_id`; server `order.payment_started`, `order.payment_verified`, and `order.payment_ended` use the same payment-scoped anonymous actor. For a real payment, `payment_ended` means the provider or server confirmed expiry/failure/cancellation, not merely that the guest closed a browser tab. Join the browser event to server events by `payment_id`.
- **DAU/MAU and retention:** these are derived from unique actors on the service's activity events (`order.visit_started`, Studio events, and Counter screen/command events) over daily/monthly windows and return intervals. Guests remain anonymous; staff use their stable user id. Do not include `system:*` job actors in user activity cohorts.
- **API latency:** Sentry server tracing is configured at `SENTRY_TRACES_SAMPLE_RATE` (default 10%). PostHog distributed spans measure Counter API requests and CRM/POS/payment background operations when the PostHog key is set. Studio and Order server rendering/actions still rely on Sentry's sampled traces.
- **Slow database queries:** the Kysely plugin emits `platform.database_query_slow` for successful queries at or above 500 ms, with operation and duration only. It never sends SQL, parameters, or rows. Query errors are reported through the normal Sentry error path.
- **Background jobs:** CRM, POS, and payment expiry ticks emit completion/skip events. Job errors also reach Sentry and failed ticks answer HTTP 500 for the scheduler.
- **Uptime alerts:** `GET /api/health` checks app readiness and the database, returning 503 without database details on failure. This repository does not provision an external uptime monitor or alert destination. Configure an external checker against this endpoint and route its alerts to the on-call destination. PostHog can import UptimeRobot monitor and downtime data for reporting, but that source does not itself provision an alert.

## Feature flags

Flags live in `src/lib/telemetry/flags.ts`. Each has a default that applies when PostHog is not configured, unreachable, slower than 1.5 s, or has no such flag. PostHog answers per staff user, with the merchant and store as groups, so a flag can be turned off for one merchant.

| Flag | Default | Effect |
| --- | --- | --- |
| `studio-ai-assist` | on | Off hides the AI helpers in Studio (menu import, dish descriptions, customization suggestions, CRM message drafts) and refuses their calls. Still needs `ANTHROPIC_API_KEY` (outside production, CRM message drafts use a fake without it). |
| `crm-background-jobs` | on | Off pauses the CRM minute tick for every merchant; queued work resumes when it is back on. Evaluated as `system:crm`. |
| `payments-background-jobs` | on | Off pauses the online payment expiry sweep (`POST /api/internal/payments/tick`) for every merchant; overdue payments are swept when it is back on. Evaluated as `system:payments`. |

Flags are read on the server with `isFlagEnabled(flag, actor)`. Tests pin values with `recordTelemetry({ flag: value })`.

## Adding an event

1. Add it to `src/lib/telemetry/events.ts` with typed properties. Use `<service>.<object>_<past-tense verb>`, ids instead of names for people, and codes instead of messages.
2. Call `track()` in the browser or `trackServer()` on the server. For payment funnels, use `payment_id` to join browser `order.payment_opened` to the payment-scoped server events; payment status is always server-authoritative.
3. Add it to this page. `tests/telemetry.test.ts` fails if the catalogue, the Studio and CRM actions, the Counter commands and this page disagree.

## Tests

`tests/telemetry.test.ts` covers scrubbing, the catalogue, config and flag defaults. `tests/counter-api.test.ts` records every event during a full cashier day against PostgreSQL and checks that each applied command produced exactly one event, and that no customer name, cashier name, email or typed reason was sent.
