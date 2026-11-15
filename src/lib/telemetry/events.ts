/*
 * Every analytics event Servana sends to PostHog, with the properties each one carries
 * (docs/TELEMETRY.md). `track()` in the browser and on the server only accept names from here, so an
 * event cannot be renamed or given a property without this file, and the docs, changing too.
 *
 * Naming: `<service>.<object>_<past-tense verb>`. Services: order (guest pages), studio (merchant
 * staff), counter (cashier app), crm, pos (the kitchen-release tick), site (Servana's public site). Ids are uuids; money is
 * integer rupiah. No property may hold a person's name, phone number, email or free text they typed.
 */

import type { PaymentChannel, ServiceMode } from "@/types/ordering";

export type TelemetryService = "order" | "studio" | "counter" | "crm" | "pos" | "site" | "platform";

/** How a guest reached the menu: a table's QR code, or a store link (takeaway QR, plain menu link). */
export type OrderEntryKind = "table" | "store";
/** Which WhatsApp button on the public site was pressed. */
export type SiteCtaPlacement = "header" | "hero" | "float" | "start" | "contact" | "cta_band" | "product_hero" | "integrations" | "pricing" | "legal";

/** Where a guest opened a dish from. */
export type DishOpenSource = "menu" | "search" | "featured" | "pairing" | "cart_pairing" | "banner";

interface CartLineProps {
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price_rupiah: number;
  customization_count: number;
  has_note: boolean;
}

interface CartTotals {
  line_count: number;
  item_count: number;
  subtotal_rupiah: number;
}

/** Every Studio or CRM change made from a Studio form. */
export interface StaffActionProps {
  merchant_id: string;
  store_id?: string;
  /** The row the change is about (dish, store, voucher…), when there is one. */
  entity_id?: string;
  role?: string | null;
}

/** Every Counter command, online or replayed from the offline queue. */
export interface CounterCommandProps {
  merchant_id: string;
  store_id: string;
  device_id: string;
  offline: boolean;
  /** The command as the Counter API names it, e.g. `order.create`. */
  command: string;
  channel?: string;
  item_count?: number;
  amount_rupiah?: number;
  method?: string;
  kind?: string;
  outcome?: string;
  status?: string;
  movement_type?: string;
  error_code?: string;
  reprint?: boolean;
}

