// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { SHOWN_FIELDS, SHOWN_STORE_FIELDS, WHATSAPP_PENDING_NOTE, lockedSettingKeys, readSettingsForm, type SettingValues } from "@/server/settings/fields";

/*
 * "Kirim struk digital lewat" is back in Studio (#402, PM ordering on #592). While WhatsApp cannot send,
 * it is shown disabled with "Aktif setelah WhatsApp tersambung", and a save leaves the stored value.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Kirim struk digital lewat";

const merchant = {
  web_ordering_mode: "order",
  sold_out_display: "show_disabled",
  allow_item_notes: true,
  max_qty_per_item: 20,
  max_modifier_depth: 5,
  allow_guest: true,
  show_name: true,
  require_name: false,
  show_phone: true,
  require_phone: false,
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
} satisfies SettingValues;

const everyPermission = () => true;

describe("Kirim struk digital lewat in Studio (#402)", () => {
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

  const render = (whatsAppReady: boolean, values: SettingValues = merchant) =>
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant: values, locked: lockedSettingKeys(everyPermission, whatsAppReady) })));
  const read = () => readSettingsForm(new FormData(host.querySelector("form")!), false);
  const row = () => [...host.querySelectorAll(".studio-setting")].find((el) => el.textContent?.includes(LABEL)) ?? null;
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('[name="receipt_channel"]')];

  it("is on the merchant's and every store's settings page again, with the PM's help line", () => {
    expect(SHOWN_FIELDS.map((field) => field.key)).toContain("receipt_channel");
    expect(SHOWN_STORE_FIELDS.map((field) => field.key)).toContain("receipt_channel");
    render(true);
    expect(row()!.querySelector("small")!.textContent).toBe("Struk dikirim ke tamu yang mengisi nomor HP.");
  });

  it("offers WhatsApp and Tidak dikirim only: no Email until email receipts are sent", () => {
    render(true);
    expect(inputs().map((input) => input.value)).toEqual(["whatsapp", "none"]);
    expect(row()!.textContent).not.toMatch(/Email|Segera hadir/);
  });

  it("shows a stored Email as Tidak dikirim, what the app does with it, and keeps it on a save", () => {
    render(true, { ...merchant, receipt_channel: "email" });
    expect(inputs().find((input) => input.value === "none")!.checked).toBe(true);
    let result = read();
    expect(result.ok && result.changes).not.toHaveProperty("receipt_channel");
    // Picking WhatsApp changes it.
    act(() => inputs().find((input) => input.value === "whatsapp")!.click());
    result = read();
    expect(result.ok && result.changes).toMatchObject({ receipt_channel: "whatsapp" });
    // Locked while WhatsApp is not connected: also kept.
    act(() => root!.unmount());
    root = createRoot(host);
    render(false, { ...merchant, receipt_channel: "email" });
    result = read();
    expect(result.ok && result.changes).not.toHaveProperty("receipt_channel");
  });

  it("refuses an Email sent by hand", () => {
    const form = new FormData();
    form.set("receipt_channel", "email");
    expect(readSettingsForm(form, false)).toMatchObject({ ok: false });
  });

  it("is disabled, with the reason, while WhatsApp is not connected, and a save keeps the stored value", () => {
    expect(lockedSettingKeys(everyPermission, false)).toContain("receipt_channel");
    render(false);
    expect(row()).not.toBeNull();
    expect(row()!.textContent).toContain(WHATSAPP_PENDING_NOTE);
    expect(WHATSAPP_PENDING_NOTE).toBe("Aktif setelah WhatsApp tersambung.");
    expect(inputs().length).toBeGreaterThan(0);
    for (const input of inputs()) expect(input.disabled).toBe(true);
    const read = readSettingsForm(new FormData(host.querySelector("form")!), false);
    expect(read.ok && read.changes).not.toHaveProperty("receipt_channel");
  });

  it("can be changed once WhatsApp is connected, with no note", () => {
    expect(lockedSettingKeys(everyPermission, true)).not.toContain("receipt_channel");
    render(true);
    expect(row()!.textContent).not.toContain(WHATSAPP_PENDING_NOTE);
    for (const input of inputs()) expect(input.disabled).toBe(false);
    const none = inputs().find((input) => input.value === "none")!;
    act(() => none.click());
    const read = readSettingsForm(new FormData(host.querySelector("form")!), false);
    expect(read.ok && read.changes).toMatchObject({ receipt_channel: "none" });
  });

  it("counts as connected when Counter's Kirim struk does: a WhatsApp sender and a public address", () => {
    expect(whatsAppReceiptsAvailable({ CRM_MESSAGE_SENDER: "off", ORDER_BASE_URL: "https://pesan.example.id" })).toBe(false);
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: undefined })).toBe(false);
  });
});
