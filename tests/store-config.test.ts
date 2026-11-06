import { effectiveTiming } from "@/lib/stores/channel-rules";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import {
  FIELD_BY_KEY,
  SETTING_FIELDS,
  STORE_FIELDS,
  crossCheck,
  lockedSettingKeys,
  mergeSettings,
  overMaxHint,
  parseSetting,
  type SettingValues,
} from "@/server/settings/fields";
import { hoursProblem, localClock, openState } from "@/server/stores/hours";
import { GUEST_MAX_DEPTH, GUEST_MAX_QTY } from "@/lib/ordering/guest-order";

vi.mock("server-only", () => ({}));

const config = await import("@/server/stores/config");
const tables = await import("@/server/stores/tables");
const forms = await import("@/server/stores/forms");
const { StoreAccessError } = await import("@/server/stores/access");
const { StoreConfigError } = config;
const duplicate = await import("@/server/stores/duplicate");

const field = (key: string) => FIELD_BY_KEY.get(key as never)!;

describe("setting fields", () => {
  it("parses each kind and refuses what is out of range", () => {
    expect(parseSetting(field("payment_timeout_min"), "15")).toEqual({ ok: true, value: 15 });
    expect(parseSetting(field("payment_timeout_min"), "0").ok).toBe(false);
    expect(parseSetting(field("payment_timeout_min"), "121").ok).toBe(false);
    expect(parseSetting(field("payment_timeout_min"), "1.5").ok).toBe(false);
    expect(parseSetting(field("max_orders_per_slot"), "")).toEqual({ ok: true, value: null });
    expect(parseSetting(field("queue_start"), "").ok).toBe(false);
    expect(parseSetting(field("require_phone"), "true")).toEqual({ ok: true, value: true });
    expect(parseSetting(field("require_phone"), "on").ok).toBe(false);
    expect(parseSetting(field("accept_mode"), "manual")).toEqual({ ok: true, value: "manual" });
    expect(parseSetting(field("accept_mode"), "later").ok).toBe(false);
    expect(parseSetting(field("business_day_cutoff"), "04:00:00")).toEqual({ ok: true, value: "04:00" });
    expect(parseSetting(field("business_day_cutoff"), "24:00").ok).toBe(false);
    // "Jumlah maksimal per item" stops at the guest bound, so a store limit is never shadowed by it (Hermes on #220).
    expect(parseSetting(field("max_qty_per_item"), String(GUEST_MAX_QTY))).toEqual({ ok: true, value: GUEST_MAX_QTY });
    expect(parseSetting(field("max_qty_per_item"), String(GUEST_MAX_QTY + 1)).ok).toBe(false);
    // "Tingkat pilihan maksimal" stops at what a guest can order, so a level is never saved and then not shown (ORD-13, PM C2.2).
    expect(parseSetting(field("max_modifier_depth"), String(GUEST_MAX_DEPTH))).toEqual({ ok: true, value: GUEST_MAX_DEPTH });
    expect(parseSetting(field("max_modifier_depth"), String(GUEST_MAX_DEPTH + 1)).ok).toBe(false);
    expect(parseSetting(field("max_modifier_depth"), "0").ok).toBe(false);
    expect(parseSetting(field("queue_prefix"), " b2 ")).toEqual({ ok: true, value: "B2" });
    expect(parseSetting(field("queue_prefix"), "ABCDE").ok).toBe(false);
    expect(parseSetting(field("queue_prefix"), "A-").ok).toBe(false);
    expect(parseSetting(field("receipt_footer"), "   ")).toEqual({ ok: true, value: null });
    expect(parseSetting(field("receipt_footer"), "x".repeat(301)).ok).toBe(false);
  });

  it("accepts a Back URL only over https, with a host, no login and at most 300 characters", () => {
    expect(parseSetting(field("guest_landing"), "welcome")).toEqual({ ok: true, value: "welcome" });
    expect(parseSetting(field("guest_landing"), "landing").ok).toBe(false);
    const back = field("back_url");
    expect(parseSetting(back, " https://nostro.co.id/menu ")).toEqual({ ok: true, value: "https://nostro.co.id/menu" });
    // Stored the way the database check and the guest page expect: lower-case scheme and host.
    expect(parseSetting(back, "HTTPS://Example.COM/x")).toEqual({ ok: true, value: "https://example.com/x" });
    expect(parseSetting(back, "Https://nostro.co.id")).toEqual({ ok: true, value: "https://nostro.co.id/" });
    expect(parseSetting(back, "")).toEqual({ ok: true, value: null });
    expect(parseSetting(back, "http://nostro.co.id")).toEqual({ ok: false, error: expect.stringMatching(/https/) });
    expect(parseSetting(back, "javascript:alert(1)").ok).toBe(false);
    expect(parseSetting(back, "JavaScript://nostro.co.id/%0aalert(1)").ok).toBe(false);
    expect(parseSetting(back, "data:text/html,hi").ok).toBe(false);
    expect(parseSetting(back, "//nostro.co.id").ok).toBe(false);
    expect(parseSetting(back, "nostro.co.id").ok).toBe(false);
    expect(parseSetting(back, "https://kasir:rahasia@nostro.co.id").ok).toBe(false);
    expect(parseSetting(back, "https://").ok).toBe(false);
    expect(parseSetting(back, `https://nostro.co.id/${"a".repeat(300)}`)).toEqual({ ok: false, error: expect.stringMatching(/300/) });
    expect(parseSetting(back, `https://nostro.co.id/${"a".repeat(279)}`).ok).toBe(true);
  });

  it("reads the manual-discount limit as a whole percent from 0 to 100, changed only by an owner or a manager (#374)", () => {
    const limit = field("discount_pin_over_percent");
    expect(limit.label).toBe("Diskon manual tanpa PIN maksimal (%)");
    expect(STORE_FIELDS.map((f) => f.key)).toContain("discount_pin_over_percent");
    expect(parseSetting(limit, "20")).toEqual({ ok: true, value: 20 });
    expect(parseSetting(limit, "0")).toEqual({ ok: true, value: 0 });
    expect(parseSetting(limit, "100")).toEqual({ ok: true, value: 100 });
    for (const bad of ["101", "-1", "12.5", "", "dua puluh"]) expect(parseSetting(limit, bad).ok, bad).toBe(false);
    // Owner (every permission) and Manajer toko (store.write and order.discount) may change it; anyone else sees it locked.
    const holding = (...codes: string[]) => (code: string) => codes.includes(code);
    expect(lockedSettingKeys(holding("store.write", "order.discount"), true)).toEqual(["order_ui_version"]);
    expect(lockedSettingKeys(holding("store.write"), true)).toEqual(["order_ui_version", "discount_pin_over_percent"]);
    // Only a platform admin (every code, including platform.admin) unlocks the guest UI version.
    expect(lockedSettingKeys(() => true, true)).toEqual([]);
  });

  it("shows the manual-discount limit read-only, with the reason, to staff who may not change it (#374)", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { SettingsForm } = await import("@/components/admin/SettingsForm");
    const input = /<input[^>]*name="discount_pin_over_percent"[^>]*>/;
    const open = renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: base }));
    expect(open).toContain("Diskon manual tanpa PIN maksimal (%)");
    expect(open.match(input)?.[0]).not.toContain("disabled");
    const shut = renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: base, locked: ["discount_pin_over_percent"] }));
    expect(shut.match(input)?.[0]).toContain("disabled");
    expect(shut).toContain("Perlu izin “Beri diskon manual dengan alasan” untuk mengubahnya.");
    // Other settings stay editable.
    expect(shut.match(/<input[^>]*name="payment_timeout_min"[^>]*>/)?.[0]).not.toContain("disabled");
  });

  it("keeps the guest UI version to the merchant and to platform admins (ORD2-12)", () => {
    const version = field("order_ui_version");
    expect(version.merchantOnly).toBe(true);
    expect(STORE_FIELDS.map((f) => f.key)).not.toContain("order_ui_version");
    expect(parseSetting(version, "v2")).toEqual({ ok: true, value: "v2" });
    expect(parseSetting(version, "v3").ok).toBe(false);
    // A role never holds the code; a platform admin passes every permission check.
    expect(lockedSettingKeys(() => false, true)).toContain("order_ui_version");
    expect(lockedSettingKeys((code) => code !== "platform.admin", true)).toContain("order_ui_version");
    expect(lockedSettingKeys(() => true, true)).not.toContain("order_ui_version");
  });

  it("covers every column of merchant_settings it names, and nothing twice", () => {
    const keys = SETTING_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  const base: SettingValues = {
    web_ordering_mode: "order",
    sold_out_display: "show_disabled",
    allow_item_notes: true,
    max_qty_per_item: 20,
    max_modifier_depth: 5,
    order_ui_version: "classic",
    allow_guest: true,
    require_name: true,
    require_phone: true,
    require_otp: false,
    require_email: false,
    tracking_consent_required: true,
    payment_timeout_min: 15,
    accept_mode: "auto",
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
    guest_landing: "menu",
    back_url: null,
    print_takeaway_receipt: true,
    print_shift_sales: true,
    print_table_checker: false,
    print_sold_out: false,
    buzzer_mode: "off",
    buzzer_max: 99,
    discount_pin_over_percent: 20,
  };

  it("explains a saved maximum per dish above 50 on the page, and when another setting is saved (#249 review)", async () => {
    const stale: SettingValues = { ...base, max_qty_per_item: 100 };
    const hint = "Sekarang 100, maksimal 50. Turunkan dulu.";
    expect(overMaxHint(field("max_qty_per_item"), 100)).toBe(hint);
    expect(overMaxHint(field("max_qty_per_item"), 50)).toBeNull();

    // The page shows the number it holds and why it must come down, tied to the field for screen readers.
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { SettingsForm } = await import("@/components/admin/SettingsForm");
    const html = renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: stale }));
    expect(html).toContain(hint);
    expect(html).toMatch(/id="setting-max_qty_per_item"[^>]*aria-describedby="setting-max_qty_per_item-hint"|aria-describedby="setting-max_qty_per_item-hint"[^>]*id="setting-max_qty_per_item"/);
    expect(renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: base }))).not.toContain("Turunkan dulu");

    // The form also sends the number it was shown with, so the save it blocks can name it (#267).
    expect(html).toContain('name="saved:max_qty_per_item" value="100"');

    // Saving the page sends every field, as the form does. Changing another setting with the old value
    // still on the page is refused with the same sentence, never a bare range error; at 50 it goes through.
    const send = (values: SettingValues, saved: Partial<Record<string, string>> = { max_qty_per_item: "100" }) =>
      SETTING_FIELDS.map((f) => parseSetting(f, values[f.key] === null ? "" : String(values[f.key]), saved[f.key])).find((r) => !r.ok);
    expect(send({ ...stale, payment_timeout_min: 20 })).toEqual({ ok: false, error: `${field("max_qty_per_item").label}: ${hint}` });
    expect(send({ ...stale, payment_timeout_min: 20, max_qty_per_item: 50 })).toBeUndefined();
  });

  it("marks a saved depth above 5 on the page and refuses saving another setting with it, leaving the saved number alone (ORD-13)", async () => {
    const stale: SettingValues = { ...base, max_modifier_depth: 8 };
    const hint = "Sekarang 8 tingkat, maksimal 5 tingkat. Turunkan dulu.";
    expect(overMaxHint(field("max_modifier_depth"), 8)).toBe(hint);
    expect(overMaxHint(field("max_modifier_depth"), 5)).toBeNull();
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { SettingsForm } = await import("@/components/admin/SettingsForm");
    expect(renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: stale }))).toContain(hint);
    expect(renderToStaticMarkup(createElement(SettingsForm, { action: async () => ({}), merchant: base }))).not.toContain("Turunkan dulu");
    expect(parseSetting(field("max_modifier_depth"), "8", "8")).toEqual({ ok: false, error: `${field("max_modifier_depth").label}: ${hint}` });
  });

  it("gives a number the owner just typed the plain range, not \"Sekarang\" (#267)", () => {
    const range = { ok: false, error: `${field("max_qty_per_item").label}: antara 1 dan 50.` };
    // Typed over a saved 20, or with nothing saved to compare: the plain range.
    expect(parseSetting(field("max_qty_per_item"), "100", "20")).toEqual(range);
    expect(parseSetting(field("max_qty_per_item"), "100")).toEqual(range);
    expect(parseSetting(field("payment_timeout_min"), "121").ok).toBe(false);
    expect(parseSetting(field("payment_timeout_min"), "121")).not.toEqual(expect.objectContaining({ error: expect.stringContaining("Sekarang") }));
    // The saved number left as it was names itself.
    expect(parseSetting(field("max_qty_per_item"), "100", "100")).toEqual({ ok: false, error: `${field("max_qty_per_item").label}: Sekarang 100, maksimal 50. Turunkan dulu.` });
  });

  it("checks combinations across settings", () => {
    expect(crossCheck(base)).toBeNull();
    expect(crossCheck({ ...base, require_otp: true, require_phone: false, receipt_channel: "none" })).toMatch(/OTP/);
    expect(crossCheck({ ...base, allow_guest: false, require_phone: false, receipt_channel: "none" })).toMatch(/tamu/);
    // "Kirim struk digital lewat" refuses no save (#402): receipts go to the guests who left a number.
    expect(crossCheck({ ...base, require_phone: false })).toBeNull();
    expect(crossCheck({ ...base, receipt_channel: "email" })).toBeNull();
  });

  it("names the setting a database check refused only when the constraint is that setting's own", () => {
    const refused = (table: "merchant_settings" | "store_settings", constraint: string) => {
      try {
        config.friendlySettingsError(table)({ code: "23514", constraint });
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(refused("merchant_settings", "merchant_settings_back_url_check")).toBe(
      `${field("back_url").label}: nilai ini tidak bisa disimpan. Periksa lagi isinya.`,
    );
    expect(refused("store_settings", "store_settings_guest_landing_check")).toBe(
      `${field("guest_landing").label}: nilai ini tidak bisa disimpan. Periksa lagi isinya.`,
    );
    // A name that only contains a key, or belongs to the other table, does not borrow that key's label.
    const generic = "Ada pengaturan yang tidak bisa disimpan. Periksa lagi isinya.";
    expect(refused("store_settings", "store_settings_old_back_url_check")).toBe(generic);
    expect(refused("store_settings", "store_settings_max_orders_per_slot_min_check")).toBe(generic);
    expect(refused("store_settings", "merchant_settings_back_url_check")).toBe(generic);
    // Anything other than a check violation is not the guest's fault and is not reworded.
    const other = Object.assign(new Error("boom"), { code: "23505", constraint: "merchant_settings_back_url_check" });
    expect(() => config.friendlySettingsError("merchant_settings")(other)).toThrow(other);
  });

  it("lets a store override only store settings", () => {
    const merged = mergeSettings(base, { payment_timeout_min: 30, max_modifier_depth: 1 } as never);
    expect(merged.payment_timeout_min).toBe(30);
    expect(merged.max_modifier_depth).toBe(5);
  });
});