export type EventCatalog = {
  // ------------------------------------------------------------------ Servana Order (browser)
  "order.visit_started": { entry: OrderEntryKind; service_mode: ServiceMode | null; locale: string; dish_count: number; category_count: number };
  "order.dish_viewed": { dish_id: string; dish_name: string; category_id: string; price_rupiah: number; available: boolean; source: DishOpenSource };
  "order.customization_selected": { dish_id: string; group_id: string; option_id: string; selected: boolean; level: number };
  /** The guest pressed add but a required choice is missing. */
  "order.dish_add_blocked": { dish_id: string; missing_group_count: number };
  /** A dish with choices in Kak Servi's chat: its sheet opened, closed without adding, or added (ROB-03b). */
  "order.kak_servi_sheet": { dish_id: string; action: "opened" | "closed" | "added"; levels: number };
  /** Easy mode in Kak Servi's chat (#1110): turned on or off, a dish added from its list, or staff called. Counts only; the share who call staff is a metric of the board. */
  "order.kak_servi_easy": { action: "on" | "off" | "added" | "staff_called" };
  "order.cart_item_added": CartLineProps & { method: "quick" | "sheet" | "reorder" };
  "order.cart_item_removed": { dish_id: string; quantity: number; method: "quick" | "cart" };
  "order.cart_quantity_changed": { dish_id: string; from: number; to: number };
  "order.cart_viewed": CartTotals;
  "order.menu_searched": { query_length: number; result_count: number };
  "order.category_jumped": { category_id: string };
  "order.service_mode_changed": { from: ServiceMode | null; to: ServiceMode };
  "order.language_changed": { from: string; to: string };
  "order.checkout_started": CartTotals;
  "order.payment_channel_selected": { channel: PaymentChannel };
  "order.payment_opened": { channel: PaymentChannel; total_rupiah: number; demo: boolean; payment_id?: string };
  "order.payment_completed": { channel: PaymentChannel; total_rupiah: number; demo: boolean };
  "order.payment_cancelled": { channel: PaymentChannel };
  /** The server saved a guest order paid at the cashier or on a table's open bill. */
  "order.order_sent": { order_id: string; payment_status: string; item_count: number; total_rupiah: number };
  /** The server refused the order (closed, sold out, price changed…) or could not be reached. */
  "order.order_failed": { error_code: string };
  "order.success_viewed": { channel: PaymentChannel | null; total_rupiah: number | null; payment_status?: string };
  /** Guest points (ADR-035). The phone number and codes are never sent. */
  "order.loyalty_opened": { signed_in: boolean };
  "order.loyalty_signed_in": { verified: boolean };
  "order.voucher_chosen": { source: "wallet" | "typed" };
  "order.reward_redeemed": { points_spent: number };
  /** The optional email in Poin saya (#630). The address is never sent. */
  "order.email_optin_requested": { promo: boolean };
  "order.email_promo_stopped": Record<string, never>;
  // Servana Order (server)
  "order.order_saved": { order_id: string; merchant_slug: string; channel: string; payment_status: string; item_count: number; total_rupiah: number; replay: boolean; test: boolean };
  "order.order_refused": { merchant_slug: string; error_code: string };
  /** A gateway payment (a Snap transaction) was opened for an order paid online first. */
  "order.payment_started": { order_id: string; payment_id: string; provider: string; total_rupiah: number };
  /** The server verified a gateway payment and the order went to the kitchen. */
  "order.payment_verified": { order_id: string; payment_id: string; source: "notification" | "status_check" };
  /** A payment ended without settlement; tied to the same anonymous payment actor as payment_started. */
  "order.payment_ended": { order_id: string; payment_id: string; status: "expired" | "failed" | "cancelled"; source: "notification" | "status_check" };
  /** The guest pressed "Saya sudah bayar" and the server asked the gateway now. `outcome` is what the gateway answered; `seconds_open` is how long the payment had been open. */
  "order.pay_manual_check": { order_id: string; payment_id: string; method: string | null; outcome: "paid" | "pending" | "ended" | "unavailable"; seconds_open: number };
  /** A gateway notification was not applied: bad signature, unknown payment, or a status that did not match. */
  "order.payment_notification_rejected": { provider: string; reason: string; payment_id?: string };
  /** A signed gateway notification for a payment was stored (not a resend); status is the gateway's own word. Same payment actor as payment_started. */
  "order.payment_notification_received": { payment_id: string; provider: string; status: string };
  /** A gateway payment settled for more than its order could take (paid twice, cancelled, changed, or partly paid at the counter); a refund row waits for staff. */
  "order.payment_needs_refund": { order_id: string; payment_id: string; reason: "duplicate_payment" | "needs_refund" | "overpaid"; refund_rupiah: number };
  /** Payment behaviour that looks like abuse (many declined payments or open orders from one number, many automatic refunds for one merchant). A warning for staff and admins only: nothing is blocked. `subject` is a short hash, never the phone. */
  "order.payment_fraud_signal": { signal: "failed_payments_per_phone" | "open_orders_per_phone" | "auto_refunds_per_merchant"; subject: string; count: number; window_minutes: number };
  "order.payment_tick_skipped": { reason: "flag_off" };
  "order.payment_tick_completed": { checked: number; expired: number; paid: number; failed: number; counter_qris_checked: number; counter_qris_ended: number; counter_qris_paid: number; counter_qris_failed: number; test_orders_deleted: number; pay_cashier_sent: number; pay_cashier_retry: number; pay_cashier_failed: number; duration_ms: number };
  /** A guest rated a completed order (ADR-041). The comment and any contact stay out of the event. */
  "order.feedback_submitted": { order_id: string; merchant_slug: string; rating: number };

  // ------------------------------------------------------------------ Public site (browser)
  /** A WhatsApp button to Servana's sales team was pressed. `placement` names the button. */
  "site.whatsapp_clicked": { placement: SiteCtaPlacement; locale: string; page: string };
  /** The demo form opened WhatsApp or email with the request. Nothing the visitor typed is sent. */
  "site.demo_form_sent": { channel: "whatsapp" | "email"; locale: string; form: "full" | "short"; outlets: string; interest_count: number };
  /** Send was pressed with a required field empty. */
  "site.demo_form_blocked": { locale: string; form: "full" | "short" };

  // ------------------------------------------------------------------ Servana Studio (server)
  "studio.signed_in": { method: "password" };
  "studio.sign_in_failed": { reason: "missing" | "invalid" | "locked" | "rate_limited" };
  "studio.signed_out": Record<string, never>;
  "studio.merchant_signed_up": { merchant_id: string };
  "studio.sign_up_failed": { reason: "missing" | "invalid" | "rate_limited" | "email_taken" };
  "studio.action_denied": StaffActionProps & { action: StudioAction | CrmAction };
  "studio.action_rejected": StaffActionProps & { action: StudioAction | CrmAction; reason: "input" | "rule" | "storage" };
  "studio.ai_used": { merchant_id: string; feature: "describe_dish" | "suggest_customizations" | "extract_menu" | "draft_message" | "pick_promo"; ok: boolean; reason?: string; dish_count?: number; file_count?: number };
  /** A bulk menu edit was applied or undone. Counts only: no item names, no prices. */
  "studio.menu_bulk_summary": { merchant_id: string; source: "table" | "paste" | "csv" | "ai" | "undo"; row_count: number; change_count: number; field_count: number; store_count: number };
  "studio.menu_imported": { merchant_id: string; dish_count: number; category_count: number };
  /** "Ceritakan usaha" was answered (#159). Only the chosen options, never the store name. */
  "studio.onboarding_profile_saved": { merchant_id: string; business_type: string; store_band: string; guest_channels: string };
  /** The owner opened the guest page with a test pass ("Coba pesan sebagai tamu", ADR-058). */
  "studio.test_order_started": { merchant_id: string };
  /** A CRM report was downloaded as CSV. How many rows and whether contact was unmasked; never the rows. */
  "crm.report_exported": StaffActionProps & { report: "members" | "points"; rows: number; full_contact: boolean };
  "studio.invite_accepted": { new_account: boolean };
  /** A platform admin changed something in the platform console (ADR-033). `action` is a platform audit action. */
  "studio.platform_action": { action: string };
  /** The platform console refused a change: bad input or a platform rule. The message is not sent. */
  "studio.platform_action_rejected": { action: string };
  "studio.platform_admin_joined": { new_account: boolean };
  "studio.password_reset_used": Record<string, never>;
  "studio.password_reset_asked": { limited: boolean };
  "studio.password_reset_mail_failed": Record<string, never>;
} & StudioActionEvents & CrmActionEvents & CounterEvents & SystemEvents & PlatformEvents;

