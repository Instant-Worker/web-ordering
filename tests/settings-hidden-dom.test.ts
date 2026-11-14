// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { SETTING_FIELDS, SHOWN_FIELDS, crossCheck, readSettingsForm, type SettingKey, type SettingValues } from "@/server/settings/fields";

/*
 * Studio settings that no code reads yet (#368): "Pesanan masuk" (Kasir menerima dulu) with its time
 * limit, and "Tamu boleh membatalkan sebelum pesanan diterima". They are hidden until they work, and a
 * save of the page keeps whatever the merchant stored for them. "Kirim struk digital lewat" is shown
 * again since #402 (settings-receipt-channel-dom.test.ts).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HIDDEN: SettingKey[] = ["accept_mode", "accept_timeout_min", "customer_can_cancel"];
const LABELS = ["Pesanan masuk", "Batas waktu kasir menerima", "Tamu boleh membatalkan sebelum pesanan diterima"];

const merchant: SettingValues = {
  web_ordering_mode: "order",
  sold_out_display: "show_disabled",
  allow_item_notes: true,
  max_qty_per_item: 20,
  max_modifier_depth: 5,
  allow_guest: true,
  show_name: true,
  require_name: false,
  show_phone: true,
  require_phone: true,
  require_otp: false,
  require_email: false,
  tracking_consent_required: true,
  payment_timeout_min: 15,
  accept_mode: "manual",
  accept_timeout_min: 5,
  customer_can_cancel: true,
  default_prep_min: 15,
  slot_min: 15,
  max_orders_per_slot: null,
  last_order_before_close_min: 30,
  business_day_cutoff: "04:00",
  order_number_mode: "queue",
  queue_prefix: "A",
  queue_start: 1,
  queue_reset: "daily",
  receipt_channel: "whatsapp",
  receipt_footer: null,
  email_receipts_enabled: true,
  notify_sound: true,
  discount_pin_over_percent: 20,
  guest_landing: "menu",
  back_url: null,
  print_takeaway_receipt: true,
  print_shift_sales: true,
  print_table_checker: false,
  print_sold_out: false,
  buzzer_mode: "off",
  buzzer_max: 99,
};

describe("settings no code reads yet", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("are exactly the three still waiting, and still known to the server", () => {
    expect(SETTING_FIELDS.filter((field) => field.hidden).map((field) => field.key).sort()).toEqual([...HIDDEN].sort());
    expect(SHOWN_FIELDS.some((field) => HIDDEN.includes(field.key))).toBe(false);
  });

  it("are not on the merchant's settings page, and their empty group is not in the page's menu", () => {
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant })));
    for (const label of LABELS) expect(host.textContent).not.toContain(label);
    for (const key of HIDDEN) expect(host.querySelector(`[name="${key}"]`)).toBeNull();
    const nav = [...host.querySelectorAll(".studio-anchor-nav a")].map((a) => a.textContent);
    expect(nav).not.toContain("Menerima pesanan");
    // "Struk" keeps its other settings.
    expect(nav).toContain("Struk");
    expect(host.textContent).toContain("Catatan di bawah struk");
  });

  it("keep their stored values when the merchant's page is saved", () => {
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant })));
    const read = readSettingsForm(new FormData(host.querySelector("form")!), false);
    expect(read.ok).toBe(true);
    const changes = read.ok ? read.changes : {};
    // An unticked checkbox reads as false, so a hidden one must not be read at all.
    for (const key of HIDDEN) expect(changes).not.toHaveProperty(key);
    expect(changes).toMatchObject({ payment_timeout_min: 15, require_phone: true });
  });

  it("keep a store's own values when the store's page is saved", () => {
    const overrides = { customer_can_cancel: false, payment_timeout_min: 20 } as const;
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant, overrides, storeId: "s1", version: 3 })));
    for (const label of LABELS) expect(host.textContent).not.toContain(label);
    const read = readSettingsForm(new FormData(host.querySelector("form")!), true);
    const changes = read.ok ? read.changes : {};
    for (const key of HIDDEN) expect(changes).not.toHaveProperty(key);
    expect(changes).toMatchObject({ payment_timeout_min: 20 });
  });

  it("never refuse a save of another setting", () => {
    // "Kirim struk digital lewat: WhatsApp" stored, and the owner turns off "Wajib isi nomor HP" (#402:
    // a receipt goes to the guests who left a number).
    expect(crossCheck({ ...merchant, require_phone: false })).toBeNull();
    expect(crossCheck({ ...merchant, receipt_channel: "email", require_email: false })).toBeNull();
    // The rules on settings that are shown still hold.
    expect(crossCheck({ ...merchant, require_otp: true, require_phone: false })).toMatch(/OTP/);
  });
});