describe("opening hours", () => {
  it("refuses bad times, equal open and close, too many ranges and overlaps", () => {
    expect(hoursProblem([{ day: 1, open: "08:00", close: "22:00" }])).toBeNull();
    expect(hoursProblem([{ day: 8, open: "08:00", close: "22:00" }])).toMatch(/Hari/);
    expect(hoursProblem([{ day: 1, open: "8:00", close: "22:00" }])).toMatch(/JJ:MM/);
    expect(hoursProblem([{ day: 1, open: "08:00", close: "08:00" }])).toMatch(/sama/);
    expect(
      hoursProblem([
        { day: 1, open: "08:00", close: "12:00" },
        { day: 1, open: "11:00", close: "14:00" },
      ]),
    ).toMatch(/bertabrakan/);
    expect(
      hoursProblem([
        { day: 1, open: "08:00", close: "12:00" },
        { day: 1, open: "12:00", close: "14:00" },
      ]),
    ).toBeNull();
    // Friday 22:00–03:00 runs into Saturday 02:00–10:00.
    expect(
      hoursProblem([
        { day: 5, open: "22:00", close: "03:00" },
        { day: 6, open: "02:00", close: "10:00" },
      ]),
    ).toMatch(/bertabrakan/);
    // Sunday night into Monday morning wraps the week.
    expect(
      hoursProblem([
        { day: 7, open: "20:00", close: "02:00" },
        { day: 1, open: "01:00", close: "09:00" },
      ]),
    ).toMatch(/bertabrakan/);
    expect(hoursProblem(Array.from({ length: 5 }, (_, i) => ({ day: 2, open: `0${i}:00`, close: `0${i}:30` })))).toMatch(/paling banyak/);
  });

  // 2026-09-28 is a Monday. Jakarta is UTC+7.
  const at = (local: string) => new Date(`${local}+07:00`);

  it("reads the local clock in the store's time zone", () => {
    expect(localClock(at("2026-09-28T08:30:00"), "Asia/Jakarta")).toEqual({ day: 1, date: "2026-09-28", minute: 510 });
    expect(localClock(new Date("2026-09-27T23:30:00Z"), "Asia/Jakarta")).toEqual({ day: 1, date: "2026-09-28", minute: 390 });
  });

  it("is open inside a range, closed outside, and honours closures, overnight ranges and last order", () => {
    const hours = [
      { day: 1, open: "08:00", close: "22:00" },
      { day: 5, open: "18:00", close: "02:00" },
      { day: 7, open: "20:00", close: "01:00" },
    ];
    const none = new Set<string>();
    expect(openState(hours, none, "Asia/Jakarta", at("2026-09-28T09:00:00")).open).toBe(true);
    expect(openState(hours, none, "Asia/Jakarta", at("2026-09-28T07:59:00"))).toEqual({ open: false, reason: "outside_hours" });
    expect(openState(hours, none, "Asia/Jakarta", at("2026-09-28T21:45:00"), 30).open).toBe(false);
    expect(openState(hours, none, "Asia/Jakarta", at("2026-09-28T21:29:00"), 30).open).toBe(true);
    // Friday night range still open at 01:00 Saturday.
    expect(openState(hours, none, "Asia/Jakarta", at("2026-10-03T01:00:00")).open).toBe(true);
    // Sunday 20:00–01:00 still open at 00:30 Monday (week wrap).
    expect(openState(hours, none, "Asia/Jakarta", at("2026-09-28T00:30:00")).open).toBe(true);
    expect(openState(hours, new Set(["2026-09-28"]), "Asia/Jakarta", at("2026-09-28T09:00:00"))).toEqual({
      open: false,
      reason: "closed_day",
    });
    expect(openState([], none, "Asia/Jakarta", at("2026-09-28T03:00:00")).open).toBe(true);
  });
});