/** Studio form actions: one event each, `studio.<action>`, all with {@link StaffActionProps}. */
export const STUDIO_ACTIONS = [
  // menu
  "category_created", "category_renamed", "category_deleted", "category_moved", "category_dishes_added",
  "dish_quick_added", "dish_quick_add_undone", "dish_change_undone", "dish_updated", "dish_deleted", "dish_counter_settings_saved", "dish_synonyms_saved",
  "customization_group_created", "customization_group_updated", "customization_group_deleted", "customization_group_unshared", "customization_group_moved", "customization_groups_reused",
  "customization_option_added", "customization_option_updated", "customization_option_removed", "customization_option_moved",
  "suggested_group_added", "store_prices_saved",
  "menu_bulk_previewed", "menu_bulk_applied", "menu_bulk_undone", "menu_ai_suggestion_discarded",
  "dish_photo_uploaded", "dish_photo_made_primary", "dish_photo_deleted",
  "featured_dishes_saved", "dish_pairings_saved", "menu_schedule_saved",
  "menu_tag_created", "menu_tag_updated", "menu_tag_moved", "menu_tag_deleted", "dish_tags_saved",
  "banner_saved", "banner_deleted",
  // stock
  "dish_stock_tracking_changed", "stock_recorded", "stock_settings_saved",
  // ingredients and recipes (ADR-051)
  "ingredient_saved", "ingredient_archived", "ingredient_stock_recorded", "ingredient_store_price_saved", "recipe_saved",
  // operating costs (ADR-052)
  "operating_cost_saved", "operating_cost_deleted",
  // stores, channels, tables
  "store_created", "store_updated", "store_colors_saved", "channel_saved", "hours_saved", "closure_added", "closure_removed",
  "store_paused", "agent_switch_saved", "merchant_settings_saved", "store_settings_saved", "table_updated",
  "tables_added", "table_qr_rotated", "table_qr_restored", "store_setup_copied", "store_copy_undone",
  // reservations
  "reservation_settings_saved", "reservation_hours_saved",
  // order forms and order modes (ADR-038)
  "form_template_saved", "form_template_deleted", "order_mode_saved", "order_mode_deleted",
  // devices and printers
  "device_enabled_changed", "device_channels_saved",
  "queue_screen_created", "queue_screen_rotated", "queue_screen_revoked",
  "print_station_saved", "print_station_removed", "print_station_routes_saved",
  // charges and payments
  "charge_created", "charge_updated", "charge_deleted", "charge_moved", "store_charge_saved", "rounding_saved",
  "merchant_payment_methods_saved", "store_payment_methods_saved", "store_payment_order_saved", "payment_gateway_saved", "payment_refund_marked",
  "store_edc_terminal_saved",
  "pay_gateway_connected", "pay_account_saved", "pay_method_saved", "pay_store_method_saved", "pay_refund_requested", "pay_refund_completed", "pay_test_started", "store_pay_channels_saved", "store_pay_channels_copied",
  // promotions
  "promotion_created", "promotion_updated", "promotion_active_changed",
  // brand
  "brand_saved", "brand_image_saved", "store_cover_saved", "brand_created", "brand_deleted", "store_brands_saved", "brand_theme_changed",
  "receipt_template_saved", "receipt_image_uploaded",
  // staff and roles
  "staff_invited", "staff_invite_renewed", "staff_invite_revoked", "staff_member_updated", "staff_member_active_changed",
  "staff_pin_set", "staff_pin_cleared", "staff_reset_link_created", "order_buzzer_changed",
  "role_created", "role_updated", "role_deleted",
  // reports
  "shift_anomaly_labeled", "shift_anomalies_recomputed", "shift_anomaly_thresholds_saved", "shift_anomaly_thresholds_reset",
  "recon_explained", "recon_explained_undone",
  // daily summary
  "owner_summary_saved", "owner_summary_recipient_added", "owner_summary_consent_resent", "owner_summary_recipient_removed", "owner_summary_sample_sent",
  // order by WhatsApp settings
  "wa_order_saved", "wa_order_staff_added", "wa_order_staff_removed", "wa_order_handed_back", "wa_number_requested", "wa_number_cancelled", "wa_number_qr_started",
  // Kak Servi settings
  "robot_character_saved", "robot_avatar_saved", "robot_offers_saved", "robot_wa_saved", "robot_bundle_saved", "robot_bundle_removed", "robot_web_saved", "robot_quota_saved", "robot_quota_requested", "robot_trial_run", "robot_menu_book_built", "robot_menu_book_style_saved",
] as const;
export type StudioAction = (typeof STUDIO_ACTIONS)[number];
type StudioActionEvents = { [A in StudioAction as `studio.${A}`]: StaffActionProps };

