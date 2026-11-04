import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import type { EmailSender } from "@/server/crm/contracts";
import { FakeMessageSender, ProviderError, type MessageSender } from "@/server/crm/sender";
import { SAMPLE_CODE, sendStyleTest, styleTestId } from "@/server/crm/style-test";
import { findStyle, promoStyleKey, saveStyleText } from "@/server/crm/styles";
import { PROMO_STOP_LINE } from "@/server/crm/wa-guard";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/* "Kirim tes" in Isi pesan (#539 PR 2): the saved text, sample data, the staff member's own address. */

const T0 = new Date("2026-10-21T03:00:00Z");
const NONCE = "n0nce-abcdefghijklmnop";

describe("the test send's id", () => {
  it("is one UUID per click, so a double click is one send at the provider", () => {
    const id = styleTestId("m1", NONCE);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(styleTestId("m1", NONCE)).toBe(id);
    expect(styleTestId("m1", `${NONCE}x`)).not.toBe(id);
    expect(styleTestId("m2", NONCE)).not.toBe(id);
  });
});

describe.skipIf(!testDatabaseUrl)("Kirim tes against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  const key = promoStyleKey("lapsed", "santai");
  const info = (): EmailSender => ({
    names: { fallback: "Nostro Cafe", byStore: {} },
    stores: { [menu.storeIds[0]]: { address: "Jl. Tebet Raya 1", phone: "021-111" } },
    firstStoreId: menu.storeIds[0],
    brand: null,
    orderUrl: "https://pesan.servana.example.id/order/nostro",
  });
  const input = (over: Partial<Parameters<typeof sendStyleTest>[2]> = {}) => ({
    merchantId: menu.merchantId,
    merchantSlug: "nostro",
    key,
    channel: "email" as const,
    to: "rani@contoh.test",
    firstName: "Rani Putri",
    nonce: NONCE,
    now: T0,
    emailSender: info(),
    ...over,
  });

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("emails the default text with sample data, marked as a test, with the code card and no unsubscribe link", async () => {
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, input());
    expect(sender.sent).toHaveLength(1);
    const sent = sender.sent[0];
    expect(sent).toMatchObject({ id: styleTestId(menu.merchantId, NONCE), channel: "email", to: "rani@contoh.test", purpose: "transactional" });
    expect(sent.subject?.startsWith("[Tes] ")).toBe(true);
    expect(sent.subject).not.toContain("{{");
    expect(sent.body).toContain("Rani");
    expect(sent.body).not.toContain("{{");
    expect(sent.email?.headers).toEqual({});
    expect(sent.email?.html).toContain(`>${SAMPLE_CODE}</div>`);
    expect(sent.email?.html).not.toContain("/admin/email/berhenti/");
    // The promo's own footer and button, as the customer gets them (QA of #594, #599 S4).
    expect(sent.body).toContain("Kamu menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.");
    expect(sent.email?.html).toContain('href="https://pesan.servana.example.id/order/nostro"');
    expect(sent.email?.html).not.toMatch(/<a [^>]*>Berhenti terima promo/);
    // Not a link, so not drawn as one (QA on #600).
    expect(sent.email?.html).toMatch(/<span class="em-muted" style="color:#[0-9a-fA-F]{6}">Berhenti terima promo<\/span>/);
  });

  it("fills a struk test with an order number, a total and the merchant's own short link, never an empty one", async () => {
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, input({ key: "receipt.order.santai", nonce: "n0nce-receipt-abcdefg", env: { ORDER_BASE_URL: "https://pesan.servana.example.id" } }));
    const text = sender.sent[0].body;
    expect(text).toContain("A-012");
    expect(text).toContain("Rp40.000");
    expect(text).toContain("https://pesan.servana.example.id/order/nostro/s/");
    expect(text).not.toMatch(/\(\)|\{\{|bisa dilihat di\s+ya/);
    expect(sender.sent[0].email?.html).not.toContain("()");
    // The email has the example order's lines, totals and a clickable struk link, not only the sentence.
    const email = sender.sent[0].email!.html;
    expect(email).toContain("Contoh menu 1");
    expect(email).toContain(">Lihat struk</a>");
    expect(sender.sent[0].body).toContain("Total: Rp40.000");
    expect(sender.sent[0].body).toContain("Lihat struk: https://pesan.servana.example.id/order/nostro/s/");
  });

  it("gives a test of an automatic message the account footer, without a button", async () => {
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, input({ key: "auto.first_order.santai", nonce: "n0nce-automatic-abcdef" }));
    expect(sender.sent[0].body).toContain("Email ini dikirim karena kamu pelanggan Nostro Cafe.");
    expect(sender.sent[0].email?.html).not.toContain("Pesan sekarang");
  });

  it("sends what the merchant saved, and a WhatsApp promo with its stop line and the code in bold", async () => {
    await saveStyleText(crm, menu.merchantId, { key, channel: "whatsapp", subject: null, body: "Halo {{nama}}, {{hadiah}}. Salam dari {{cabang}}." }, { provider: "openwa", now: T0 });
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, input({ channel: "whatsapp", to: "+6281234567890", emailSender: info() }));
    const sent = sender.sent[0];
    expect(sent).toMatchObject({ channel: "whatsapp", to: "+6281234567890", subject: null });
    expect(sent.body).toMatch(new RegExp(`^Halo Rani, Gunakan kode \\*${SAMPLE_CODE}\\* untuk potongan Rp10\\.000`));
    expect(sent.body).toContain("Salam dari Nostro Cafe.");
    expect(sent.body.endsWith(PROMO_STOP_LINE)).toBe(true);
  });

  it("gives an automatic message no stop line", async () => {
    const auto = "auto.first_order.santai";
    expect(findStyle(auto)?.purpose).toBe("transactional");
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, input({ key: auto, channel: "whatsapp", to: "+6281234567890" }));
    expect(sender.sent[0].body).not.toContain(PROMO_STOP_LINE);
  });

  it("says the channel is not connected, and sends nothing, when it has no sender", async () => {
    const emailOnly = new FakeMessageSender({ channels: ["email"] });
    await expect(sendStyleTest(crm, emailOnly, input({ channel: "whatsapp", to: "+6281234567890" }))).rejects.toThrow("WhatsApp belum tersambung. Kirim tes bisa dipakai setelah tersambung.");
    await expect(sendStyleTest(crm, null, input())).rejects.toThrow("Email belum tersambung.");
    expect(emailOnly.sent).toHaveLength(0);
  });

  it("refuses an unknown text or a malformed nonce before sending", async () => {
    const sender = new FakeMessageSender();
    await expect(sendStyleTest(crm, sender, input({ key: "promo.nope.santai" }))).rejects.toThrow("tidak dikenal");
    await expect(sendStyleTest(crm, sender, input({ nonce: "x" }))).rejects.toThrow("Muat ulang");
    expect(sender.sent).toHaveLength(0);
  });

  it("spends the hourly count only when a send is attempted (Hermes on #594)", async () => {
    const spend = vi.fn(async () => ({ allowed: true }));
    await expect(sendStyleTest(crm, null, { ...input(), spend })).rejects.toThrow("belum tersambung");
    await expect(sendStyleTest(crm, new FakeMessageSender(), { ...input({ key: "promo.nope.santai" }), spend })).rejects.toThrow("tidak dikenal");
    expect(spend).not.toHaveBeenCalled();
    const sender = new FakeMessageSender();
    await sendStyleTest(crm, sender, { ...input(), spend });
    expect(spend).toHaveBeenCalledTimes(1);
    expect(sender.sent).toHaveLength(1);
    // Over the limit: refused, nothing sent.
    const over = new FakeMessageSender();
    await expect(sendStyleTest(crm, over, { ...input(), spend: async () => ({ allowed: false }) })).rejects.toThrow("Sudah 10 tes dalam satu jam. Coba lagi nanti.");
    expect(over.sent).toHaveLength(0);
  });

  it("counts a test once per nonce and gives it back when the provider refuses it (QA and Hermes on #600)", async () => {
    const { consumeRateOnce, rateAvailable } = await import("@/server/limits");
    const subject = `${menu.merchantId}:user-once`;
    const rule = { limit: 2, windowMs: 3_600_000 };
    const counted = async () => Number((await db.selectFrom("rate_events").select((eb) => eb.fn.countAll<string>().as("n")).where("kind", "=", "style_test_user").where("subject", "=", subject).executeTakeFirstOrThrow()).n);
    const spend = (nonce: string) => () => consumeRateOnce(db, "style_test_user", subject, nonce, rule, T0);
    const refusing: MessageSender = {
      channels: ["email"],
      send: async () => {
        throw new ProviderError("refused", false);
      },
    };
    const sender = new FakeMessageSender();
    const rows: { case: string; run: () => Promise<unknown>; count: number; sent: number }[] = [
      { case: "a first test counts one", run: () => sendStyleTest(crm, sender, { ...input({ nonce: "once-aaaaaaaaaaaaaaaa" }), spend: spend("once-aaaaaaaaaaaaaaaa") }), count: 1, sent: 1 },
      { case: "a retry of the same nonce counts nothing more", run: () => sendStyleTest(crm, sender, { ...input({ nonce: "once-aaaaaaaaaaaaaaaa" }), spend: spend("once-aaaaaaaaaaaaaaaa") }), count: 1, sent: 2 },
      { case: "a provider refusal is given back", run: () => sendStyleTest(crm, refusing, { ...input({ nonce: "once-bbbbbbbbbbbbbbbb" }), spend: spend("once-bbbbbbbbbbbbbbbb") }).catch(() => undefined), count: 1, sent: 2 },
      { case: "a new nonce counts again", run: () => sendStyleTest(crm, sender, { ...input({ nonce: "once-cccccccccccccccc" }), spend: spend("once-cccccccccccccccc") }), count: 2, sent: 3 },
    ];
    for (const row of rows) {
      await row.run();
      expect(await counted(), row.case).toBe(row.count);
      expect(sender.sent, row.case).toHaveLength(row.sent);
    }
    // At the limit a new nonce is refused, and a retry of a counted one still goes through.
    await expect(sendStyleTest(crm, sender, { ...input({ nonce: "once-dddddddddddddddd" }), spend: spend("once-dddddddddddddddd") })).rejects.toThrow("Sudah 10 tes");
    await sendStyleTest(crm, sender, { ...input({ nonce: "once-cccccccccccccccc" }), spend: spend("once-cccccccccccccccc") });
    expect(await counted()).toBe(2);
    expect(await rateAvailable(db, "style_test_user", subject, rule, T0)).toBe(false);
  });

  it("turns a provider refusal into a sentence, without the provider's words", async () => {
    const refusing: MessageSender = {
      channels: ["email"],
      send: async () => {
        throw new ProviderError("Email provider refused the message: invalid key re_xxx", false);
      },
    };
    const error = await sendStyleTest(crm, refusing, input()).catch((e: unknown) => e as Error);
    expect((error as Error).message).toBe("Tes belum terkirim: Email menolak pesannya. Coba lagi nanti.");
  });
});