describe("store details", () => {
  const raw = { code: " tbt-2 ", name: "  Nostro   Kemang ", address: "", phone: "", timezone: "", isActive: true };
  it("tidies and checks store details", () => {
    expect(config.parseStoreInput(raw)).toEqual({
      code: "TBT-2",
      name: "Nostro Kemang",
      address: null,
      phone: null,
      timezone: "Asia/Jakarta",
      isActive: true,
    });
    expect(() => config.parseStoreInput({ ...raw, code: "a b" })).toThrow(StoreConfigError);
    expect(() => config.parseStoreInput({ ...raw, name: " " })).toThrow(/wajib/);
    expect(() => config.parseStoreInput({ ...raw, phone: "abc" })).toThrow(/telepon/);
    expect(() => config.parseStoreInput({ ...raw, timezone: "Mars/Olympus" })).toThrow(/Zona/);
  });

  it("checks channel combinations", () => {
    const ok = {
      channel: "dine_in" as const,
      isEnabled: true,
      paymentTiming: "open_bill" as const,
      dineInMode: "table_qr" as const,
      minOrderAmount: 0,
      callWaiter: true,
      requestBill: true,
      formTemplateId: null,
    };
    expect(() => config.checkChannel(ok)).not.toThrow();
    expect(() => config.checkChannel({ ...ok, dineInMode: "counter" })).toThrow(/QR meja/);
    expect(() => config.checkChannel({ ...ok, channel: "takeaway", dineInMode: null })).toThrow(/Open bill/);
    expect(() => config.checkChannel({ ...ok, paymentTiming: "pay_per_order", dineInMode: null })).toThrow(/makan di tempat/);
    expect(() => config.checkChannel({ ...ok, channel: "takeaway", paymentTiming: "pay_at_counter", dineInMode: "counter" })).toThrow(/Mode meja/);
    expect(() => config.checkChannel({ ...ok, minOrderAmount: -1 })).toThrow(/Minimal/);
    expect(() => config.checkChannel({ ...ok, channel: "delivery" as never, dineInMode: null })).toThrow(/Cara pesan tidak dikenal/);
    // Calling a waiter or asking for the bill needs the table, so only dine in at a table QR.
    const counter = { ...ok, paymentTiming: "pay_at_counter" as const, dineInMode: "counter" as const };
    expect(() => config.checkChannel({ ...counter, requestBill: false })).toThrow(/QR di meja/);
    expect(() => config.checkChannel({ ...counter, callWaiter: false })).toThrow(/QR di meja/);
    expect(() => config.checkChannel({ ...counter, callWaiter: false, requestBill: false })).not.toThrow();
    const takeaway = { ...ok, channel: "takeaway" as const, paymentTiming: "pay_per_order" as const, dineInMode: null, requestBill: false };
    expect(() => config.checkChannel(takeaway)).toThrow(/QR di meja/);
  });

  it("checks pre-order settings: takeaway only, within Studio's limits", () => {
    const takeaway = { channel: "takeaway" as const, isEnabled: true, paymentTiming: "pay_per_order" as const, dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null };
    const preorder = { enabled: true, maxDaysAhead: 7, slotMinutes: 30, leadMinutes: 45, kitchenMinutes: 30 };
    expect(() => config.checkChannel({ ...takeaway, preorder })).not.toThrow();
    expect(() => config.checkChannel({ ...takeaway, preorder: { ...preorder, maxDaysAhead: 15 } })).toThrow(/14 hari/);
    expect(() => config.checkChannel({ ...takeaway, preorder: { ...preorder, maxDaysAhead: -1 } })).toThrow(/14 hari/);
    expect(() => config.checkChannel({ ...takeaway, preorder: { ...preorder, slotMinutes: 20 } })).toThrow(/15, 30 atau 60/);
    expect(() => config.checkChannel({ ...takeaway, preorder: { ...preorder, leadMinutes: 1.5 } })).toThrow(/Waktu siap/);
    expect(() => config.checkChannel({ ...takeaway, preorder: { ...preorder, kitchenMinutes: 241 } })).toThrow(/dapur/);
    expect(() =>
      config.checkChannel({ channel: "dine_in", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: "table_qr", minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null, preorder }),
    ).toThrow(/dibawa pulang/);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("store configuration against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let mainStore: string;
  let kemang: string;

  const auditCount = async (table: string) =>
    Number(
      (
        await db
          .selectFrom("settings_audit_log")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("table_name", "=", table)
          .executeTakeFirstOrThrow()
      ).n,
    );

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro", slug: "nostro" },
        { name: "Lain", slug: "lain" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    mainStore = await config.createStore(db, owner, config.parseStoreInput({ code: "TBT", name: "Tebet", address: "", phone: "", timezone: "", isActive: true }));
    kemang = await config.createStore(db, owner, config.parseStoreInput({ code: "KMG", name: "Kemang", address: "", phone: "", timezone: "", isActive: true }));

    const user = await db.insertInto("users").values({ email: "kasir@nostro.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: kemang }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("creates stores with default channels and refuses a duplicate code", async () => {
    const stores = await config.listStores(db, owner.merchantId, null);
    expect(stores.map((s) => [s.code, s.channels])).toEqual([
      ["KMG", ["dine_in", "takeaway"]],
      ["TBT", ["dine_in", "takeaway"]],
    ]);
    await expect(
      config.createStore(db, owner, config.parseStoreInput({ code: "tbt", name: "Dobel", address: "", phone: "", timezone: "", isActive: true })),
    ).rejects.toThrow(/sudah dipakai/);
    expect(await auditCount("stores")).toBe(2);
  });

  it("limits a membership to its stores", async () => {
    expect((await config.listStores(db, limited.merchantId, limited.membershipId)).map((s) => s.code)).toEqual(["KMG"]);
    await expect(
      config.createStore(db, limited, config.parseStoreInput({ code: "NEW", name: "Baru", address: "", phone: "", timezone: "", isActive: true })),
    ).rejects.toThrow(/toko tertentu/);
    const input = config.parseStoreInput({ code: "TBT", name: "Diubah", address: "", phone: "", timezone: "", isActive: true });
    await expect(config.updateStore(db, limited, mainStore, input)).rejects.toThrow(StoreAccessError);
    await expect(config.saveStoreHours(db, limited, mainStore, [])).rejects.toThrow(StoreAccessError);
    expect(await config.getStore(db, limited, mainStore)).toBeNull();
    expect(await config.getStore(db, limited, kemang)).not.toBeNull();
    await expect(config.saveMerchantSettings(db, limited, { payment_timeout_min: 20 })).rejects.toThrow(/toko tertentu/);
    await expect(config.updateStore(db, other, kemang, input)).rejects.toThrow(StoreAccessError);
  });

  it("updates a store, and keeps at least one store active", async () => {
    await config.updateStore(
      db,
      owner,
      kemang,
      config.parseStoreInput({ code: "kmg", name: "Nostro Kemang", address: "Jl. Kemang Raya 1", phone: "021-555 0101", timezone: "Asia/Jakarta", isActive: false }),
    );
    const store = await config.getStore(db, owner, kemang);
    expect(store).toMatchObject({ code: "KMG", name: "Nostro Kemang", address: "Jl. Kemang Raya 1", is_active: false });
    await expect(
      config.updateStore(db, owner, mainStore, config.parseStoreInput({ code: "TBT", name: "Tebet", address: "", phone: "", timezone: "", isActive: false })),
    ).rejects.toThrow(/aktif terakhir/);
    await config.updateStore(
      db,
      owner,
      kemang,
      config.parseStoreInput({ code: "KMG", name: "Nostro Kemang", address: "", phone: "", timezone: "", isActive: true }),
    );
    await expect(
      config.updateStore(db, owner, kemang, config.parseStoreInput({ code: "TBT", name: "x", address: "", phone: "", timezone: "", isActive: true })),
    ).rejects.toThrow(/sudah dipakai/);
  });

  it("saves merchant defaults, refusing a bad combination and one that breaks a store", async () => {
    await config.saveMerchantSettings(db, owner, { payment_timeout_min: 20, queue_prefix: "N" });
    expect(await config.getMerchantSettings(db, owner.merchantId)).toMatchObject({ payment_timeout_min: 20, queue_prefix: "N" });
    // The stored "Kirim struk digital lewat: WhatsApp" does not stop the owner from turning "Wajib isi
    // nomor HP" off (#402), and stays as it was.
    await config.saveMerchantSettings(db, owner, { require_phone: false });
    expect(await config.getMerchantSettings(db, owner.merchantId)).toMatchObject({ require_phone: false, receipt_channel: "whatsapp" });
    await config.saveMerchantSettings(db, owner, { require_phone: true });
    await expect(config.saveMerchantSettings(db, owner, { require_otp: true, require_phone: false })).rejects.toThrow(/OTP/);
    await expect(config.saveMerchantSettings(db, owner, { payment_timeout_min: null })).rejects.toThrow(/wajib/);
    await expect(config.saveMerchantSettings(db, owner, { unknown: 1 } as never)).rejects.toThrow(/tidak dikenal/);

    // Kemang takes orders from signed-in guests only, who sign in with email.
    const kemangSettings = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { allow_guest: false, require_phone: false, require_email: true }, kemangSettings.version);
    // Turning off Kemang's email requirement alone leaves its guests no way to sign in, so it is refused.
    const reloaded = await config.getStoreSettings(db, owner.merchantId, kemang);
    await expect(config.saveStoreSettings(db, owner, kemang, { require_email: null }, reloaded.version)).rejects.toThrow(/tamu/);
    // A merchant change that breaks Kemang's combination names Kemang.
    await config.saveStoreSettings(db, owner, kemang, { allow_guest: null, require_phone: null, require_email: null }, reloaded.version);
    const again = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { require_otp: true }, again.version);
    await expect(config.saveMerchantSettings(db, owner, { require_phone: false })).rejects.toThrow(/Kemang: OTP/);
  });

  it("stores overrides with a version, refuses a stale save and merchant-only keys", async () => {
    const before = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(before.version).toBe(0);
    expect(before.effective.payment_timeout_min).toBe(20);
    await config.saveStoreSettings(db, owner, mainStore, { payment_timeout_min: 10, business_day_cutoff: "03:30" }, 0);
    const after = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(after).toMatchObject({ version: 1, overrides: { payment_timeout_min: 10, business_day_cutoff: "03:30" } });
    expect(after.effective.payment_timeout_min).toBe(10);
    await expect(config.saveStoreSettings(db, owner, mainStore, { payment_timeout_min: 15 }, 0)).rejects.toThrow(/orang lain/);
    await expect(config.saveStoreSettings(db, owner, mainStore, { max_modifier_depth: 2 } as never, 1)).rejects.toThrow(/semua toko/);
    // Clearing an override follows the merchant again.
    await config.saveStoreSettings(db, owner, mainStore, { payment_timeout_min: null }, 1);
    const cleared = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(cleared.overrides.payment_timeout_min).toBeUndefined();
    expect(cleared.effective.payment_timeout_min).toBe(20);
    const view = await db.selectFrom("effective_store_settings").selectAll().where("store_id", "=", mainStore).executeTakeFirstOrThrow();
    expect(view).toMatchObject({ payment_timeout_min: 20, queue_prefix: "N", queue_start: 1, require_name: false });
    expect(String(view.business_day_cutoff)).toMatch(/^03:30/);
  });

  it("saves the guest page layout and refuses an unsafe Back URL even past the form", async () => {
    expect(await config.getMerchantSettings(db, owner.merchantId)).toMatchObject({ guest_landing: "menu", back_url: null });
    // An upper-case scheme from the form is saved in the form the database check accepts.
    const typed = parseSetting(field("back_url"), "HTTPS://Example.COM/x");
    if (!typed.ok) throw new Error(typed.error);
    await config.saveMerchantSettings(db, owner, { back_url: typed.value });
    expect((await config.getMerchantSettings(db, owner.merchantId)).back_url).toBe("https://example.com/x");
    await config.saveMerchantSettings(db, owner, { guest_landing: "welcome", back_url: "https://nostro.co.id/" });
    await expect(config.saveMerchantSettings(db, owner, { back_url: "javascript:alert(1)" })).rejects.toThrow(/https/);
    // A value only the database refuses becomes a message on the form, not a failed save.
    await expect(config.saveMerchantSettings(db, owner, { guest_landing: "landing" })).rejects.toThrow(config.StoreConfigError);
    await expect(config.saveMerchantSettings(db, owner, { guest_landing: "landing" })).rejects.toThrow(/Link merchant dan toko membuka/);
    const store = await config.getStoreSettings(db, owner.merchantId, kemang);
    expect(store.effective).toMatchObject({ guest_landing: "welcome", back_url: "https://nostro.co.id/" });
    await expect(config.saveStoreSettings(db, owner, kemang, { back_url: "http://nostro.co.id" }, store.version)).rejects.toThrow(/https/);
    await config.saveStoreSettings(db, owner, kemang, { guest_landing: "menu", back_url: "https://kemang.nostro.co.id" }, store.version);
    expect((await config.getStoreSettings(db, owner.merchantId, kemang)).effective).toMatchObject({
      guest_landing: "menu",
      back_url: "https://kemang.nostro.co.id",
    });
    // The other merchant keeps its own defaults.
    expect(await config.getMerchantSettings(db, other.merchantId)).toMatchObject({ guest_landing: "menu", back_url: null });
    // The database refuses what slips past the code.
    await expect(
      db.updateTable("merchant_settings").set({ back_url: "javascript:alert(1)" }).where("merchant_id", "=", other.merchantId).execute(),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.updateTable("merchant_settings").set({ back_url: `https://x.id/${"a".repeat(300)}` }).where("merchant_id", "=", other.merchantId).execute(),
    ).rejects.toThrow(/check constraint/);
    // The check follows the app's rule as far as a pattern can: a host with a dot, no login, no space,
    // lower-case https. For the store override as much as for the merchant.
    for (const value of ["https://localhost", "https://user:pass@nostro.co.id/", "https://nostro.co.id/a b", "HTTPS://nostro.co.id"]) {
      await expect(
        db.updateTable("merchant_settings").set({ back_url: value }).where("merchant_id", "=", other.merchantId).execute(),
      ).rejects.toThrow(/merchant_settings_back_url_check/);
      await expect(
        db.insertInto("store_settings").values({ store_id: kemang, back_url: value }).onConflict((oc) => oc.column("store_id").doUpdateSet({ back_url: value })).execute(),
      ).rejects.toThrow(/store_settings_back_url_check/);
    }
    // Leave the merchant as the other tests expect it.
    await config.saveMerchantSettings(db, owner, { guest_landing: "menu", back_url: null });
    const reset = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { guest_landing: null, back_url: null }, reset.version);
  });

  it("pauses a store until a time, and refuses a pause in the past or longer than a week", async () => {
    const now = new Date("2026-09-28T10:00:00Z");
    await config.setStorePause(db, owner, mainStore, true, new Date("2026-09-28T12:00:00Z"), null, now);
    const paused = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(paused.isPaused).toBe(true);
    expect(config.isPausedNow(paused.isPaused, paused.pausedUntil, now)).toBe(true);
    expect(config.isPausedNow(paused.isPaused, paused.pausedUntil, new Date("2026-09-28T12:00:01Z"))).toBe(false);
    await expect(config.setStorePause(db, owner, mainStore, true, new Date("2026-09-28T09:00:00Z"), null, now)).rejects.toThrow(/masa depan/);
    await expect(config.setStorePause(db, owner, mainStore, true, new Date("2026-10-06T10:00:00Z"), null, now)).rejects.toThrow(/7 hari/);
    await config.setStorePause(db, owner, mainStore, false, null, null, now);
    expect((await config.getStoreSettings(db, owner.merchantId, mainStore)).isPaused).toBe(false);
    // A pause keeps the overrides saved before it.
    expect((await config.getStoreSettings(db, owner.merchantId, mainStore)).overrides.business_day_cutoff).toBe("03:30");
  });

  it("saves channels", async () => {
    const preorderOff = { enabled: false, maxDaysAhead: 0, slotMinutes: 15, leadMinutes: 30, kitchenMinutes: 30 };
    expect(await config.getStoreChannels(db, mainStore)).toEqual([
      // No payment gateway yet, so a new store starts paid at the counter (#159).
      { channel: "dine_in", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: "table_qr", minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null, preorder: null },
      { channel: "takeaway", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null, preorder: preorderOff },
    ]);
    await config.saveStoreChannel(db, owner, mainStore, {
      channel: "dine_in",
      isEnabled: true,
      paymentTiming: "open_bill",
      dineInMode: "table_qr",
      minOrderAmount: 0,
      callWaiter: true,
      requestBill: false,
      formTemplateId: null,
    }, { mayConfigurePayments: true });
    await config.saveStoreChannel(db, owner, mainStore, {
      channel: "takeaway",
      isEnabled: false,
      paymentTiming: "pay_at_counter",
      dineInMode: null,
      minOrderAmount: 25000,
      callWaiter: false,
      requestBill: false,
      formTemplateId: null,
    });
    expect(await config.getStoreChannels(db, mainStore)).toEqual([
      { channel: "dine_in", isEnabled: true, paymentTiming: "open_bill", dineInMode: "table_qr", minOrderAmount: 0, callWaiter: true, requestBill: false, formTemplateId: null, preorder: null },
      { channel: "takeaway", isEnabled: false, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 25000, callWaiter: false, requestBill: false, formTemplateId: null, preorder: preorderOff },
    ]);
    // Without a working payment gateway a channel can still be switched to paid per order (PM, 18 Okt 2026):
    // it is stored as chosen, with no confirm step, and guests pay at the counter until a gateway is on (ADR-034).
    const perOrder = { channel: "takeaway" as const, isEnabled: true, paymentTiming: "pay_per_order" as const, dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null };
    await config.saveStoreChannel(db, owner, mainStore, perOrder);
    expect((await config.getStoreChannels(db, mainStore))[1].paymentTiming).toBe("pay_per_order");
    expect(effectiveTiming("pay_per_order", false)).toBe("pay_at_counter");
    await config.saveStoreChannel(db, owner, mainStore, { ...perOrder, minOrderAmount: 10000 });
    expect((await config.getStoreChannels(db, mainStore))[1]).toMatchObject({ paymentTiming: "pay_per_order", minOrderAmount: 10000 });
    // Pre-order is saved with the takeaway channel, and kept when a save leaves it out.
    const preorder = { enabled: true, maxDaysAhead: 3, slotMinutes: 30, leadMinutes: 60, kitchenMinutes: 20 };
    const takeaway = perOrder;
    await config.saveStoreChannel(db, owner, mainStore, { ...takeaway, preorder });
    expect((await config.getStoreChannels(db, mainStore))[1].preorder).toEqual(preorder);
    await config.saveStoreChannel(db, owner, mainStore, takeaway);
    expect((await config.getStoreChannels(db, mainStore))[1].preorder).toEqual(preorder);
    // "Hanya di kasir" (PM decision on #355): read back only when off, kept when a save leaves it out.
    await config.saveStoreChannel(db, owner, mainStore, { ...takeaway, guestOrdering: false });
    expect((await config.getStoreChannels(db, mainStore))[1]).toMatchObject({ isEnabled: true, guestOrdering: false });
    await config.saveStoreChannel(db, owner, mainStore, takeaway);
    expect((await config.getStoreChannels(db, mainStore))[1].guestOrdering).toBe(false);
    await config.saveStoreChannel(db, owner, mainStore, { ...takeaway, guestOrdering: true });
    expect((await config.getStoreChannels(db, mainStore))[1]).not.toHaveProperty("guestOrdering");
    // The database refuses pre-order on dine in even past the checks.
    await expect(
      db.updateTable("store_channels").set({ allow_scheduled: true }).where("store_id", "=", mainStore).where("channel", "=", "dine_in").execute(),
    ).rejects.toThrow(/store_channels_scheduled_takeaway/);
    // The database refuses the table-service switches outside dine in even if a caller skips the check.
    await expect(
      db.updateTable("store_channels").set({ call_waiter_enabled: true }).where("store_id", "=", mainStore).where("channel", "=", "takeaway").execute(),
    ).rejects.toThrow(/store_channels_table_service_dine_in/);
    await expect(
      config.saveStoreChannel(db, limited, mainStore, {
        channel: "takeaway",
        isEnabled: true,
        paymentTiming: "pay_per_order",
        dineInMode: null,
        minOrderAmount: 0,
        callWaiter: false,
        requestBill: false,
        formTemplateId: null,
      }),
    ).rejects.toThrow(StoreAccessError);
  });

  it("replaces opening hours and refuses overlaps", async () => {
    const hours = [
      { day: 1, open: "08:00", close: "15:00" },
      { day: 1, open: "17:00", close: "22:00" },
      { day: 6, open: "09:00", close: "01:00" },
    ];
    await config.saveStoreHours(db, owner, mainStore, hours);
    expect(await config.getStoreHours(db, mainStore)).toEqual(hours);
    await expect(
      config.saveStoreHours(db, owner, mainStore, [...hours, { day: 7, open: "00:30", close: "08:00" }]),
    ).rejects.toThrow(/bertabrakan/);
    expect(await config.getStoreHours(db, mainStore)).toEqual(hours);
    await config.saveStoreHours(db, owner, mainStore, []);
    expect(await config.getStoreHours(db, mainStore)).toEqual([]);
  });

  it("adds and removes closure dates", async () => {
    await config.addStoreClosure(db, owner, mainStore, "2026-12-25", "Natal", null, "2026-09-28");
    await config.addStoreClosure(db, owner, mainStore, "2026-10-01", null, null, "2026-09-28");
    await expect(config.addStoreClosure(db, owner, mainStore, "2026-12-25", null, null, "2026-09-28")).rejects.toThrow(/sudah/);
    await expect(config.addStoreClosure(db, owner, mainStore, "2026-09-27", null, null, "2026-09-28")).rejects.toThrow(/masa lalu/);
    await expect(config.addStoreClosure(db, owner, mainStore, "2026-02-30x", null, null, "2026-09-28")).rejects.toThrow(/tidak valid/);
    expect(await config.getStoreClosures(db, mainStore)).toEqual([
      { date: "2026-10-01", reason: null, guestMessage: null },
      { date: "2026-12-25", reason: "Natal", guestMessage: null },
    ]);
    expect(await config.getStoreClosures(db, mainStore, "2026-10-02")).toEqual([{ date: "2026-12-25", reason: "Natal", guestMessage: null }]);
    await config.removeStoreClosure(db, owner, mainStore, "2026-10-01");
    await expect(config.removeStoreClosure(db, owner, mainStore, "2026-10-01")).rejects.toThrow(/tidak ditemukan/);
  });

  it("edits tables, and a switched-off table disappears from the printed QR but keeps its token", async () => {
    await tables.addTables(db, owner, kemang, 3);
    await expect(tables.addTables(db, limited, mainStore, 1)).rejects.toThrow(/Toko tidak ditemukan/);
    await tables.addTables(db, limited, kemang, 1);
    const [store] = await tables.listStoreQr(db, limited.merchantId, limited.membershipId);
    expect(store.tables.map((t) => t.code)).toEqual(["1", "2", "3", "4"]);
    const first = store.tables[0];
    await tables.updateTable(db, owner, first.id, tables.parseTableInput({ code: "VIP 1", area: "Teras", capacity: "6", isActive: false }));
    const [after] = (await tables.listStoreQr(db, owner.merchantId)).filter((s) => s.id === kemang);
    expect(after.tables.find((t) => t.id === first.id)).toMatchObject({ code: "VIP 1", area: "Teras", capacity: 6, isActive: false, qrToken: first.qrToken });
    await expect(
      tables.updateTable(db, owner, store.tables[1].id, tables.parseTableInput({ code: "VIP 1", area: "", capacity: "", isActive: true })),
    ).rejects.toThrow(/sudah ada/);
    await expect(
      tables.updateTable(db, other, first.id, tables.parseTableInput({ code: "X", area: "", capacity: "", isActive: true })),
    ).rejects.toThrow(/tidak ditemukan/);
    await expect(tables.rotateTableQr(db, other, first.id)).rejects.toThrow(/tidak ditemukan/);
    expect(() => tables.parseTableInput({ code: "", area: "", capacity: "", isActive: true })).toThrow();
    expect(() => tables.parseTableInput({ code: "1", area: "", capacity: "0", isActive: true })).toThrow(/Kapasitas/);
  });

  // Order forms and modes (ADR-038), with Nostro's room-service form for its hospital store.
  const roomForm = [
    { id: "room", label: "Nomor kamar", labelEn: "Room number", type: "number", required: true },
    { id: "bed", label: "Nomor bed", labelEn: "Bed number", type: "text", required: false },
  ];
  const takeawayWith = (formTemplateId: string | null) => ({
    channel: "takeaway" as const,
    isEnabled: true,
    paymentTiming: "pay_at_counter" as const,
    dineInMode: null,
    minOrderAmount: 0,
    callWaiter: false,
    requestBill: false,
    formTemplateId,
  });

  it("saves order form templates for the merchant and keeps them apart from another merchant's", async () => {
    const id = await forms.saveFormTemplate(db, owner, { id: null, name: "Room Service", fields: roomForm });
    expect(await auditCount("form_templates")).toBe(1);
    await expect(forms.saveFormTemplate(db, owner, { id: null, name: "room service", fields: roomForm })).rejects.toThrow(/sudah dipakai/);
    await expect(forms.saveFormTemplate(db, owner, { id: null, name: "Kosong", fields: [] })).rejects.toThrow(StoreConfigError);
    // Staff limited to one store cannot change a form every store shares.
    await expect(forms.saveFormTemplate(db, limited, { id: null, name: "Kamar", fields: roomForm })).rejects.toThrow(/toko tertentu/);

    // The other merchant can use the same name, and cannot see, edit, delete or load Nostro's form.
    const theirs = await forms.saveFormTemplate(db, other, { id: null, name: "Room Service", fields: roomForm.slice(0, 1) });
    expect((await forms.listFormTemplates(db, other.merchantId)).map((t) => t.id)).toEqual([theirs]);
    await expect(forms.saveFormTemplate(db, other, { id, name: "Diambil", fields: roomForm })).rejects.toThrow(/tidak ditemukan/);
    await expect(forms.deleteFormTemplate(db, other, id)).rejects.toThrow(/tidak ditemukan/);
    expect(await forms.loadFormFields(db, other.merchantId, id)).toBeNull();
    expect((await forms.loadFormFields(db, owner.merchantId, id))?.map((f) => f.label)).toEqual(["Nomor kamar", "Nomor bed"]);

    await forms.saveFormTemplate(db, owner, { id, name: "Room Service", fields: [...roomForm].reverse() });
    expect((await forms.loadFormFields(db, owner.merchantId, id))?.map((f) => f.id)).toEqual(["bed", "room"]);
  });

  it("attaches a form to a store's channel, refusing another merchant's form, and keeps an attached form from being deleted", async () => {
    const [mine] = await forms.listFormTemplates(db, owner.merchantId);
    const [theirs] = await forms.listFormTemplates(db, other.merchantId);
    await config.saveStoreChannel(db, owner, mainStore, takeawayWith(mine.id), { mayConfigurePayments: true });
    expect((await config.getStoreChannels(db, mainStore)).find((c) => c.channel === "takeaway")?.formTemplateId).toBe(mine.id);
    await expect(config.saveStoreChannel(db, owner, mainStore, takeawayWith(theirs.id), { mayConfigurePayments: true })).rejects.toThrow(/Form tidak ditemukan/);
    expect((await forms.listFormTemplates(db, owner.merchantId))[0].usedBy).toEqual(["Tebet · Bawa pulang"]);
    await expect(forms.deleteFormTemplate(db, owner, mine.id)).rejects.toThrow(/masih dipakai di Tebet · Bawa pulang/);
    await config.saveStoreChannel(db, owner, mainStore, takeawayWith(null), { mayConfigurePayments: true });
  });

  it("creates order modes on a base channel, scoped to the merchant and the staff's stores", async () => {
    const [mine] = await forms.listFormTemplates(db, owner.merchantId);
    const [theirs] = await forms.listFormTemplates(db, other.merchantId);
    const input = { id: null, name: " Room  Service ", baseChannel: "takeaway", formTemplateId: mine.id, isEnabled: true };
    const modeId = await forms.saveOrderMode(db, owner, mainStore, input);
    expect(await forms.listOrderModes(db, owner.merchantId, mainStore)).toEqual([
      { id: modeId, name: "Room Service", baseChannel: "takeaway", formTemplateId: mine.id, isEnabled: true },
    ]);
    await expect(forms.saveOrderMode(db, owner, mainStore, input)).rejects.toThrow(/sudah dipakai/);
    await expect(forms.saveOrderMode(db, owner, mainStore, { ...input, name: "Antar", baseChannel: "delivery" })).rejects.toThrow(/dasar mode/);
    await expect(forms.saveOrderMode(db, owner, mainStore, { ...input, name: "Antar", formTemplateId: theirs.id })).rejects.toThrow(/Form tidak ditemukan/);
    await expect(forms.saveOrderMode(db, limited, mainStore, { ...input, name: "Antar" })).rejects.toThrow(StoreAccessError);
    await expect(forms.saveOrderMode(db, other, mainStore, { ...input, name: "Antar", formTemplateId: theirs.id })).rejects.toThrow(StoreAccessError);
    expect(await forms.listOrderModes(db, other.merchantId, mainStore)).toEqual([]);
    await expect(forms.deleteFormTemplate(db, owner, mine.id)).rejects.toThrow(/Tebet · Room Service/);

    await forms.saveOrderMode(db, owner, mainStore, { ...input, id: modeId, name: "Room Service", isEnabled: false });
    expect((await forms.listOrderModes(db, owner.merchantId, mainStore))[0].isEnabled).toBe(false);
    await expect(forms.deleteOrderMode(db, other, mainStore, modeId)).rejects.toThrow(StoreAccessError);
    await forms.deleteOrderMode(db, owner, mainStore, modeId);
    expect(await forms.listOrderModes(db, owner.merchantId, mainStore)).toEqual([]);
    await forms.deleteFormTemplate(db, owner, mine.id);
    expect(await forms.listFormTemplates(db, owner.merchantId)).toEqual([]);
  });

  it("keeps a form attached to a deleted store from being deleted, with a message instead of a foreign-key error", async () => {
    const id = await forms.saveFormTemplate(db, owner, { id: null, name: "Kamar Lama", fields: roomForm });
    const closed = await db.insertInto("stores").values({ merchant_id: owner.merchantId, code: "OLD", name: "Bintaro Lama" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("store_channels").values({ store_id: closed.id, channel: "takeaway", form_template_id: id }).execute();
    await db.updateTable("stores").set({ deleted_at: new Date() }).where("id", "=", closed.id).execute();

    // The deleted store is not listed as a user of the form, but the form is still attached there.
    expect((await forms.listFormTemplates(db, owner.merchantId)).find((t) => t.id === id)?.usedBy).toEqual([]);
    await expect(forms.deleteFormTemplate(db, owner, id)).rejects.toThrow(/toko yang sudah dihapus/);

    // The same through an order mode of the deleted store.
    await db.updateTable("store_channels").set({ form_template_id: null }).where("store_id", "=", closed.id).execute();
    await db
      .insertInto("store_order_modes")
      .values({ merchant_id: owner.merchantId, store_id: closed.id, name: "Room Service", base_channel: "takeaway", form_template_id: id })
      .execute();
    await expect(forms.deleteFormTemplate(db, owner, id)).rejects.toThrow(/toko yang sudah dihapus/);
    expect((await forms.listFormTemplates(db, owner.merchantId)).map((t) => t.id)).toContain(id);

    // Once nothing holds it, it goes.
    await db.deleteFrom("store_order_modes").where("store_id", "=", closed.id).execute();
    await forms.deleteFormTemplate(db, owner, id);
    expect((await forms.listFormTemplates(db, owner.merchantId)).map((t) => t.id)).not.toContain(id);
  });

  it("reads a stored form that no longer passes the rules as broken, not as a form with no questions", async () => {
    const id = await forms.saveFormTemplate(db, owner, { id: null, name: "Rusak", fields: roomForm });
    await db
      .updateTable("form_templates")
      .set({ fields: JSON.stringify([{ id: "room", label: "Nomor kamar", type: "phone", required: true }]) })
      .where("id", "=", id)
      .execute();
    await expect(forms.loadFormFields(db, owner.merchantId, id)).rejects.toBeInstanceOf(forms.BrokenFormError);
    // Studio still lists it, with no questions, so it can be opened and saved again; it cannot be attached meanwhile.
    expect((await forms.listFormTemplates(db, owner.merchantId)).find((t) => t.id === id)?.fields).toEqual([]);
    await expect(config.saveStoreChannel(db, owner, mainStore, takeawayWith(id), { mayConfigurePayments: true })).rejects.toThrow(/tidak terbaca/);
    await forms.deleteFormTemplate(db, owner, id);
  });

  it("saves what Counter prints as a merchant default with a store override, per merchant (#122)", async () => {
    const { loadPrintSettings } = await import("@/server/printing/settings");
    const otherStore = { id: await config.createStore(db, other, config.parseStoreInput({ code: "PRN", name: "Lain", address: "", phone: "", timezone: "", isActive: true })) };
    // New columns keep what Counter did before: both on.
    expect(await loadPrintSettings(db, owner.merchantId, kemang)).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });

    await config.saveMerchantSettings(db, owner, { print_takeaway_receipt: false });
    expect(await loadPrintSettings(db, owner.merchantId, kemang)).toEqual({ takeawayReceipt: false, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });
    expect(await loadPrintSettings(db, owner.merchantId, mainStore)).toEqual({ takeawayReceipt: false, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });
    // The other merchant's default is its own.
    expect(await loadPrintSettings(db, other.merchantId, otherStore.id)).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });

    const before = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { print_takeaway_receipt: true, print_shift_sales: false }, before.version);
    const saved = await config.getStoreSettings(db, owner.merchantId, kemang);
    expect(saved.overrides).toMatchObject({ print_takeaway_receipt: true, print_shift_sales: false });
    expect(await loadPrintSettings(db, owner.merchantId, kemang)).toEqual({ takeawayReceipt: true, shiftSalesInfo: false, tableChecker: false, soldOutNotice: false });
    expect(await loadPrintSettings(db, owner.merchantId, mainStore)).toEqual({ takeawayReceipt: false, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });

    // A store of another merchant is not read through this merchant.
    await expect(loadPrintSettings(db, owner.merchantId, otherStore.id)).rejects.toThrow();
    expect(parseSetting(field("print_shift_sales"), "maybe").ok).toBe(false);

    await config.saveStoreSettings(db, owner, kemang, { print_takeaway_receipt: null, print_shift_sales: null }, saved.version);
    expect(await loadPrintSettings(db, owner.merchantId, kemang)).toEqual({ takeawayReceipt: false, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });
    await config.saveMerchantSettings(db, owner, { print_takeaway_receipt: true });

    // Table Checker and sold-out notices start off; a merchant default and a store override turn them on.
    await config.saveMerchantSettings(db, owner, { print_sold_out: true });
    const next = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { print_table_checker: true }, next.version);
    expect(await loadPrintSettings(db, owner.merchantId, kemang)).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: true, soldOutNotice: true });
    expect(await loadPrintSettings(db, owner.merchantId, mainStore)).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: false, soldOutNotice: true });
    expect(await loadPrintSettings(db, other.merchantId, otherStore.id)).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });
    const last = await config.getStoreSettings(db, owner.merchantId, kemang);
    await config.saveStoreSettings(db, owner, kemang, { print_table_checker: null }, last.version);
    await config.saveMerchantSettings(db, owner, { print_sold_out: false });
  });

  it("saves the guest UI version for one merchant only, platform admins only, with an audit row (ORD2-12)", async () => {
    const stored = async (merchantId: string) =>
      (await db.selectFrom("merchant_settings").select("order_ui_version").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).order_ui_version;
    const locked = lockedSettingKeys(() => false, true);
    expect(await stored(owner.merchantId)).toBe("classic");
    await expect(config.saveMerchantSettings(db, owner, { order_ui_version: "v2" }, { locked })).rejects.toThrow(/Perlu izin “Admin platform Servana”/);
    expect(await stored(owner.merchantId)).toBe("classic");
    const audits = await auditCount("merchant_settings");
    await config.saveMerchantSettings(db, owner, { order_ui_version: "v2" });
    expect(await stored(owner.merchantId)).toBe("v2");
    expect(await stored(other.merchantId)).toBe("classic");
    expect(await auditCount("merchant_settings")).toBe(audits + 1);
    const row = await db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("table_name", "=", "merchant_settings").orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ old_value: { order_ui_version: "classic" }, new_value: { order_ui_version: "v2" } });
    // A store cannot hold its own value, and a bad value is refused by the database.
    const current = await config.getStoreSettings(db, owner.merchantId, mainStore);
    await expect(config.saveStoreSettings(db, owner, mainStore, { order_ui_version: "classic" } as never, current.version)).rejects.toThrow(/semua toko/);
    await expect(config.saveMerchantSettings(db, owner, { order_ui_version: "v3" })).rejects.toThrow();
    await config.saveMerchantSettings(db, owner, { order_ui_version: "classic" });
  });

  it("saves the manual-discount limit for all stores and per store, by an owner or manager only, with an audit row and without rewriting what is stored (#374)", async () => {
    const stored = () => db.selectFrom("merchant_settings").select("discount_pin_over_percent").where("merchant_id", "=", owner.merchantId).executeTakeFirstOrThrow();
    // A merchant that already holds its own limit keeps it when another setting is saved (defaults rule).
    await db.updateTable("merchant_settings").set({ discount_pin_over_percent: 35 }).where("merchant_id", "=", owner.merchantId).execute();
    await config.saveMerchantSettings(db, owner, { payment_timeout_min: 25 });
    expect(await stored()).toEqual({ discount_pin_over_percent: 35 });
    expect((await config.getMerchantSettings(db, owner.merchantId)).discount_pin_over_percent).toBe(35);
    // The other merchant still has the column default.
    expect((await config.getMerchantSettings(db, other.merchantId)).discount_pin_over_percent).toBe(20);

    const audits = await auditCount("merchant_settings");
    await config.saveMerchantSettings(db, owner, { discount_pin_over_percent: 10 });
    expect(await stored()).toEqual({ discount_pin_over_percent: 10 });
    expect(await auditCount("merchant_settings")).toBe(audits + 1);
    const row = await db
      .selectFrom("settings_audit_log")
      .select(["old_value", "new_value"])
      .where("table_name", "=", "merchant_settings")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ old_value: { discount_pin_over_percent: 35 }, new_value: { discount_pin_over_percent: 10 } });

    // Someone with store.write but not order.discount (not an owner or manager) cannot change it, even past the form.
    const locked = ["discount_pin_over_percent"] as const;
    await expect(config.saveMerchantSettings(db, owner, { discount_pin_over_percent: 50 }, { locked })).rejects.toThrow(/Perlu izin “Beri diskon manual dengan alasan”/);
    expect(await stored()).toEqual({ discount_pin_over_percent: 10 });
    // Their save of other settings goes through, with the locked value sent unchanged or left out.
    await config.saveMerchantSettings(db, owner, { payment_timeout_min: 20, discount_pin_over_percent: 10 }, { locked });
    await config.saveMerchantSettings(db, owner, { payment_timeout_min: 20 }, { locked });

    // A store holds its own value; a locked save keeps it, and only an owner or manager clears it.
    const tebet = await config.getStoreSettings(db, owner.merchantId, mainStore);
    await config.saveStoreSettings(db, owner, mainStore, { discount_pin_over_percent: 0 }, tebet.version);
    const own = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(own.overrides.discount_pin_over_percent).toBe(0);
    expect(own.effective.discount_pin_over_percent).toBe(0);
    await expect(config.saveStoreSettings(db, owner, mainStore, { discount_pin_over_percent: null }, own.version, { locked })).rejects.toThrow(/Perlu izin “Beri diskon manual dengan alasan”/);
    await expect(config.saveStoreSettings(db, owner, mainStore, { discount_pin_over_percent: 30 }, own.version, { locked })).rejects.toThrow(/Perlu izin “Beri diskon manual dengan alasan”/);
    await config.saveStoreSettings(db, owner, mainStore, { payment_timeout_min: 15, discount_pin_over_percent: 0 }, own.version, { locked });
    const kept = await config.getStoreSettings(db, owner.merchantId, mainStore);
    expect(kept.overrides).toMatchObject({ payment_timeout_min: 15, discount_pin_over_percent: 0 });
    // The database refuses a value outside 0-100 too.
    await expect(config.saveStoreSettings(db, owner, mainStore, { discount_pin_over_percent: 101 }, kept.version)).rejects.toThrow(/tidak bisa disimpan/);
    await config.saveStoreSettings(db, owner, mainStore, { payment_timeout_min: null, discount_pin_over_percent: null }, kept.version);
    expect((await config.getStoreSettings(db, owner.merchantId, mainStore)).effective.discount_pin_over_percent).toBe(10);
    await config.saveMerchantSettings(db, owner, { discount_pin_over_percent: 20 });
  });

  it("keeps the target's manual-discount limit when someone without order.discount copies settings from another store (#374)", async () => {
    const now = new Date("2026-10-19T03:00:00Z");
    const all = () => true;
    const storeWriteOnly = (p: string) => p === "store.write";
    const request = (source: string, target: string) => ({ sourceStoreId: source, targetStoreId: target, groups: ["settings" as const] });
    const copy = async (can: (p: string) => boolean, source: string, target: string) => {
      const preview = await duplicate.previewStoreCopy(db, owner, can, request(source, target), now);
      await duplicate.copyStoreConfig(db, owner, can, { ...request(source, target), fingerprint: preview.fingerprint }, now);
      return preview;
    };
    // Only the two settings this test sets; earlier tests may leave others on these stores.
    const own = async (store: string) => {
      const { payment_timeout_min, discount_pin_over_percent } = (await config.getStoreSettings(db, owner.merchantId, store)).overrides;
      return { payment_timeout_min, discount_pin_over_percent };
    };
    const setOwn = async (store: string, changes: Parameters<typeof config.saveStoreSettings>[3]) =>
      config.saveStoreSettings(db, owner, store, changes, (await config.getStoreSettings(db, owner.merchantId, store)).version);

    // Tebet holds a stricter 5; Kemang follows all stores (20) but sets its own payment timeout.
    await setOwn(mainStore, { discount_pin_over_percent: 5 });
    await setOwn(kemang, { payment_timeout_min: 15 });

    // The copy moves the timeout but not the limit, and the preview says the limit stays and why.
    const preview = await copy(storeWriteOnly, kemang, mainStore);
    expect(preview.kept).toEqual(["Diskon manual tanpa PIN maksimal (%) tetap 5. Perlu izin “Beri diskon manual dengan alasan” untuk mengubahnya."]);
    expect(preview.groups[0].after.join(" ")).not.toContain("Diskon manual");
    expect(await own(mainStore)).toEqual({ payment_timeout_min: 15, discount_pin_over_percent: 5 });

    // The other way: Tebet's own 5 is not given to Kemang, which follows all stores.
    await setOwn(mainStore, { payment_timeout_min: 25 });
    const back = await copy(storeWriteOnly, mainStore, kemang);
    expect(back.kept).toEqual(["Diskon manual tanpa PIN maksimal (%) tetap ikut semua toko (20). Perlu izin “Beri diskon manual dengan alasan” untuk mengubahnya."]);
    expect(await own(kemang)).toEqual({ payment_timeout_min: 25, discount_pin_over_percent: undefined });

    // "Salin dari cabang" (copyIntoNewStore) goes through the same rule: the target's own 60 stays.
    await setOwn(kemang, { payment_timeout_min: 15, discount_pin_over_percent: 60 });
    await db.transaction().execute((trx) => duplicate.copyIntoNewStore(trx, owner, storeWriteOnly, mainStore, kemang, now));
    expect(await own(kemang)).toEqual({ payment_timeout_min: 25, discount_pin_over_percent: 60 });

    // An owner or manager copies the limit like any other setting.
    const full = await copy(all, mainStore, kemang);
    expect(full.kept).toEqual([]);
    expect(await own(kemang)).toEqual({ payment_timeout_min: 25, discount_pin_over_percent: 5 });

    await setOwn(mainStore, { payment_timeout_min: null, discount_pin_over_percent: null });
    await setOwn(kemang, { payment_timeout_min: null, discount_pin_over_percent: null });
  });
});