/** CRM changes made in Studio: `crm.<action>`, all with {@link StaffActionProps}. */
export const CRM_ACTIONS = [
  "program_saved", "tiers_saved", "voucher_program_saved", "voucher_issued", "voucher_voided", "points_adjusted",
  "customer_profile_updated", "customer_consent_changed", "customer_erased", "erased_marker_revoked", "test_customer_added",
  "segment_saved", "segment_deleted", "template_saved", "style_text_saved", "style_text_reset", "style_text_tested", "review_invite_tested",
  "campaign_saved", "campaign_scheduled", "campaign_cancelled",
  "automation_saved", "automation_toggled",
  "offer_rule_saved", "offer_rule_toggled", "offer_rule_deleted",
  "feedback_settings_saved", "review_invite_settings_saved",
  "win_campaign_saved",
  "starter_pack_applied", "starter_pack_undone", "points_reward_added",
  "suggestion_sent", "points_reminder_switched_on",
] as const;
export type CrmAction = (typeof CRM_ACTIONS)[number];
type CrmActionEvents = { [A in CrmAction as `crm.${A}`]: StaffActionProps };

/** Counter commands (docs/COUNTER_API.md) and the event each one records when it is applied. */
export const COUNTER_COMMAND_EVENTS = {
  "shift.open": "counter.shift_opened",
  "shift.close": "counter.shift_closed",
  "cash_movement.create": "counter.cash_moved",
  "order.create": "counter.order_created",
  "order.void_items": "counter.items_voided",
  "order.discount": "counter.discount_applied",
  "order.remove_discount": "counter.discount_removed",
  "order.cancel": "counter.order_cancelled",
  "order.delete_test": "counter.test_order_deleted",
  "order.send_receipt": "counter.receipt_sent",
  "order.customer_phone": "counter.customer_number_attached",
  "order.member_voucher": "counter.member_voucher_used",
  "order.member_reward": "counter.member_reward_redeemed",
  "order.wa_code": "counter.wa_code_redeemed",
  "payment.create": "counter.payment_taken",
  "table_session.open": "counter.table_opened",
  "table_session.move": "counter.table_moved",
  "table_session.request_bill": "counter.bill_requested",
  "table_session.close": "counter.table_closed",
  "table_session.customer_phone": "counter.bill_number_attached",
  "table_session.member_voucher": "counter.bill_member_voucher_used",
  "table_session.member_reward": "counter.bill_member_reward_redeemed",
  "reservation.mark": "counter.reservation_marked",
  "service_request.resolve": "counter.service_request_resolved",
  "refund.complete": "counter.refund_completed",
  "kitchen.update": "counter.kitchen_status_changed",
  "stock.movement": "counter.stock_moved",
  "stock.count": "counter.stock_counted",
  "stock.settings": "counter.stock_settings_saved",
  "print.kitchen": "counter.kitchen_tickets_printed",
  "print.document": "counter.document_printed",
  "print.claim": "counter.print_job_claimed",
  "print.status": "counter.print_job_reported",
  "print.resolve": "counter.print_job_resolved",
  "print.record": "counter.offline_print_recorded",
  "store.update": "counter.store_updated",
  "store.channel": "counter.store_channel_changed",
  "dish.availability": "counter.dish_availability_changed",
  "device.stations": "counter.device_stations_saved",
  "day.close": "counter.day_closed",
} as const;
export type CounterCommandType = keyof typeof COUNTER_COMMAND_EVENTS;
type CounterCommandEvents = { [C in CounterCommandType as (typeof COUNTER_COMMAND_EVENTS)[C]]: CounterCommandProps };

