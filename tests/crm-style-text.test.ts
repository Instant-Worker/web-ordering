import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { NEUTRAL_PROMO_SUBJECT, STYLE_VARIABLES, outgoingPromoSubject, placeholders, replacedSubjectReason, promoSubjectError, promoSubjectWord, promoSubjectWords, styleTextError, styleVariableSet } from "@/lib/crm/style-text";
import { subjectReplacedNotes } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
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
    // A promo sent without a voucher drops these, so a text of only them would go out empty (Hermes on #594).
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "{{kode_voucher}}\n{{berlaku_sampai}}." }, PROMO)).toBe(
      "Tambahkan kata selain kode, nilai, dan tanggal voucher: promo tanpa voucher dikirim tanpa ketiganya.",
    );
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Kode {{kode_voucher}}" }, PROMO)).toBeNull();
    // The voucher sentence is for a voucher text only: a first-order text of emoji is saved (Hermes on #600).
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "🎉🎉🎉" }, STYLE_VARIABLES.first_order, "first_order")).toBeNull();
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "🎉🎉🎉" }, PROMO)).toBeNull();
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
    // "Nilai voucher" as in "+ Isi pesan baru", which fillMessage fills (#599 S4).
    expect(PROMO.map((v) => v.label)).toEqual(["Nama tamu", "Nama pengirim", "Hadiah", "Kode voucher", "Nilai voucher", "Berlaku sampai"]);
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Hemat {{nilai_voucher}} untuk Kak {{nama}}." }, PROMO)).toBeNull();
  });
});

