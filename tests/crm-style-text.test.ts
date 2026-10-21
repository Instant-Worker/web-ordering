import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { STYLE_VARIABLES, placeholders, styleTextError, styleTextLock, styleVariableSet } from "@/lib/crm/style-text";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { getTemplate, listTemplates } from "@/server/crm/messaging";
import {
  MESSAGE_STYLES,
  automationStyleKey,
  effectiveStyleText,
  ensureStyleTemplate,
  findStyle,
  listStyleTexts,
  promoStyleKey,
  resetStyleText,
  saveStyleText,
  styleBodies,
} from "@/server/crm/styles";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

const PROMO = STYLE_VARIABLES.promo;

describe("an owner's message text: what may be saved (#539)", () => {
  it("accepts every default text with its own chips", () => {
    for (const style of MESSAGE_STYLES) {
      const variables = STYLE_VARIABLES[styleVariableSet(style.key)];
      expect(styleTextError({ channel: "whatsapp", subject: null, body: style.body }, variables), style.key).toBeNull();
      expect(styleTextError({ channel: "email", subject: style.subject, body: style.body }, variables), style.key).toBeNull();
    }
  });

  it("names an unknown variable the way the editor shows it, and points at a chip", () => {
    const body = "Selamat ulang tahun, Kak {{nama}}! {{hadiah}}. Pakai sebelum {{tanggal_habis}} ya.";
    expect(styleTextError({ channel: "whatsapp", subject: null, body }, PROMO)).toBe('"tanggal habis" tidak dikenal. Pakai tombol di bawah, misalnya "Berlaku sampai".');
    // A variable of another message is unknown here too: a tier is not known when a promo is sent.
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Halo {{nama}}, level {{tier}} ya." }, PROMO)).toMatch(/"tier" tidak dikenal/);
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Halo {{nama}}, level {{tier}} ya." }, STYLE_VARIABLES.tier_upgraded)).toBeNull();
    // In an email the subject is checked too.
    expect(styleTextError({ channel: "email", subject: "Untuk {{alamat}}", body: "Halo {{nama}}, salam." }, PROMO)).toMatch(/"alamat" tidak dikenal/);
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Halo {{nama ya." }, PROMO)).toMatch(/kurung kurawal/);
    expect(placeholders("Hai {{ nama }}, {{nama}} dan {{x y}}")).toEqual(["nama", "x y"]);
  });

  it("accepts a text that starts or ends with a variable or a link, and refuses an empty one and a long one (v61)", () => {
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "{{nama}}, ada kabar." }, PROMO)).toBeNull();
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Ada kabar dari {{cabang}}" }, PROMO)).toBeNull();
    expect(styleTextError({ channel: "email", subject: "{{nama}}", body: "Pesan lagi di https://contoh.example/pesan" }, PROMO)).toBeNull();
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Ada kabar dari {{cabang}}." }, PROMO)).toBeNull();
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "   " }, PROMO)).toMatch(/belum diisi/);
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `Halo ${"a".repeat(1020)}` }, PROMO)).toMatch(/1\.024 huruf/);
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `Halo ${"a".repeat(1019)}` }, PROMO)).toBeNull();
  });

  it("asks an email for a subject, and a WhatsApp text for none", () => {
    expect(styleTextError({ channel: "email", subject: " ", body: "Halo {{nama}}." }, PROMO)).toBe("Email perlu subjek.");
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Halo {{nama}}." }, PROMO)).toBeNull();
    expect(styleTextError({ channel: "email", subject: "a".repeat(151), body: "Halo {{nama}}." }, PROMO)).toMatch(/Subjek maksimal/);
  });

  it("gives each style its chips", () => {
    expect(styleVariableSet(promoStyleKey("birthday", "santai"))).toBe("promo");
    expect(styleVariableSet(automationStyleKey("points_expiring", "formal"))).toBe("points_expiring");
    expect(styleVariableSet(automationStyleKey("birthday", "formal"))).toBe("promo");
    expect(PROMO.map((v) => v.label)).toEqual(["Nama tamu", "Nama pengirim", "Hadiah", "Kode voucher", "Berlaku sampai"]);
  });
});

