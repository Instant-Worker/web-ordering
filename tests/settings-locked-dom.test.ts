// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { readSettingsForm, type SettingKey, type SettingValues } from "@/server/settings/fields";

/*
 * A locked setting (`SettingField.permission`) sends nothing from the form, so a save of the other
 * settings is not refused for it. Today the only locked field is a number; a locked yes/no used to send
 * its hidden "false" and read as a change to false (review of #391). The form is rendered with an
 * existing yes/no passed in `locked`, as a future locked one would be.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const LOCKED: SettingKey[] = ["allow_item_notes", "discount_pin_over_percent"];

describe("a locked setting on the settings form", () => {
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

  const read = (perStore: boolean) => {
    const result = readSettingsForm(new FormData(host.querySelector("form")!), perStore);
    expect(result.ok).toBe(true);
    return result.ok ? result.changes : {};
  };

  it("sends nothing for a locked yes/no or number on the merchant's page, and the rest as before", () => {
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant, locked: LOCKED })));
    for (const input of host.querySelectorAll<HTMLInputElement>('input[name="allow_item_notes"]')) expect(input.disabled).toBe(true);
    const changes = read(false);
    for (const key of LOCKED) expect(changes).not.toHaveProperty(key);
    // An unlocked yes/no still reads as false when unticked.
    expect(changes).toMatchObject({ require_name: false, require_phone: true, payment_timeout_min: 15 });
  });

  it("sends nothing for a store's own locked value either", () => {
    const overrides = { allow_item_notes: false, payment_timeout_min: 20 } as const;
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant, overrides, storeId: "s1", version: 3, locked: LOCKED })));
    const changes = read(true);
    expect(changes).not.toHaveProperty("allow_item_notes");
    expect(changes).toMatchObject({ payment_timeout_min: 20 });
  });

  it("still reads a yes/no that is not locked", () => {
    act(() => root!.render(createElement(SettingsForm, { action: async () => ({}), merchant })));
    expect(read(false)).toMatchObject({ allow_item_notes: true, require_name: false });
  });
});
