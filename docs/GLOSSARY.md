# Glossary

These are the platform's terms. They match the database schema (`db/migrations`), and docs, code and UI copy use them. Older words on the right are not used any more.

## Services

| Term | Meaning | Not |
| --- | --- | --- |
| Servana | The platform and company brand. Merchants such as Nostro Cafe use it under their own brand. | Web Ordering (as the product name) |
| Servana Order | The guest-facing web app: QR table, QR takeaway/dine-in, e-menu and kiosk. | Web Ordering, guest web app, Nostro Ordering, ServQR |
| Servana Studio | The staff web app for menu setup and store configuration, at `/admin`. | Web Admin, back office, dashboard |
| Servana Counter | The Android cashier app: ordering, payment, printing, stock in/out, open/close tables, table QR. Shown to people as "Servana Kasir" (ADR-110); the technical name stays Counter. | Console, POS app, cashier app |

## Accounts and setup

| Term | Istilah | Meaning | Table | Not |
| --- | --- | --- | --- | --- |
| merchant | merchant | The business that uses the platform, such as Nostro Cafe. Owns its menu, stores, staff and settings. | `merchants` | tenant, brand |
| brand | brand | A name, logo, colours and font a merchant's stores wear. Every merchant has a main brand and may add more; each store wears one (ADR-049). Not the business itself. | `merchant_brand` (main), `brands`, `stores.brand_id` | theme |
| theme template | template tampilan | A preset in code that sets the guest menu's structure (card layout, density, corners, heading font, header style) and may suggest colours. Applied to a brand as a draft, then published; it never replaces the brand's own colours (ADR-111). | `src/lib/brand/themes.ts`, `merchant_brand.theme_*` | brand, skin |
| store | toko / cabang | One outlet of a merchant, with its own address, hours, tables, prices and stock. | `stores` | location, outlet |
| staff user | staf | A person who signs in to Servana Studio or Servana Counter with email and password. | `users` | admin user |
| membership | keanggotaan | A staff user's link to one merchant, with a role and optionally a limited set of stores. | `memberships`, `membership_stores` | |
| role, permission | role, izin | A merchant-defined role and the system permissions it grants, such as `menu.write`. | `roles`, `permissions` | |
| platform admin | admin platform | A Servana team member who can manage every merchant and store from the platform console (`/admin/platform`). | `users.is_platform_admin` | super admin |
| support membership | akses dukungan | The membership a platform admin works through inside one merchant, hidden from its staff list (ADR-033). | `memberships.is_platform_support`, `roles.is_platform` | |
| merchant settings, store settings | pengaturan | Defaults per merchant; a store overrides a value by setting it (NULL means inherit). | `merchant_settings`, `store_settings` | tenant config |
| channel | cara pesan | How an order arrives: `dine_in`, `takeaway`, `delivery`, or an aggregator such as `grabfood`. Enabled per store. Studio shows it to the owner as "Cara pesan". | `channels`, `store_channels` | service mode |
| order mode | mode pesanan | A store's own way of ordering on top of a base channel (`dine_in` or `takeaway`), with its own link and order form, such as "Room Service" (ADR-038). Shares the base channel's prices, availability and payment timing. | `store_order_modes` | custom channel |
| order form | form pesanan | A merchant's questions guests answer at checkout (text, number or one choice), attached to a store's channel or order mode. The answers are saved on the order as label and value. | `form_templates`, `orders.form_answers` | form template |
| payment timing | waktu bayar | Per store and channel: `pay_per_order`, `pay_at_counter`, `open_bill` (dine-in only) or `partner`. | `store_channels.payment_timing` | |
| CASHAC | Cash At Counter, guests read it as "Bayar di kasir": the pay channel that is always on as the fallback and that Studio cannot switch off. Code: guest `PaymentChannel` `CASHAC`; stored channel `pay_at_counter` in `store_pay_channels`. | Tunai (the cash method), pay_at_counter (the timing of a channel) |
| e-menu | e-menu | View-only web ordering, set by `web_ordering_mode = view_only`. | settings | |
| dining table | meja | A table in a store, with its QR code. | `dining_tables` | |
| reservation | reservasi | A guest's booking of a time at a store for a party, with a cancel link; `booked`, `arrived`, `no_show` or `cancelled`. | `reservations`, `store_reservation_settings` | booking |
| ordering device | perangkat | A kiosk or Servana Counter device registered to a store. | `ordering_devices` | |
| station cetak | Where a ticket prints (Kasir, Dapur, Bar), set per store in Studio; items go to stations by category, and each device pairs to stations locally (ADR-110). | printer profile, printer route |

