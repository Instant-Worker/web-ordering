import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import {
  AUTOMATION_TRIGGERS,
  NO_REWARD_SENTENCE,
  TEMPLATE_VARIABLES,
  listTemplates,
  rewardSentence,
  runDueCampaigns,
  saveCampaign,
  saveTemplate,
  scheduleCampaign,
  templateVariables,
  validateTemplate,
} from "@/server/crm/messaging";
import { senderNameFor, senderNamesFrom, UNKNOWN_SENDER_NAME } from "@/server/crm/sender-names";
import {
  MESSAGE_STYLES,
  PROMO_KINDS,
  automationStyleKey,
  ensureStyleTemplate,
  findStyle,
  listStyleSetup,
  numberedBody,
  promoStyleKey,
  readyStyleKeys,
  setProviderTemplate,
  styleVariables,
} from "@/server/crm/styles";
import { saveSegment } from "@/server/crm/segments";
import { oncePerMerchant } from "@/server/crm-bridge";
import { saveVoucherProgram } from "@/server/crm/vouchers";
import { setWhatsAppTemplate } from "@/server/platform/whatsapp";
import { PlatformError } from "@/server/platform/merchants";
import { freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const KNOWN = new Set<string>(TEMPLATE_VARIABLES.map((v) => v.key));
/** The style_key CHECK of migration 0079. */
const STYLE_KEY = /^[a-z_]{1,20}\.[a-z_]{1,30}\.[a-z_]{1,20}$/;

describe("message styles (#400, ADR-069)", () => {
  it("has unique keys that fit the column's check", () => {
    const keys = MESSAGE_STYLES.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(STYLE_KEY);
  });

  it("gives every promo kind three styles and every automation two, all of them in the catalogue", () => {
    for (const { key } of PROMO_KINDS) for (const style of ["santai", "singkat", "formal"] as const) expect(findStyle(promoStyleKey(key, style))).not.toBeNull();
    for (const { key } of AUTOMATION_TRIGGERS) for (const style of ["santai", "formal"] as const) expect(findStyle(automationStyleKey(key, style))).not.toBeNull();
    // Birthday and lapsed automations share the promo text, so it is registered with WhatsApp once.
    expect(automationStyleKey("birthday", "santai")).toBe("promo.birthday.santai");
    expect(automationStyleKey("inactive", "formal")).toBe("promo.lapsed.formal");
  });

  it("writes every text so WhatsApp can approve it and the blanks always read", () => {
    for (const style of MESSAGE_STYLES) {
      const label = style.key;
      // Only variables CRM fills, within WhatsApp's length, saved as a template would be.
      expect(templateVariables(style.body).every((k) => KNOWN.has(k)), label).toBe(true);
      expect(style.body.length, label).toBeLessThanOrEqual(1024);
      expect(() => validateTemplate({ name: style.label.slice(0, 80), channel: "whatsapp", purpose: style.purpose, subject: null, body: style.body })).not.toThrow();
      // Meta refuses a template that starts or ends with a variable.
      expect(style.body, label).not.toMatch(/^\s*\{\{/);
      expect(style.body, label).not.toMatch(/\}\}\s*$/);
      // Every style names its sender.
      expect(templateVariables(style.body), label).toContain("cabang");
      // {{hadiah}} is a sentence of its own: it starts with a capital and has no full stop.
      for (const match of style.body.matchAll(/\{\{hadiah\}\}/g)) {
        const before = style.body.slice(0, match.index).trimEnd();
        const after = style.body.slice(match.index! + match[0].length);
        expect(before, label).toMatch(/[.!?]$/);
        expect(after, label).toMatch(/^\./);
      }
    }
    // Promos carry the reward; account messages are not promos.
    for (const style of MESSAGE_STYLES.filter((s) => s.key.startsWith("promo."))) {
      expect(style.purpose).toBe("marketing");
      expect(templateVariables(style.body)).toContain("hadiah");
    }
    for (const style of MESSAGE_STYLES.filter((s) => s.key.startsWith("auto."))) expect(style.purpose).toBe("transactional");
  });

  it("addresses the customer the same way within a style: Kakak, no pronoun, or Anda (PM review on #438)", () => {
    for (const style of MESSAGE_STYLES) {
      const tone = style.key.split(".").at(-1);
      if (tone === "santai") expect(style.body, style.key).not.toMatch(/\b(Anda|kamu)\b|\b(?!ketemu\b)\w+mu\b/);
      if (tone === "singkat") expect(style.body, style.key).not.toMatch(/\b(Anda|Kakak|kamu)\b/);
      if (tone === "formal") expect(style.body, style.key).not.toMatch(/\b(Kakak|kamu|nggak|makasih)\b/);
    }
  });

  it("numbers the variables for Qontak in order of first use, or in the order the admin set", () => {
    const body = "Halo {{nama}}, dari {{cabang}}. {{hadiah}}. Salam {{nama}}.";
    expect(styleVariables({ key: "x.y.z", label: "", purpose: "marketing", body })).toEqual(["nama", "cabang", "hadiah"]);
    expect(numberedBody(body, null)).toBe("Halo {{1}}, dari {{2}}. {{3}}. Salam {{1}}.");
    expect(numberedBody(body, ["hadiah", "nama", "cabang"])).toBe("Halo {{2}}, dari {{3}}. {{1}}. Salam {{2}}.");
  });
});

describe("{{hadiah}}: the reward in one sentence", () => {
  const voucher = { code: "K7PQ-3XMA", expiresAt: new Date("2026-11-02T05:00:00Z") };
  const program = { name: "Promo", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0 };

  it("says the code, the amount in rupiah, any minimum and the last day (teks-pesan.md, #539)", () => {
    expect(rewardSentence(program, voucher)).toBe("Gunakan kode K7PQ-3XMA untuk potongan Rp10.000, berlaku sampai 2 November 2026");
    expect(rewardSentence({ ...program, minSpend: 30_000 }, voucher)).toBe(
      "Gunakan kode K7PQ-3XMA untuk potongan Rp10.000 (min. belanja Rp30.000), berlaku sampai 2 November 2026",
    );
  });

  it("bolds the code for WhatsApp only", () => {
    expect(rewardSentence(program, voucher, { bold: true })).toBe("Gunakan kode *K7PQ-3XMA* untuk potongan Rp10.000, berlaku sampai 2 November 2026");
    expect(rewardSentence(program, voucher, { bold: false })).not.toContain("*");
  });

  it("says a percentage with its cap, and a free dish by its name without sending the guest to the till", () => {
    expect(rewardSentence({ ...program, discountType: "percent", value: 10, maxDiscount: 25_000 }, voucher)).toBe(
      "Gunakan kode K7PQ-3XMA untuk diskon 10% (maksimal Rp25.000), berlaku sampai 2 November 2026",
    );
    expect(rewardSentence({ ...program, discountType: "percent", value: 10, maxDiscount: 25_000, minSpend: 50_000 }, voucher)).toBe(
      "Gunakan kode K7PQ-3XMA untuk diskon 10% (maksimal Rp25.000, min. belanja Rp50.000), berlaku sampai 2 November 2026",
    );
    expect(rewardSentence({ ...program, discountType: "free_dish", name: "Gratis 1 Kopi Susu", value: 0 }, voucher)).toBe(
      "Gunakan kode K7PQ-3XMA untuk 1 Kopi Susu gratis, berlaku sampai 2 November 2026",
    );
    expect(rewardSentence({ ...program, discountType: "free_dish", name: "Kopi Susu Gula Aren", value: 0 }, voucher)).toBe(
      "Gunakan kode K7PQ-3XMA untuk Kopi Susu Gula Aren gratis, berlaku sampai 2 November 2026",
    );
    expect(rewardSentence({ ...program, discountType: "free_dish", name: "Kopi", value: 0 }, voucher)).not.toMatch(/kasir/i);
  });

  it("invites the customer when there is no reward", () => {
    expect(rewardSentence(null, null)).toBe(NO_REWARD_SENTENCE);
    expect(rewardSentence(program, null)).toBe(NO_REWARD_SENTENCE);
  });
});

describe("sender names read once per run (#438 review)", () => {
  it("reads each merchant once, and tries again after a failed read", async () => {
    let calls = 0;
    const load = vi.fn(async (merchantId: string) => {
      calls++;
      if (merchantId === "rusak" && calls === 3) throw new Error("down");
      return { fallback: merchantId, byStore: {} };
    });
    const names = oncePerMerchant(load);
    await Promise.all([names("a"), names("a"), names("b")]);
    expect(load).toHaveBeenCalledTimes(2);
    await expect(names("rusak")).rejects.toThrow("down");
    expect(await names("rusak")).toEqual({ fallback: "rusak", byStore: {} });
    expect(load).toHaveBeenCalledTimes(4);
  });
});

describe("{{cabang}}: who the message is from (PM answer 1 of #400)", () => {
  const one = [{ id: "s1", name: "Nostro Tebet", brandName: null }];
  const two = [...one, { id: "s2", name: "Nostro Blok M", brandName: null }];

  it("uses the store's name when the merchant has one store", () => {
    const names = senderNamesFrom("Nostro Cafe", one);
    expect(senderNameFor(names, "s1")).toBe("Nostro Tebet");
    expect(senderNameFor(names, null)).toBe("Nostro Tebet");
  });

  it("uses the merchant's name with several stores of one brand", () => {
    const names = senderNamesFrom("Nostro Cafe", two);
    expect(names).toEqual({ fallback: "Nostro Cafe", byStore: {} });
    expect(senderNameFor(names, "s2")).toBe("Nostro Cafe");
  });

  it("uses the brand of the customer's last store when the merchant has several brands", () => {
    const names = senderNamesFrom("Nostro Cafe", [...two, { id: "s3", name: "Bakmi Senopati", brandName: "Bakmi Nostro" }]);
    expect(senderNameFor(names, "s3")).toBe("Bakmi Nostro");
    // A store on the main brand, an unknown store, and a customer with no order yet.
    expect(senderNameFor(names, "s1")).toBe("Nostro Cafe");
    expect(senderNameFor(names, "gone")).toBe("Nostro Cafe");
    expect(senderNameFor(names, null)).toBe("Nostro Cafe");
  });

  it("never leaves the blank empty", () => {
    expect(senderNameFor(senderNamesFrom("", []), null)).toBe(UNKNOWN_SENDER_NAME);
  });
});

describe.skipIf(!testDatabaseUrl)("message styles against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const T0 = new Date("2026-10-05T04:00:00Z");
  const QONTAK_ID = "0f8e0c1a-1111-4222-8333-444455556666";

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "gaya-satu");
    other = await seedMerchant(db, "gaya-dua");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("makes a style's row once per merchant, however many ask at the same time", async () => {
    const key = promoStyleKey("lapsed", "santai");
    const rows = await Promise.all([1, 2, 3].map(() => ensureStyleTemplate(crm, menu.merchantId, key)));
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    expect(rows[0]).toMatchObject({ channel: "whatsapp", purpose: "marketing", body: findStyle(key)!.body, approvalStatus: "approved" });
    const elsewhere = await ensureStyleTemplate(crm, other.merchantId, key);
    expect(elsewhere.id).not.toBe(rows[0].id);
    await expect(ensureStyleTemplate(crm, menu.merchantId, "promo.lapsed.puitis")).rejects.toThrow(/tidak dikenal/);
  });

  it("keeps styles off the owner's template list, and their text out of the owner's reach", async () => {
    const style = await ensureStyleTemplate(crm, menu.merchantId, promoStyleKey("loyal", "formal"));
    expect((await listTemplates(crm, menu.merchantId)).map((t) => t.id)).not.toContain(style.id);
    await expect(
      saveTemplate(crm, menu.merchantId, style.id, { name: "Ubah", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}." }),
    ).rejects.toThrow(/tidak ditemukan/);
  });

  it("takes the Qontak id and variable order from the admin, and checks them", async () => {
    const key = promoStyleKey("everyone", "singkat");
    expect((await readyStyleKeys(crm, menu.merchantId, true)).has(key)).toBe(false);
    await expect(setProviderTemplate(crm, menu.merchantId, { styleKey: key }, "promo_maret", null, { requireUuid: true })).rejects.toThrow(/UUID/);
    await expect(setProviderTemplate(crm, menu.merchantId, { styleKey: key }, QONTAK_ID, ["nama", "hadiah"], { requireUuid: true })).rejects.toThrow(
      /\{\{cabang\}\}/,
    );
    // Exactly the body's variables: an extra or a repeated one would shift Qontak's {{1}}…{{n}} (#438 review).
    await expect(setProviderTemplate(crm, menu.merchantId, { styleKey: key }, QONTAK_ID, ["cabang", "nama", "hadiah", "poin"], { requireUuid: true })).rejects.toThrow(
      /\{\{poin\}\} yang tidak dipakai/,
    );
    await expect(setProviderTemplate(crm, menu.merchantId, { styleKey: key }, QONTAK_ID, ["cabang", "nama", "hadiah", "nama"], { requireUuid: true })).rejects.toThrow(
      /sama dua kali/,
    );
    const change = await setProviderTemplate(crm, menu.merchantId, { styleKey: key }, QONTAK_ID, ["cabang", "nama", "hadiah"], { requireUuid: true });
    expect(change.before).toEqual({ providerTemplateName: null, providerVariables: null });
    expect(change.after).toEqual({ providerTemplateName: QONTAK_ID, providerVariables: ["cabang", "nama", "hadiah"] });
    expect((await readyStyleKeys(crm, menu.merchantId, true)).has(key)).toBe(true);
    expect((await readyStyleKeys(crm, other.merchantId, true)).has(key)).toBe(false);
    const setup = (await listStyleSetup(crm, menu.merchantId)).find((s) => s.style.key === key)!;
    expect(setup).toMatchObject({ templateId: change.templateId, providerTemplateName: QONTAK_ID, body: findStyle(key)!.body });
    // The page shows what was registered with Qontak: the saved row's body, even after the catalogue changes.
    await crm.updateTable("crm_message_templates").set({ body: "Hai {{nama}}, kabar dari {{cabang}}. {{hadiah}}." }).where("id", "=", change.templateId).execute();
    const saved = (await listStyleSetup(crm, menu.merchantId)).find((s) => s.style.key === key)!;
    expect(saved.body).toBe("Hai {{nama}}, kabar dari {{cabang}}. {{hadiah}}.");
    // A style not used yet shows the catalogue's body.
    const unused = (await listStyleSetup(crm, other.merchantId)).find((s) => s.style.key === key)!;
    expect(unused).toMatchObject({ templateId: null, body: findStyle(key)!.body });
    // Another merchant's template id is not found from here.
    await expect(setProviderTemplate(crm, other.merchantId, { templateId: change.templateId }, QONTAK_ID, null, { requireUuid: true })).rejects.toThrow(
      /tidak ditemukan/,
    );
  });

  it("records the platform admin's change in the platform audit log, and refuses what it cannot find", async () => {
    const admin = await db.insertInto("users").values({ email: "teknis@servana.test", full_name: "Admin Teknis" }).returning("id").executeTakeFirstOrThrow();
    const key = promoStyleKey("birthday", "formal");
    const form = { styleKey: key, templateId: "", providerTemplateName: QONTAK_ID, providerVariables: "nama, cabang, hadiah" };
    await setWhatsAppTemplate(db, admin.id, other.merchantId, form);
    const log = await db.selectFrom("platform_audit_log").selectAll().where("action", "=", "whatsapp_template_set").execute();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor_user_id: admin.id, merchant_id: other.merchantId });
    expect(log[0].detail).toMatchObject({ styleKey: key, from: { providerTemplateName: null }, to: { providerTemplateName: QONTAK_ID, providerVariables: ["nama", "cabang", "hadiah"] } });
    expect((await readyStyleKeys(crm, other.merchantId, true)).has(key)).toBe(true);
    expect((await readyStyleKeys(crm, menu.merchantId, true)).has(key)).toBe(false);
    await expect(setWhatsAppTemplate(db, admin.id, other.merchantId, { ...form, styleKey: "promo.birthday.puitis" })).rejects.toBeInstanceOf(PlatformError);
    await expect(setWhatsAppTemplate(db, admin.id, other.merchantId, { ...form, providerTemplateName: "bukan-uuid" })).rejects.toThrow(/UUID/);
    // A refused change writes nothing to the log.
    expect(await db.selectFrom("platform_audit_log").select("id").where("action", "=", "whatsapp_template_set").execute()).toHaveLength(1);
  });

  it("keeps the admin's id when the owner saves the same text, and drops it when the text changes", async () => {
    const input = { name: "Info poin", channel: "whatsapp" as const, purpose: "transactional" as const, subject: null, body: "Halo {{nama}}, poinmu {{poin}}." };
    const id = await saveTemplate(crm, menu.merchantId, null, input);
    await setProviderTemplate(crm, menu.merchantId, { templateId: id }, QONTAK_ID, null, { requireUuid: true });
    await saveTemplate(crm, menu.merchantId, id, { ...input, name: "Info poin baru" });
    expect((await listTemplates(crm, menu.merchantId)).find((t) => t.id === id)).toMatchObject({ name: "Info poin baru", providerTemplateName: QONTAK_ID });
    await saveTemplate(crm, menu.merchantId, id, { ...input, body: "Halo {{nama}}, poin kamu {{poin}}." });
    expect((await listTemplates(crm, menu.merchantId)).find((t) => t.id === id)).toMatchObject({ providerTemplateName: null, providerVariables: null });
  });

  it("fills the sender and the reward when a promo in a style goes out", async () => {
    const rows = [
      { phone: "081370000001", store: 0 },
      { phone: "081370000002", store: 1 },
    ];
    const customers: string[] = [];
    for (const row of rows) {
      await applyOrderSnapshot(crm, orderSnapshot(menu, { phone: row.phone, name: "Rani Putri", lines: [{ dish: "Kopi Susu" }], storeIndex: row.store, at: T0 }), T0);
      const id = (await identifyCustomer(crm, menu.merchantId, { phone: row.phone }, T0))!.customerId;
      await recordConsent(crm, menu.merchantId, id, "whatsapp", true, "checkout", null, T0);
      customers.push(id);
    }
    const template = await ensureStyleTemplate(crm, menu.merchantId, promoStyleKey("lapsed", "formal"));
    const segmentId = await saveSegment(crm, menu.merchantId, null, { name: "Dua orang", description: null, rules: { minOrders: 1 } });
    const programId = await saveVoucherProgram(
      crm,
      menu.merchantId,
      null,
      {
        name: "Potongan",
        discountType: "amount",
        value: 10_000,
        maxDiscount: null,
        minSpend: 30_000,
        freeDishId: null,
        storeIds: null,
        channels: null,
        sharedCode: null,
        validDays: 14,
        startsAt: null,
        endsAt: null,
        usageLimit: null,
        perCustomerLimit: 1,
        pointsCost: null,
        minTierRank: 0,
        isActive: true,
      },
    );
    const campaignId = await saveCampaign(crm, menu.merchantId, null, {
      name: "Kangen",
      segmentId,
      templateId: template.id,
      voucherProgramId: programId,
      holdoutPercent: 0,
      attributionDays: 7,
    });
    await scheduleCampaign(crm, menu.merchantId, campaignId, T0, T0);
    // The ordering side says: store 1 is a second brand.
    const lookup = async (merchantId: string) => {
      expect(merchantId).toBe(menu.merchantId);
      return senderNamesFrom("Nostro Cafe", [
        { id: menu.storeIds[0], name: "Tebet", brandName: null },
        { id: menu.storeIds[1], name: "Blok M", brandName: "Bakmi Nostro" },
      ]);
    };
    await runDueCampaigns(crm, T0, lookup);
    const sent = await crm
      .selectFrom("crm_messages")
      .select(["customer_id", "body", "variables"])
      .where("merchant_id", "=", menu.merchantId)
      .where("campaign_id", "=", campaignId)
      .execute();
    expect(sent).toHaveLength(2);
    const byCustomer = new Map(sent.map((m) => [m.customer_id, m]));
    const first = byCustomer.get(customers[0])!;
    const second = byCustomer.get(customers[1])!;
    expect(first.body).toMatch(/^Halo Rani, sudah beberapa waktu Anda belum berkunjung ke Nostro Cafe\. Gunakan kode \*\S+\* untuk potongan Rp10\.000 \(min\. belanja Rp30\.000\), berlaku sampai \d+ \w+ 2026\. Kami tunggu kunjungan Anda berikutnya\.$/);
    expect(second.body).toContain("berkunjung ke Bakmi Nostro.");
    // The values for Qontak's numbered parameters are stored with the message.
    const vars = (typeof first.variables === "string" ? JSON.parse(first.variables) : first.variables) as Record<string, string>;
    expect(vars).toMatchObject({ nama: "Rani", cabang: "Nostro Cafe" });
    expect(vars.hadiah).toMatch(/^Gunakan kode /);
  });
});