describe("who may edit a text (#539, owner decision 3)", () => {
  it("keeps email editable", () => {
    expect(styleTextLock({ channel: "email", providerTemplateName: null })).toBeNull();
    expect(styleTextLock({ channel: "email", providerTemplateName: "0f8e0c1a-1111-4222-8333-444455556666" })).toBeNull();
  });

  it("keeps a WhatsApp text editable unless the row was registered with a provider that approved it", () => {
    // OpenWA is the only sender now (ADR-073 as amended), so free text is the normal case; a row written
    // while Qontak existed still carries its id and its words are kept.
    expect(styleTextLock({ channel: "whatsapp", providerTemplateName: null })).toBeNull();
    expect(styleTextLock({ channel: "whatsapp", providerTemplateName: "  " })).toBeNull();
    expect(styleTextLock({ channel: "whatsapp", providerTemplateName: "0f8e0c1a-1111-4222-8333-444455556666" })).toBe("registered");
  });
});

describe("the text a style row sends (#539, DEFAULTS rule)", () => {
  const key = promoStyleKey("lapsed", "santai");
  const style = findStyle(key)!;
  const row = { style_key: key, channel: "whatsapp", subject: null, body: "Halo {{nama}}, kabar lama dari {{cabang}}. {{hadiah}}.", body_edited_at: null, provider_template_name: null };

  it("gives a row nobody edited the current default", () => {
    expect(effectiveStyleText(row)).toEqual({ subject: null, body: style.body });
    expect(effectiveStyleText({ ...row, channel: "email", subject: "Lama" })).toEqual({ subject: style.subject, body: style.body });
  });

  it("keeps the merchant's words and the words a provider approved", () => {
    expect(effectiveStyleText({ ...row, body_edited_at: new Date() }).body).toBe(row.body);
    expect(effectiveStyleText({ ...row, provider_template_name: "0f8e0c1a-1111-4222-8333-444455556666" }).body).toBe(row.body);
  });

  it("leaves the merchant's own templates alone", () => {
    expect(effectiveStyleText({ ...row, style_key: null })).toEqual({ subject: null, body: row.body });
  });
});