## Menu

| Term | Istilah | Meaning | Table | Not |
| --- | --- | --- | --- | --- |
| dish | menu / item | Anything sold: a single dish, a drink, or a bundle. Studio and Counter show it to staff as "item" or "item menu", never "dish" (`tests/owner-copy.test.ts`); the table, the routes (`/menu/[dishId]`) and the code keep `dish`, and no rename is planned. | `dishes` | menu item, product |
| category | kategori | A menu section. A dish can sit in several categories. | `categories`, `category_dishes` | |
| customization group | grup kustomisasi | A choice attached to a dish, with min/max selections (for example "Pilih minuman"). | `customization_groups` | modifier group |
| customization option | opsi kustomisasi | One answer in a group. It can point to another dish that has its own groups, which is how customizations nest to several levels. | `customization_options` | modifier, modifier option |
| store price | harga toko | A store's price for a dish or option, overriding the merchant's base price. | `store_dish_prices`, `option_price_overrides` | |
| menu schedule | jadwal menu | When a category or dish is available. | `menu_schedules` | |
| stock | stok | Finished-goods quantity per store; changed only through stock movements. | `store_stock`, `stock_movements` | inventory |
| ingredient | bahan | Something a recipe uses, with one unit (g, ml, pcs) and a purchase price per pack; its stock per store changes only through ingredient movements. | `ingredients`, `ingredient_stock`, `ingredient_movements` | raw material, inventory item |
| recipe | resep | The ingredients and quantities one dish uses; a customization option uses the recipe of its child dish. | `recipe_lines` | BOM |
| food cost | food cost | What a dish costs in ingredients: by its recipe at today's prices, or what a paid order actually took (ADR-051). | | COGS |
| operating cost | biaya operasional | What a store spends besides ingredients (rent, salaries, utilities, marketing, other), monthly or once; a monthly cost is prorated per day in a period (ADR-052). | `operating_costs` | expense, overhead |
| head-office cost | biaya pusat | An operating cost of the merchant with no store; counted only in the all-stores column of profit and loss. | `operating_costs.store_id IS NULL` | |
| profit and loss | laba rugi | Per store and period: net sales, food cost, gross profit, operating costs and operating profit (ADR-052). | | P&L statement, income statement |
| flattening | perataan | Converting multi-level customizations to the one level a POS such as ESB accepts. Happens only when pushing to that POS. | | |

## Orders and payments