describe("the subject an email promo goes out with (#676)", () => {
  it("names the word in the refusal, for the editor, the form and the server alike", () => {
    expect(promoSubjectError("Kopi gratis hari ini")).toBe("Subjek menyebut 'gratis'. Ganti kata itu.");
    expect(promoSubjectError("Diskonnya nunggu")).toBe("Subjek menyebut 'diskon'. Ganti kata itu.");
    expect(promoSubjectError("Kabar baru")).toBeNull();
    const promo = styleTextError({ channel: "email", subject: "Voucher buat {{nama}}", body: "Halo {{nama}}, {{hadiah}}." }, PROMO, "promo");
    expect(promo).toBe("Subjek menyebut 'voucher'. Ganti kata itu.");
  });

  it("goes out as written, as 'Kabar dari <pengirim>', or as the plain subject when the name names a reward too", () => {
    expect(outgoingPromoSubject("Menu baru minggu ini", "Nostro Cafe")).toEqual({ subject: "Menu baru minggu ini", word: null, words: [], bySender: false, from: null });
    expect(outgoingPromoSubject(null, "Nostro Cafe")).toEqual({ subject: null, word: null, words: [], bySender: false, from: null });
    expect(outgoingPromoSubject("Gratis kopi buat Rani", "Nostro Cafe")).toEqual({ subject: "Kabar dari Nostro Cafe", word: "gratis", words: ["gratis"], bySender: false, from: "Gratis kopi buat Rani" });
  });

  it("blames the sender's name only when the subject itself is clean", () => {
    // A clean subject, a sender name with a word: the name is why the subject is replaced.
    const byName = outgoingPromoSubject("Kabar dari Toko Diskon Jaya", "Toko Diskon Jaya");
    expect(byName).toEqual({ subject: NEUTRAL_PROMO_SUBJECT, word: "diskon", words: ["diskon"], bySender: true, from: "pengirim: Toko Diskon Jaya" });
    expect(replacedSubjectReason(byName.from!)).toEqual({ word: "diskon", words: ["diskon"], bySender: true });
    // The subject names a reward itself, and so does the sender: the subject's word is named.
    const both = outgoingPromoSubject("Gratis kopi di Toko Diskon Jaya", "Toko Diskon Jaya");
    expect(both).toMatchObject({ subject: NEUTRAL_PROMO_SUBJECT, word: "gratis", bySender: false });
    // 'diskon' is only in the sender's name, so the subject's note does not name it (Hermes on #693).
    // The row keeps the subject as queued; reading it takes the sender's name out.
    expect(both).toMatchObject({ word: "gratis", words: ["gratis"], from: "Gratis kopi di Toko Diskon Jaya" });
    expect(replacedSubjectReason(both.from!, "Toko Diskon Jaya")).toEqual({ word: "gratis", words: ["gratis"], bySender: false });
    // A row from before, read without a sender name, still names what the subject has.
    expect(replacedSubjectReason(both.from!)).toEqual({ word: "gratis", words: ["gratis", "diskon"], bySender: false });
    expect(outgoingPromoSubject("Diskon gratis di Toko Diskon Jaya", "Toko Diskon Jaya").words).toEqual(["diskon", "gratis"]);
    expect(replacedSubjectReason("Gratis kopi buat Rani")).toEqual({ word: "gratis", words: ["gratis"], bySender: false });
  });

  it("names every word, in the order the subject has them, each once (PM CRM, 29 Oct)", () => {
    expect(promoSubjectError("Diskon gratis untuk Anda")).toBe("Subjek menyebut 'diskon' dan 'gratis'. Ganti kata-kata itu.");
    expect(promoSubjectError("Diskon dan gratis kopi")).toBe("Subjek menyebut 'diskon' dan 'gratis'. Ganti kata-kata itu.");
    expect(promoSubjectError("Kopi gratis, diskon")).toBe("Subjek menyebut 'gratis' dan 'diskon'. Ganti kata-kata itu.");
    expect(promoSubjectError("Gratis kopi, diskon, voucher")).toBe("Subjek menyebut 'gratis', 'diskon', dan 'voucher'. Ganti kata-kata itu.");
    expect(promoSubjectError("Gratis gratis GRATIS")).toBe("Subjek menyebut 'gratis'. Ganti kata itu.");
    expect(promoSubjectError("Free kopi, diskon")).toBe("Subjek menyebut 'free' dan 'diskon'. Ganti kata-kata itu.");
    expect(promoSubjectError("Gratis {{hadiah}}")).toBe("Subjek menyebut 'gratis' dan '{{hadiah}}'. Ganti kata-kata itu.");
    // A variable is named as itself, not again as the words in its name.
    expect(promoSubjectError("{{kode_voucher}} gratis")).toBe("Subjek menyebut '{{kode_voucher}}' dan 'gratis'. Ganti kata-kata itu.");
    expect(promoSubjectError("Potongan 20% dan diskon")).toBe("Subjek menyebut 'potongan' dan 'diskon'. Ganti kata-kata itu.");
    expect(promoSubjectWords("Kabar baru")).toEqual([]);
    // "potongan" with an amount stands where it is written, also after a variable or before other words.
    expect(promoSubjectWords("{{hadiah}} potongan 20% dan diskon")).toEqual(["{{hadiah}}", "potongan", "diskon"]);
    expect(promoSubjectWords("Diskon {{nama}} potongan 20%")).toEqual(["diskon", "potongan"]);
    expect(promoSubjectWords("Gratis potongan Rp 10.000, voucher")).toEqual(["gratis", "potongan", "voucher"]);
    expect(promoSubjectWords("Potongan ayam kampung, gratis")).toEqual(["gratis"]);
  });

  it("keeps the first word as the one outgoingPromoSubject and the stored reason name", () => {
    expect(promoSubjectWord("Diskon gratis untuk Anda")).toBe("diskon");
    expect(outgoingPromoSubject("Diskon gratis untuk Anda", "Nostro Cafe")).toMatchObject({ subject: "Kabar dari Nostro Cafe", word: "diskon", bySender: false });
    expect(replacedSubjectReason("Gratis kopi, diskon")).toEqual({ word: "gratis", words: ["gratis", "diskon"], bySender: false });
    // A row from before this kept one word and the subject: it reads every word again, with no migration.
    expect(outgoingPromoSubject("Diskon gratis untuk Anda", "Nostro Cafe").words).toEqual(["diskon", "gratis"]);
    expect(subjectReplacedNotes([{ subject: "Kabar dari Nostro Cafe", words: ["diskon", "gratis"] }])).toEqual(["Subjek diganti jadi 'Kabar dari Nostro Cafe' karena menyebut 'diskon' dan 'gratis'."]);
  });
});