describe.skipIf(!testDatabaseUrl)("editable message texts against PostgreSQL (#539)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const T0 = new Date("2026-10-20T04:00:00Z");
  const openwa = { provider: "openwa" as const, now: T0 };
  const key = promoStyleKey("birthday", "santai");
  const mine = "Selamat ulang tahun, Kak {{nama}}! Tim kami ikut senang. {{hadiah}}. Ditunggu di {{cabang}} ya 🎉";

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "teks-satu");
    other = await seedMerchant(db, "teks-dua");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("keeps one WhatsApp row and one email row per style", async () => {
    const wa = await ensureStyleTemplate(crm, menu.merchantId, key);
    const email = await ensureStyleTemplate(crm, menu.merchantId, key, "email");
    expect(email.id).not.toBe(wa.id);
    expect(email).toMatchObject({ channel: "email", subject: findStyle(key)!.subject, body: findStyle(key)!.body });
    expect((await ensureStyleTemplate(crm, menu.merchantId, key, "email")).id).toBe(email.id);
    expect((await listTemplates(crm, menu.merchantId)).map((t) => t.id)).not.toContain(email.id);
  });

  it("saves the merchant's words, sends them, and keeps them when the default changes", async () => {
    const saved = await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", subject: null, body: ` ${mine} ` }, openwa);
    expect(saved).toMatchObject({ body: mine, edited: true, lock: null, defaultBody: findStyle(key)!.body });
    const wa = await ensureStyleTemplate(crm, menu.merchantId, key);
    expect((await getTemplate(crm, menu.merchantId, wa.id))!.body).toBe(mine);
    // A row nobody edited, holding an older default, reads the current one.
    const old = await ensureStyleTemplate(crm, menu.merchantId, promoStyleKey("loyal", "santai"));
    await crm.updateTable("crm_message_templates").set({ body: "Halo {{nama}}, makasih sudah sering mampir ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya." }).where("id", "=", old.id).execute();
    expect((await getTemplate(crm, menu.merchantId, old.id))!.body).toBe(findStyle(promoStyleKey("loyal", "santai"))!.body);
    // The edited row is never replaced by the default.
    expect((await listStyleTexts(crm, menu.merchantId, "openwa")).find((t) => t.key === key && t.channel === "whatsapp")).toMatchObject({ body: mine, edited: true });
    // Another merchant still has the default.
    expect((await listStyleTexts(crm, other.merchantId, "openwa")).find((t) => t.key === key && t.channel === "whatsapp")).toMatchObject({
      body: findStyle(key)!.body,
      edited: false,
    });
  });

  it("resets to the default and hands back the text it replaced, which saves back as the undo", async () => {
    const { previous, text } = await resetStyleText(crm, menu.merchantId, { key, channel: "whatsapp" }, openwa);
    expect(previous).toEqual({ subject: null, body: mine });
    expect(text).toMatchObject({ body: findStyle(key)!.body, edited: false });
    const undone = await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", ...previous }, openwa);
    expect(undone).toMatchObject({ body: mine, edited: true });
    // Saving the default's own words is not an edit: the next default reaches it.
    const same = await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", subject: null, body: findStyle(key)!.body }, openwa);
    expect(same.edited).toBe(false);
  });

  it("edits email and WhatsApp texts freely, and keeps a row a previous provider approved", async () => {
    // OpenWA is the only sender (ADR-073 as amended, 2026-10-21): a WhatsApp text is editable, because
    // the gateway sends the rendered words. A row that still carries a provider id keeps its words.
    const email = await saveStyleText(crm, menu.merchantId, { key, channel: "email", subject: "Selamat ulang tahun, {{nama}}!", body: mine }, { provider: "openwa", now: T0 });
    expect(email).toMatchObject({ subject: "Selamat ulang tahun, {{nama}}!", body: mine, edited: true, lock: null });
    const wa = await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", subject: null, body: mine }, { provider: "openwa", now: T0 });
    expect(wa).toMatchObject({ body: mine, edited: true, lock: null });

    const frozen = promoStyleKey("everyone", "formal");
    const row = await ensureStyleTemplate(crm, menu.merchantId, frozen);
    await crm.updateTable("crm_message_templates").set({ provider_template_name: "0f8e0c1a-1111-4222-8333-444455556666" }).where("id", "=", row.id).execute();
    await expect(saveStyleText(crm, menu.merchantId, { key: frozen, channel: "whatsapp", subject: null, body: "Halo {{nama}}, kabar dari {{cabang}}." }, openwa)).rejects.toThrow(
      /didaftarkan ke penyedia WhatsApp/,
    );
    await expect(resetStyleText(crm, menu.merchantId, { key: frozen, channel: "whatsapp" }, openwa)).rejects.toThrow(/didaftarkan ke penyedia WhatsApp/);
  });

  it("refuses an unknown variable and touches no other merchant's row", async () => {
    await expect(
      saveStyleText(crm, other.merchantId, { key, channel: "whatsapp", subject: null, body: "Halo {{nama}}, pakai sebelum {{tanggal_habis}} ya." }, openwa),
    ).rejects.toThrow(/"tanggal habis" tidak dikenal/);
    await expect(saveStyleText(crm, other.merchantId, { key: "promo.birthday.puitis", channel: "whatsapp", subject: null, body: "Halo {{nama}}." }, openwa)).rejects.toThrow(
      /tidak dikenal/,
    );
    const rows = await crm.selectFrom("crm_message_templates").select(["merchant_id", "body_edited_at"]).where("style_key", "=", key).execute();
    expect(rows.filter((r) => r.merchant_id === other.merchantId && r.body_edited_at)).toHaveLength(0);
  });
  it("previews the words the guest gets: the merchant's edit on its own channel, the default elsewhere (#555 review)", async () => {
    const promoKey = promoStyleKey("everyone", "santai");
    const edited = "Halo {{nama}}, ada kabar dari {{cabang}}. {{hadiah}}. Sampai ketemu!";
    await saveStyleText(crm, other.merchantId, { key: promoKey, channel: "whatsapp", subject: null, body: edited }, openwa);
    await saveStyleText(crm, other.merchantId, { key: promoStyleKey("everyone", "singkat"), channel: "email", subject: "Kabar dari {{cabang}}", body: edited }, openwa);
    const bodies = await styleBodies(crm, other.merchantId);
    expect(bodies.get(promoKey)).toBe(edited);
    expect(bodies.get(promoStyleKey("everyone", "singkat"))).toBe(findStyle(promoStyleKey("everyone", "singkat"))!.body);
    expect(bodies.size).toBe(MESSAGE_STYLES.length);
    expect((await styleBodies(crm, menu.merchantId)).get(promoKey)).toBe(findStyle(promoKey)!.body);
  });
});