| Term | Istilah | Meaning | Table | Not |
| --- | --- | --- | --- | --- |
| cart | keranjang | The guest's selection before checkout. Lives in the browser only and is revalidated at checkout. | | |
| order | pesanan | A placed order for one store and channel, with totals frozen at creation. | `orders` | |
| order item | item pesanan | A line in an order; a customization is an order item whose parent is another order item. | `order_items` | order line |
| table session | sesi meja | An open bill on a dining table that collects several orders and is paid once. | `table_sessions` | |
| table service request | panggilan meja | A guest's request from the table QR: call a waiter or bring the bill. One open request per table and type. | `table_service_requests` | waiter call |
| order status | status pesanan | `pending_payment`, `expired`, `placed`, `sent_to_pos`, `pos_failed`, `preparing`, `ready`, `completed`, `cancelled`, `refunded`. | `orders.status` | DRAFT, PAID_PENDING_POS, POS_EXCEPTION |
| payment status | status bayar | `unpaid`, `pending`, `paid`, `on_bill`, `pay_at_counter`, `paid_by_partner`, `partially_refunded`, `refunded`. | `orders.payment_status` | isPaid |
| payment | pembayaran | One transaction with a gateway or at the cashier, with its own idempotency key. A retry is a new payment. | `payments` | payment intent, payment attempt |
| payment method | metode bayar | A system method (QRIS, GoPay, a virtual account, cash) that a merchant enables and a store can narrow. | `payment_methods`, `merchant_payment_methods`, `store_payment_methods` | |
| charge rule | aturan biaya | Tax or service charge, with its order of calculation, set per merchant and overridable per store. | `charge_rules` | |
| service charge | biaya layanan | A charge rule of type `service`, usually a percentage of the subtotal. Studio, receipts and reports say "biaya layanan" (PM, 19 Oct 2026); English copy keeps "service charge". | `charge_rules.type = 'service'` | service charge (in Indonesian copy) |
| refund | refund | Money returned against a payment, optionally per order item. | `refunds`, `refund_items` | |
| reconciliation | rekonsiliasi | Read-only check that each paid Midtrans payment has a matching Midtrans record. Level 1 compares the payment with the signed notifications Servana stored; level 2 (later) compares it with the uploaded Midtrans reports (ADR-089). | `recon_matches` | accounting reconciliation of the bank |
| payout | pencairan | Midtrans transferring settled money to the merchant, shown in its payout report. A match against the payout report proves Midtrans paid out, not that the money reached the bank account. | `recon_settlement_lines` (part b) | settlement into the account |
| kitchen status | status dapur | Where one order item is in the kitchen: `queued`, `preparing`, `ready`, `served` or `cancelled`. | `order_items.kitchen_status` | |
| cashier shift | shift kasir | One cashier's session on a Counter device, from opening cash to the counted drawer. | `cashier_shifts` | |
| shift anomaly | shift perlu dilihat | A closed cashier shift whose voids after printing, manual discounts or cash difference stand out from the store's and the cashier's last 28 days (ADR-053). Never an accusation. | `shift_anomalies` | fraud, kecurangan |
| daily close | tutup hari | The locked end-of-day report for one store and business date. Closing again writes a new version. | `daily_closings` | Z-report, EOD |
| offline sync | sinkron offline | Counter replaying rows it wrote without a connection, using ids it generated itself. | `device_sync_runs` | |
| pairing code | kode pasang | One-time code that links a new kitchen display screen (KDS) to a store and gives it a screen token. Counter devices no longer use one (ADR-110). | `ordering_devices.pairing_code` | activation key |
| device pairing | pasang perangkat | A manager or owner signs in on a Counter device, picks the store and names the device; the server makes the device and shows its token once. No code. Only `device.manage` may do it (KSR-11, ADR-110). | `counter_enrollments`, `ordering_devices` | pairing code |
| local print setup | pengaturan cetak perangkat | Which printers one Counter device prints with, which stations and kinds of paper each serves, paper width, copies and drawer. Kept on the device, never sent to the server (KSR-03, ADR-110). | device storage `servana.counter.print-setup` | printer role, print route |
| counter session | sesi kasir | A cashier signed in on one Counter device, with email and password, for up to 18 hours. | `counter_sessions` | login token |
| counter command | perintah kasir | One write from Counter with a device-generated id; repeating it returns the first answer. | `counter_commands` | request, transaction |
| WhatsApp order | pesanan WhatsApp | An order placed from a WhatsApp conversation through the guest order path: `orders.source = 'whatsapp'`, `channel` still `dine_in` or `takeaway`. Paid at the counter first. | `orders` | whatsapp channel |
| WhatsApp draft | draf pesanan WA | The one open draft per number and branch that a WhatsApp order is built in: ids, quantities and notes, never a price. BENAR confirms only the version the guest read. | `wa_order_drafts` | cart, basket |
| `wa_inbound` | nomor dari WhatsApp | The origin of a number taken from a WhatsApp message. Not a proven origin: no `verified_at`, no "Poin saya" session, no points or voucher spent. | `orders.customer_phone_origin` | verified number |

## Integrations