interface CounterDeviceProps {
  merchant_id: string;
  store_id: string;
  device_id: string;
}

/** Counter tabs, plus the pairing and sign-in gates. */
export type CounterScreen = "sell" | "orders" | "reservations" | "tables" | "prints" | "shift" | "settings" | "manage" | "pair" | "setup" | "signin";

type CounterEvents = CounterCommandEvents & {
  "counter.command_rejected": CounterCommandProps & { error_code: string };
  "counter.cashier_signed_in": CounterDeviceProps & { role: string };
  "counter.cashier_sign_in_failed": { error_code: string };
  "counter.cashier_signed_out": CounterDeviceProps;
  "counter.device_enrolled": CounterDeviceProps;
  "counter.device_enroll_refused": { error_code: string };
  "counter.sync_pushed": CounterDeviceProps & { commands: number; applied: number; rejected: number; app_version: string | null };
  // browser, inside the Counter app
  "counter.screen_viewed": { screen: CounterScreen };
  "counter.connection_changed": { online: boolean };
};

type SystemEvents = {
  "crm.tick_completed": {
    relayed: number;
    relay_failed: number;
    released_point_holds: number;
    released_voucher_holds: number;
    expired_points: number;
    expired_vouchers: number;
    campaigns_run: number;
    campaign_messages: number;
    automation_messages: number;
    sent: number;
    failed: number;
    waiting: number;
    nightly_merchants: number;
    owner_summaries_built: number;
    owner_summaries_sent: number;
    failed_steps: number;
    duration_ms: number;
  };
  "crm.tick_skipped": { reason: "flag_off" };
  /** One call to the inbound WhatsApp webhook (ADR-065, ADR-073) and what it decided; never the message itself. */
  "crm.whatsapp_inbound": {
    outcome: "activated" | "promo_stopped" | "not_keyword" | "not_locked" | "ambiguous" | "unknown_merchant" | "other_channel" | "not_customer" | "unrecognised" | "duplicate" | "unauthorized" | "not_configured" | "ignored" | "stale" | "rate_limited" | "keyword_answered" | "switch_off";
    status: number;
    /** Left out: OpenWA is the only sender. */
    provider?: "openwa";
    /** For a BERHENTI that stopped promos: whether its reply went out (ADR-071). */
    reply?: "sent" | "failed" | "no_sender";
  };
  "pos.tick_completed": { kitchen_released: number; errors: number; duration_ms: number };
};

/** Aggregate database timings without SQL, values, or row data. */
type PlatformEvents = {
  "platform.database_query_slow": { operation: "select" | "insert" | "update" | "delete" | "other"; duration_ms: number };
};

export type TelemetryEvent = keyof EventCatalog;
export type EventProps<E extends TelemetryEvent> = EventCatalog[E];

/** The service an event belongs to, from its prefix. */
export function serviceOf(event: TelemetryEvent): TelemetryService {
  return event.slice(0, event.indexOf(".")) as TelemetryService;
}

export function counterCommandEvent(type: string): (typeof COUNTER_COMMAND_EVENTS)[CounterCommandType] | null {
  return Object.hasOwn(COUNTER_COMMAND_EVENTS, type) ? COUNTER_COMMAND_EVENTS[type as CounterCommandType] : null;
}