describe("Kirim tes guards (source)", async () => {
  const { readFileSync } = await import("node:fs");
  const actions = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
  const action = actions.slice(actions.indexOf("export async function sendStyleTestAction"), actions.indexOf("export interface DraftTemplateState"));
  const editor = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/StyleTextEditor.tsx", "utf8");

  it("checks the permission and all stores before anything is sent, and spends the rate only on a send", () => {
    const at = (needle: string) => {
      const i = action.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    expect(at('hasPermission(context.access, "crm.campaign")')).toBeLessThan(at("requireAllStores("));
    expect(at("requireAllStores(")).toBeLessThan(at("await sendStyleTest("));
    // The count is spent inside the send, after its own checks and right before the provider (Hermes on #594).
    expect(action).toContain('spend: () => consumeRateOnce(db, "style_test_user", `${merchantId}:${context.user.userId}`, nonce),');
    const send = readFileSync("src/server/crm/style-test.ts", "utf8");
    expect(send.indexOf("belum tersambung")).toBeLessThan(send.indexOf("input.spend()"));
    expect(send.indexOf("input.spend()")).toBeLessThan(send.indexOf("await sender.send("));
  });

  it("takes the address from the session or the person's own number, never from the browser", () => {
    expect(action).toContain('request.channel === "email" ? context.user.email : await loadOwnWhatsAppNumber(db, merchantId, context.access.membershipId)');
    // Only key, channel and nonce are read from the request.
    expect(action).not.toMatch(/\)\.(to|phone|email|address)\b/);
  });

  it("keeps the editor free of server code", () => {
    expect(editor).not.toMatch(/from "@\/server\//);
  });
});