| Term | Istilah | Meaning | Table | Not |
| --- | --- | --- | --- | --- |
| integration provider | penyedia integrasi | A system we can connect to: `esb`, `midtrans`, `xendit`, aggregators. | `integration_providers` | |
| integration | integrasi | A merchant's (or one store's) connection to a provider, with its credentials and settings. | `integrations` | adapter config |
| external mapping | pemetaan | Our ID mapped to the provider's ID or code, such as a dish to an ESB menu code. | `external_mappings` | |
| integration job | job integrasi | One outgoing call to a provider (`push_order`, `push_menu`, `create_charge`, `refund`), retried with backoff. | `integration_jobs` | POS submission |
| webhook event | event webhook | One incoming provider notification, stored raw and processed once. | `webhook_events` | integration event |
| push | kirim | Sending our data to a provider, such as pushing an order or the flattened menu to ESB. | | submit, sync |

## Customers and loyalty

| Term | Istilah | Meaning | Table | Not |
| --- | --- | --- | --- | --- |
| member | member / pelanggan | A guest known to one merchant by phone number or email, created on their first identified order. | `crm_customers` | user, account |
| loyalty program | program poin | A merchant's rules for earning and using points, point value, expiry and the tier window. | `crm_programs` | |
| point lot | lot poin | Points earned from one order or adjustment, with their own expiry. Used oldest first. | `crm_point_lots` | |
| tier | tier | A member level (such as Silver, Gold) reached by spend within the tier window, with its own points multiplier. | `crm_tiers` | level, rank |
| voucher program | program voucher | A discount or free dish that can be issued to members, sent in a campaign or bought with points. | `crm_voucher_programs` | promo |
| voucher | voucher | One member's code from a voucher program, valid until its expiry. | `crm_vouchers` | coupon |
| reward | hadiah | A voucher program a member can buy with points. | `crm_voucher_programs.points_cost` | |
| guest session | sesi tamu | A browser signed in to Servana Order with a phone number, to see and use that member's points and vouchers (ADR-035). | `crm_guest_sessions` | login, account |
| verification code | kode verifikasi | A 6-digit code sent by WhatsApp to prove a guest owns the number. | `crm_phone_otps` | OTP (in guest copy) |
| segment | segmen | A saved group of members defined by rules (spend, orders, recency, tier, store, source). | `crm_segments` | audience list |
| campaign | kampanye | A one-off WhatsApp or email promo to a segment, with a holdout share to measure lift. | `crm_campaigns` | blast, broadcast |
| automation | otomasi | A message sent on an event: first order, tier upgrade, birthday, inactivity, points about to expire. | `crm_automations` | trigger, flow |
| message channel | kanal pesan | How a CRM message reaches a customer: WhatsApp or email. A promo can go by one or by both in one send ("WhatsApp dan email", one promo, one voucher; ADR-088). Not the order channel above. | `crm_messages.channel` | channel (that is the order channel) |
| channel (sending number) | saluran | One WhatsApp number that sends and receives: a row of `whatsapp_channels`, the shared Servana number or a merchant's own (ADR-091). Not the order channel above and not the message channel. | `whatsapp_channels` | WhatsApp channel (that is the message channel) |
| consent | izin promo | A member's recorded yes or no to promotional messages on one channel. | `crm_consents` | opt-in |
| offer rule | aturan penawaran | A merchant rule that suggests a dish or upsize when a dish or category is in the cart. | `crm_offer_rules` | upsell rule |
| guest feedback | feedback tamu / penilaian | A guest's 1–5 rating and optional comment on one completed order, given from its status link (ADR-041). | `order_feedback` | review (that is the public one on Google Maps), survey |
| prize campaign | hadiah order | A self-order campaign that gives a paid order meeting a condition a chance at a voucher or points, shown at once (Direct Win) or on a scratch card (Scratch & Win), until its quota is used (ADR-048). | `crm_win_campaigns` | lottery, giveaway |
| draw | undian | One paid order's single play of a prize campaign: won or lost, and for a win, awarded or unclaimed. | `crm_win_draws` | spin |
| store code | kode toko | What a guest sends after the merchant prefix to pick a branch by WhatsApp ("PESAN NOSTRO-TEBET": NOSTRO is the prefix, TEBET the store code). | `wa_order_settings.code_prefix`, `stores.code` | outlet code |
| order conversation | percakapan order | One guest number's WhatsApp exchange with a channel while ordering, with the one question asked and not yet answered. | `wa_order_conversations` | chat session |