describe("the note under a promo's result when its subject was replaced (#676)", () => {
  it("says the new subject and the word, one line each, and counts the rest", () => {
    expect(subjectReplacedNotes([])).toEqual([]);
    expect(subjectReplacedNotes([{ subject: "Kabar dari Nostro Cafe", words: ["gratis"] }])).toEqual(["Subjek diganti jadi 'Kabar dari Nostro Cafe' karena menyebut 'gratis'."]);
    expect(subjectReplacedNotes([{ subject: "Kabar terbaru untuk Anda", words: ["diskon"], bySender: true }])).toEqual(["Subjek diganti jadi 'Kabar terbaru untuk Anda' karena nama pengirim menyebut 'diskon'."]);
    const many = ["A", "B", "C", "D", "E"].map((n) => ({ subject: `Kabar dari ${n}`, words: ["diskon"] }));
    expect(subjectReplacedNotes(many)).toHaveLength(4);
    expect(subjectReplacedNotes(many).at(-1)).toBe("2 subjek lain juga diganti.");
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

  it("keeps the merchant's words, and the words a previous provider approved until the owner changes them", () => {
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
    expect(saved).toMatchObject({ body: mine, edited: true, defaultBody: findStyle(key)!.body });
    // The version a browser draft is typed on (#599 S3).
    expect(saved.updatedAt).toBe(T0.toISOString());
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

  it("edits email and WhatsApp texts freely, a row a previous provider approved included (review of #581)", async () => {
    // OpenWA is the only sender (ADR-073 as amended, 2026-10-21): it sends the rendered words, so no
    // text waits for an approval and none is locked.
    const email = await saveStyleText(crm, menu.merchantId, { key, channel: "email", subject: "Selamat ulang tahun, {{nama}}!", body: mine }, { provider: "openwa", now: T0 });
    expect(email).toMatchObject({ subject: "Selamat ulang tahun, {{nama}}!", body: mine, edited: true });
    const wa = await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", subject: null, body: mine }, { provider: "openwa", now: T0 });
    expect(wa).toMatchObject({ body: mine, edited: true });

    // A row that still carries a Qontak id keeps its approved words, shown as the merchant's own, so
    // "Kembalikan ke teks awal" is offered; editing or resetting it drops the dead id.
    const frozenKey = promoStyleKey("everyone", "formal");
    const approved = "Halo {{nama}}, ada kabar dari {{cabang}}. {{hadiah}}. Terima kasih.";
    const row = await ensureStyleTemplate(crm, menu.merchantId, frozenKey);
    const freeze = () =>
      crm.updateTable("crm_message_templates").set({ body: approved, body_edited_at: null, provider_template_name: "0f8e0c1a-1111-4222-8333-444455556666", provider_variables: ["nama", "cabang", "hadiah"] }).where("id", "=", row.id).execute();
    const providerId = async () => (await crm.selectFrom("crm_message_templates").select(["provider_template_name", "provider_variables"]).where("id", "=", row.id).executeTakeFirstOrThrow());
    await freeze();
    expect((await listStyleTexts(crm, menu.merchantId, "openwa")).find((t) => t.key === frozenKey && t.channel === "whatsapp")).toMatchObject({ body: approved, edited: true });
    const edited = await saveStyleText(crm, menu.merchantId, { key: frozenKey, channel: "whatsapp", subject: null, body: "Halo {{nama}}, kabar dari {{cabang}}. {{hadiah}}." }, openwa);
    expect(edited).toMatchObject({ body: "Halo {{nama}}, kabar dari {{cabang}}. {{hadiah}}.", edited: true });
    expect(await providerId()).toEqual({ provider_template_name: null, provider_variables: null });

    await freeze();
    const { previous, text } = await resetStyleText(crm, menu.merchantId, { key: frozenKey, channel: "whatsapp" }, openwa);
    expect(previous).toEqual({ subject: null, body: approved });
    expect(text).toMatchObject({ body: findStyle(frozenKey)!.body, edited: false });
    expect(await providerId()).toEqual({ provider_template_name: null, provider_variables: null });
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

describe("a draft left in the browser (QA on #600)", () => {
  it("is dropped when its words are saved, sent onto its own version, and asked about otherwise", async () => {
    const { draftReplay } = await import("@/lib/crm/style-draft");
    const saved = { subject: "Subjek", body: "Teks tersimpan", updatedAt: "v2" };
    const rows: { case: string; draft: Parameters<typeof draftReplay>[0]; saved?: typeof saved; want: string }[] = [
      { case: "same words, old format", draft: { channel: "whatsapp", subject: null, body: "Teks tersimpan" }, saved, want: "drop" },
      { case: "same words, older version", draft: { channel: "whatsapp", subject: null, body: "Teks tersimpan", base: "v1" }, saved, want: "drop" },
      { case: "same email words and subject", draft: { channel: "email", subject: "Subjek", body: "Teks tersimpan", base: "v1" }, saved, want: "drop" },
      { case: "same email words, other subject", draft: { channel: "email", subject: "Lain", body: "Teks tersimpan", base: "v1" }, saved, want: "ask" },
      { case: "typed on the saved version", draft: { channel: "whatsapp", subject: null, body: "Baru", base: "v2" }, saved, want: "send" },
      { case: "typed on an older version", draft: { channel: "whatsapp", subject: null, body: "Baru", base: "v1" }, saved, want: "ask" },
      { case: "old format, other words", draft: { channel: "whatsapp", subject: null, body: "Baru" }, saved, want: "ask" },
      { case: "never saved, typed on nothing", draft: { channel: "whatsapp", subject: null, body: "Baru", base: null }, saved: undefined, want: "send" },
    ];
    for (const row of rows) expect(draftReplay(row.draft, row.saved), row.case).toBe(row.want);
  });
});
