import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { addTestCustomer } from "@/server/crm/test-customers";
import { FakeMessageSender, dispatchDueMessages, validateTemplate } from "@/server/crm/messaging";
import {
  DEFAULT_REVIEW_AUDIENCE,
  REVIEW_LINK_FIELD,
  REVIEW_FORBIDDEN_WORDS,
  REVIEW_INVITE_BODY,
  REVIEW_INVITE_DELAY_MS,
  REVIEW_INVITE_RETRY_MS,
  REVIEW_INVITE_WINDOW_MS,
  REVIEW_LINK_EMPTY_WHILE_ON_ERROR,
  REVIEW_LINK_ERROR,
  REVIEW_NEEDS_LINK_ERROR,
  SATISFIED_FROM,
  expireStaleReviewInvites,
  getReviewSettings,
  inviteView,
  invitesForOrders,
  invitesSentSince,
  parseGoogleReviewUrl,
  planReviewInvite,
  runDueReviewInvites,
  saveReviewSettings,
} from "@/server/crm/review-invite";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const { HIGH_RATING, INVITE_UNSENT, listFeedback, submitGuestFeedback } = await import("@/server/feedback/feedback");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 10.00 WIB: inside the promo hours, so the one-hour wait lands at 11.00.
const T0 = new Date("2026-11-10T03:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const LINK = "https://g.page/r/CQx7abc/review";

describe("the review link", () => {
  it("accepts the Google addresses the spec lists, with extra parameters", () => {
    for (const ok of [
      "https://g.page/r/CQx7abc/review",
      "https://maps.app.goo.gl/AbCdEf123",
      "https://g.co/kgs/AbCdEf",
      "https://www.google.com/maps/place/Nostro+Cafe/@-6.2,106.8,17z",
      "https://google.com/maps?cid=123",
      "https://search.google.com/local/writereview?placeid=ChIJabc&hl=id",
    ]) {
      expect(parseGoogleReviewUrl(` ${ok} `)).toBe(new URL(ok).href);
    }
  });

  it("refuses everything else with the one sentence of the spec (Q-ULS-01)", () => {
    for (const bad of [
      "http://g.page/r/CQx7abc/review",
      "https://contoh.com/ulasan",
      "https://www.google.com/search?q=nostro",
      "https://g.page.evil.example/r/x",
      "https://user:pw@g.page/r/x",
      "https://g.page:8443/r/x",
      // A map, a route or a search is not a place; a bare host names nothing (Hermes on #778).
      "https://www.google.com/maps",
      "https://www.google.com/maps/dir/Tebet/Blok+M",
      "https://www.google.com/maps/@-6.2,106.8,17z",
      "https://www.google.com/maps?q=kopi",
      "https://www.google.com/mapsx/place/a",
      "https://g.page/",
      "https://evil-google.com/maps/place/a",
      "https://notg.page/r/x",
      "https://www.google.com.evil.example/maps/place/a",
      "https://g.co/",
      "https://g.co/kgs/",
      "https://g.co/other/x",
      "https://maps.app.goo.gl",
      "https://search.google.com/local/writereview",
      "https://search.google.com/local/reviews?placeid=abc",
      "javascript:alert(1)",
      "g.page/r/x",
      "",
      `https://g.page/r/${"a".repeat(500)}`,
    ]) {
      expect(() => parseGoogleReviewUrl(bad), bad).toThrow(REVIEW_LINK_ERROR);
    }
  });
});

describe("the invite text and its rules", () => {
  it("promises nothing in return for a review (Google's rule, spec 06 criterion 10)", () => {
    for (const word of REVIEW_FORBIDDEN_WORDS) expect(REVIEW_INVITE_BODY.toLowerCase(), word).not.toContain(word);
    // The words of Q-ULS-04 are all covered.
    for (const word of ["hadiah", "poin", "voucher", "cashback", "imbalan", "diskon", "gratis"]) expect(REVIEW_FORBIDDEN_WORDS).toContain(word);
    expect(() => validateTemplate({ name: "Ajakan ulasan Google", channel: "whatsapp", purpose: "marketing", subject: null, body: REVIEW_INVITE_BODY })).not.toThrow();
  });

  it("invites ratings 4-5 only by default for a merchant who has not chosen (owner, 5 Nov 2026; a saved choice is untouched), and the 4-5 threshold is the one the guest's own screen uses (ADR-094)", () => {
    expect(DEFAULT_REVIEW_AUDIENCE).toBe("satisfied");
    expect(readFileSync("db/migrations/0128_crm_review_invites.sql", "utf8")).toMatch(/audience\s+text\s+NOT NULL DEFAULT 'all'/);
    expect(SATISFIED_FROM).toBe(HIGH_RATING);
    expect(REVIEW_INVITE_DELAY_MS).toBe(HOUR);
    expect(REVIEW_INVITE_WINDOW_MS).toBe(24 * HOUR);
  });

  it("has no way to send on its own: it only writes crm_messages rows for the existing queue (ADR-094)", () => {
    const source = readFileSync("src/server/crm/review-invite.ts", "utf8");
    expect(source).not.toMatch(/\.send\(|configuredSender|chooseSender|openwa|fetch\(|resend/i);
    // The CRM clock decides and closes invites before it dispatches; the rating screen only plans.
    const maintenance = readFileSync("src/server/crm/maintenance.ts", "utf8");
    expect(maintenance.indexOf("runDueReviewInvites")).toBeGreaterThan(0);
    expect(maintenance.indexOf("runDueReviewInvites")).toBeLessThan(maintenance.indexOf('step("dispatch"'));
    expect(maintenance.indexOf("expireStaleReviewInvites")).toBeLessThan(maintenance.indexOf('step("dispatch"'));
  });

  it("says what happened to an invite in the words of the Studio column", () => {
    const view = (over: Partial<Parameters<typeof inviteView>[0]>) =>
      inviteView({ state: "queued", reason: null, message_status: "queued", message_reason: null, sent_at: null, ...over });
    const sent = new Date("2026-11-10T04:00:00Z");
    expect(view({ message_status: "delivered", sent_at: sent })).toEqual({ status: "sent", note: "", sentAt: sent });
    expect(view({}).status).toBe("waiting");
    expect(view({ state: "pending", message_status: null }).status).toBe("waiting");
    expect(view({ message_status: "suppressed", message_reason: "promo_expired" })).toMatchObject({ status: "expired", note: "tertahan lebih dari 24 jam, tidak dikirim" });
    expect(view({ message_status: "suppressed", message_reason: "no_consent" })).toMatchObject({ status: "skipped", note: "tamu belum setuju terima promo" });
    expect(view({ state: "skipped", reason: "audience", message_status: null })).toMatchObject({ status: "skipped", note: "tidak ada ajakan untuk nilai 1-3" });
    expect(view({ state: "skipped", reason: "promo_cap", message_status: null }).note).toBe("sudah dapat promo minggu ini");
    expect(view({ state: "skipped", reason: "phone_unconfirmed", message_status: null }).note).toBe("nomor belum dikonfirmasi tamu");
    expect(view({ state: "skipped", reason: "recent_invite", message_status: null }).note).toBe("sudah diajak ulas dalam 90 hari");
  });
});

describe.skipIf(!testDatabaseUrl)("Ajakan ulasan Google (#406) against PostgreSQL", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let menu: Menu;
  let other: Menu;
  let seq = 0;
  const storeIds = () => new Set(menu.storeIds);

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
    menu = await seedMerchant(db, "ulasan-a");
    other = await seedMerchant(db, "ulasan-b");
  });
  afterAll(async () => db?.destroy());
  afterEach(() => {
    delete process.env.CRM_MESSAGE_SENDER;
  });

  /** A guest with a confirmed number and WhatsApp promo consent, as a checkout with an OTP leaves one. */
  async function guest(m: Menu, over: { consent?: boolean; verified?: boolean; storeIndex?: number } = {}) {
    const n = ++seq;
    const when = at(-30 * DAY);
    const orderId = crypto.randomUUID();
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(m, { orderId, phone: `0818${String(n).padStart(8, "0")}`, name: `Tamu Ulasan ${n}`, lines: [{ dish: "Kopi Susu" }], at: when, storeIndex: over.storeIndex ?? 0 }),
      when,
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    const customerId = r.customerId!;
    if (over.verified ?? true) await c.updateTable("crm_identities").set({ verified_at: when }).where("customer_id", "=", customerId).execute();
    if (over.consent ?? true) await recordConsent(c, m.merchantId, customerId, "whatsapp", true, "checkout", null, when);
    return { customerId, orderId };
  }

  /** A new order of the same guest, as a second visit. */
  async function visit(m: Menu, customerId: string, when: Date, storeIndex = 0) {
    const orderId = crypto.randomUUID();
    const phone = (await c.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow()).value;
    await applyOrderSnapshot(c, orderSnapshot(m, { orderId, phone, lines: [{ dish: "Kopi Susu" }], at: when, storeIndex }), when, { rewardOnSale: ALWAYS_ON_SALE });
    return orderId;
  }

  const turnOn = (m: Menu, audience = "all") => saveReviewSettings(c, m.merchantId, { enabled: true, audience, links: { [m.storeIds[0]]: LINK } }, new Set(m.storeIds), at(-DAY));
  const rate = (m: Menu, orderId: string, rating: number, when = T0, storeIndex = 0) =>
    planReviewInvite(c, { merchantId: m.merchantId, storeId: m.storeIds[storeIndex], orderId, rating, now: when });
  const invite = (m: Menu, orderId: string) =>
    c.selectFrom("crm_review_invites").selectAll().where("merchant_id", "=", m.merchantId).where("order_id", "=", orderId).executeTakeFirstOrThrow();
  const messageOf = async (m: Menu, orderId: string) =>
    c.selectFrom("crm_messages").selectAll().where("merchant_id", "=", m.merchantId).where("dedupe_key", "=", `review:${orderId}`).executeTakeFirst();
  const tick = (when: Date) => runDueReviewInvites(c, when, async () => ({ fallback: "Nostro Cafe", byStore: {} }));
  const reset = async (m: Menu) => {
    await c.deleteFrom("crm_review_invites").where("merchant_id", "=", m.merchantId).execute();
    // Messages queued by an earlier case would be sent by this one's dispatch.
    await c.deleteFrom("crm_messages").where("merchant_id", "=", m.merchantId).where("status", "=", "queued").execute();
    await c.deleteFrom("crm_review_links").where("merchant_id", "=", m.merchantId).execute();
    await c.deleteFrom("crm_review_settings").where("merchant_id", "=", m.merchantId).execute();
  };

  describe("the Ulasan Google card", () => {
    it("starts off, invites ratings 4-5 only, and cannot be switched on without a link", async () => {
      await reset(menu);
      expect(await getReviewSettings(c, menu.merchantId)).toEqual({ enabled: false, audience: "satisfied", links: {} });
      await expect(saveReviewSettings(c, menu.merchantId, { enabled: true, audience: "satisfied", links: {} }, storeIds())).rejects.toThrow(REVIEW_NEEDS_LINK_ERROR);
      await expect(saveReviewSettings(c, menu.merchantId, { enabled: true, audience: "satisfied", links: { [menu.storeIds[0]]: "  " } }, storeIds())).rejects.toThrow(REVIEW_NEEDS_LINK_ERROR);
      expect((await getReviewSettings(c, menu.merchantId)).enabled).toBe(false);
    });

    it("saves nothing when one link is wrong, and keeps the switch as it was", async () => {
      await reset(menu);
      await turnOn(menu);
      await expect(
        saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "all", links: { [menu.storeIds[0]]: "https://g.page/r/baru", [menu.storeIds[1]]: "https://contoh.com/ulasan" } }, storeIds()),
      ).rejects.toThrow(REVIEW_LINK_ERROR);
      expect(await getReviewSettings(c, menu.merchantId)).toEqual({ enabled: true, audience: "all", links: { [menu.storeIds[0]]: LINK } });
    });

    it("marks every refused link by field, whatever its sentence says, and leaves other refusals unmarked (#878)", async () => {
      await reset(menu);
      const refused = async (input: Parameters<typeof saveReviewSettings>[2], ids = storeIds()) => saveReviewSettings(c, menu.merchantId, input, ids).catch((error: unknown) => error);
      const links = (url: string) => ({ [menu.storeIds[0]]: url });
      expect(await refused({ enabled: false, audience: "all", links: links("https://contoh.com/ulasan") })).toMatchObject({ field: REVIEW_LINK_FIELD });
      expect(await refused({ enabled: true, audience: "all", links: {} })).toMatchObject({ field: REVIEW_LINK_FIELD });
      await turnOn(menu);
      expect(await refused({ enabled: true, audience: "all", links: links("") })).toMatchObject({ field: REVIEW_LINK_FIELD });
      // The branch name in the sentence keeps the field.
      expect(await refused({ enabled: false, audience: "all", links: links("bukan link"), storeNames: new Map([[menu.storeIds[0], "Tebet"]]) })).toMatchObject({ field: REVIEW_LINK_FIELD });
      // An unknown audience or branch is not about a link.
      expect((await refused({ enabled: false, audience: "semua-orang", links: {} })) as { field?: string }).toHaveProperty("field", undefined);
      expect((await refused({ enabled: false, audience: "all", links: { [other.storeIds[0]]: LINK } })) as { field?: string }).toHaveProperty("field", undefined);
    });

    it("names the branch whose link it refused, so a card with several links says which one (#878)", async () => {
      await reset(menu);
      const names = new Map([[menu.storeIds[0], "Tebet"], [menu.storeIds[1], "Indy Bintaro"]]);
      await expect(
        saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "all", links: { [menu.storeIds[0]]: LINK, [menu.storeIds[1]]: "https://contoh.com/ulasan" }, storeNames: names }, storeIds()),
      ).rejects.toThrow(`Link cabang Indy Bintaro: ${REVIEW_LINK_ERROR}`);
    });

    it("refuses to blank the last link while the switch is on, with the spec's sentence (Q-ULS-03)", async () => {
      await reset(menu);
      await turnOn(menu);
      await expect(saveReviewSettings(c, menu.merchantId, { enabled: true, audience: "satisfied", links: { [menu.storeIds[0]]: "" } }, storeIds())).rejects.toThrow(REVIEW_LINK_EMPTY_WHILE_ON_ERROR);
      // Switching off first lets the link go.
      await saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "satisfied", links: { [menu.storeIds[0]]: "" } }, storeIds());
      expect(await getReviewSettings(c, menu.merchantId)).toMatchObject({ enabled: false, links: {} });
    });

    it("takes only this merchant's stores and a known audience", async () => {
      await reset(menu);
      await expect(saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "satisfied", links: { [other.storeIds[0]]: LINK } }, storeIds())).rejects.toThrow("Cabang tidak ditemukan");
      await expect(saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "semua-orang", links: {} }, storeIds())).rejects.toThrow("Pilih siapa yang diajak");
      expect(await c.selectFrom("crm_review_links").select("store_id").where("merchant_id", "=", menu.merchantId).execute()).toEqual([]);
    });
  });

  describe("when a guest rates", () => {
    it("writes nothing while the switch is off (D9: a merchant's existing guests see no change)", async () => {
      await reset(menu);
      const { orderId } = await guest(menu);
      expect(await rate(menu, orderId, 5)).toBe("off");
      expect(await c.selectFrom("crm_review_invites").select("id").where("merchant_id", "=", menu.merchantId).execute()).toEqual([]);
    });

    it("with \"Nilai 4-5 saja\" chosen, plans 4 and 5 and records 1-3 as not invited (criteria 3 and 5)", async () => {
      await reset(menu);
      await turnOn(menu, "satisfied");
      const results: Record<number, string> = {};
      for (const rating of [1, 2, 3, 4, 5]) {
        const { orderId } = await guest(menu);
        results[rating] = await rate(menu, orderId, rating);
        const row = await invite(menu, orderId);
        expect(row.state).toBe(rating >= 4 ? "pending" : "skipped");
        expect(row.reason).toBe(rating >= 4 ? null : "audience");
        expect(row.due_at.getTime() - T0.getTime()).toBe(HOUR);
        expect(row.expires_at.getTime() - T0.getTime()).toBe(24 * HOUR);
      }
      expect(results).toEqual({ 1: "skipped", 2: "skipped", 3: "skipped", 4: "pending", 5: "pending" });
    });

    it("invites every rating by default, 1 to 5, and keeps a saved \"4-5 saja\" choice", async () => {
      await reset(menu);
      await turnOn(menu, "all");
      for (const rating of [1, 2, 3, 4, 5]) {
        const { orderId } = await guest(menu);
        expect(await rate(menu, orderId, rating)).toBe("pending");
        expect((await invite(menu, orderId)).state).toBe("pending");
      }
      await saveReviewSettings(c, menu.merchantId, { enabled: true, audience: "satisfied", links: {} }, storeIds());
      expect((await getReviewSettings(c, menu.merchantId)).audience).toBe("satisfied");
    });

    it("records a branch without a link as not sent, not as an error (Q-ULS-03)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu, { storeIndex: 1 });
      expect(await rate(menu, orderId, 5, T0, 1)).toBe("skipped");
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "link_missing" });
    });

    it("keeps one invite per order however often the rating is planned (criterion 7)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      await rate(menu, orderId, 5, at(5 * HOUR));
      await rate(menu, orderId, 1, at(6 * HOUR));
      expect(await c.selectFrom("crm_review_invites").select("id").where("order_id", "=", orderId).execute()).toHaveLength(1);
      expect((await invite(menu, orderId)).rating).toBe(5);
    });
  });

  describe("the CRM clock", () => {
    it("queues one WhatsApp promo an hour after the rating, and not before (criterion 3)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      expect(await tick(at(HOUR - 1000))).toBe(0);
      expect(await messageOf(menu, orderId)).toBeUndefined();
      expect(await tick(at(HOUR))).toBe(1);
      // Running again changes nothing: the order's key holds.
      expect(await tick(at(HOUR + 60_000))).toBe(0);
      const message = await messageOf(menu, orderId);
      expect(message).toMatchObject({ channel: "whatsapp", purpose: "marketing", status: "queued" });
      expect(message!.body).toMatch(new RegExp(`^Halo Kak \\S+, terima kasih sudah mampir ke Nostro Cafe\\. Kalau berkenan, boleh bantu ulas kami di Google\\? ${LINK.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`));
      expect(await invite(menu, orderId)).toMatchObject({ state: "queued", message_id: message!.id, reason: null });
    });

    it("sends it through the existing queue to a fake sender only, with the stop line, and counts it (criteria 3, 8; Q-ULS-05)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId, customerId } = await guest(menu);
      await rate(menu, orderId, 4);
      await tick(at(HOUR));
      const sender = new FakeMessageSender({ channels: ["whatsapp"] });
      expect((await dispatchDueMessages(c, sender, at(HOUR + 60_000))).sent).toBe(1);
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]).toMatchObject({ channel: "whatsapp", purpose: "marketing" });
      expect(sender.sent[0].body).toContain(LINK);
      expect(sender.sent[0].body).toMatch(/Balas BERHENTI/);
      const view = (await invitesForOrders(c, menu.merchantId, [orderId])).get(orderId)!;
      expect(view.status).toBe("sent");
      expect(await invitesSentSince(c, menu.merchantId, at(-DAY), null)).toBeGreaterThanOrEqual(1);
      expect(await invitesSentSince(c, menu.merchantId, at(2 * HOUR), null)).toBe(0);
      // Another merchant sees none of it, and a manager of the other branch counts none.
      expect(await invitesSentSince(c, other.merchantId, at(-DAY), null)).toBe(0);
      expect(await invitesSentSince(c, menu.merchantId, at(-DAY), [menu.storeIds[1]])).toBe(0);
      expect(await invitesSentSince(c, menu.merchantId, at(-DAY), [])).toBe(0);
      expect((await invitesForOrders(c, other.merchantId, [orderId])).size).toBe(0);
      void customerId;
    });

    it("does not invite a guest who never agreed to promos, and says why (criterion 4)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu, { consent: false });
      await rate(menu, orderId, 5);
      expect(await tick(at(HOUR))).toBe(0);
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "no_consent" });
      expect(inviteView({ ...(await invite(menu, orderId)), message_status: "suppressed", message_reason: "no_consent", sent_at: null })).toMatchObject({ status: "skipped", note: "tamu belum setuju terima promo" });
    });

    it("does not invite a number the guest never confirmed (Q-ULS-07)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu, { verified: false });
      await rate(menu, orderId, 5);
      await tick(at(HOUR));
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "phone_unconfirmed" });
      expect(await messageOf(menu, orderId)).toBeUndefined();
    });

    it("leaves a rating with no known guest unsent (no_customer)", async () => {
      await reset(menu);
      await turnOn(menu);
      const stranger = crypto.randomUUID();
      await rate(menu, stranger, 5);
      await tick(at(HOUR));
      expect(await invite(menu, stranger)).toMatchObject({ state: "skipped", reason: "no_customer" });
    });

    it("never invites a test customer, who is not counted either (Q-ULS-11)", async () => {
      await reset(menu);
      await turnOn(menu);
      const customerId = await addTestCustomer(c, menu.merchantId, { name: "Tamu Uji", phone: "081200000099", email: "uji@contoh.test", whatsappConsent: true, emailConsent: false }, null, at(-DAY));
      const orderId = crypto.randomUUID();
      await c
        .insertInto("crm_orders")
        .values({ merchant_id: menu.merchantId, customer_id: customerId, source_order_id: orderId, store_id: menu.storeIds[0], order_no: "U-1", source: "web", channel: "takeaway", status: "completed", payment_status: "paid", ordered_at: at(-DAY) })
        .execute();
      await rate(menu, orderId, 5);
      await tick(at(HOUR));
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "test_customer" });
      expect(await messageOf(menu, orderId)).toBeUndefined();
    });

    it("drops an invite whose switch was turned off before its hour came", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      await saveReviewSettings(c, menu.merchantId, { enabled: false, audience: "satisfied", links: {} }, storeIds());
      await tick(at(HOUR));
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "switched_off" });
    });

    it("holds an invite for a guest who had a promo this week, and lets it go once the week ends inside the window (criterion 6, Q-ULS-09)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId, customerId } = await guest(menu);
      // A promo queued 6.5 days before the rating: the 7-day cap ends 12 hours after it.
      await c
        .insertInto("crm_messages")
        .values({
          merchant_id: menu.merchantId,
          customer_id: customerId,
          template_id: (await c.selectFrom("crm_message_templates").select("id").where("merchant_id", "=", menu.merchantId).executeTakeFirst())?.id ?? (await makeTemplate(menu)),
          channel: "whatsapp",
          purpose: "marketing",
          to_address: "+628100000000",
          body: "promo lama",
          dedupe_key: `promo-lama-${orderId}`,
          status: "sent",
          sent_at: at(-6.5 * DAY),
          created_at: at(-6.5 * DAY),
        })
        .execute();
      await rate(menu, orderId, 5);
      expect(await tick(at(HOUR))).toBe(0);
      expect((await invite(menu, orderId)).state).toBe("pending");
      expect(await tick(at(13 * HOUR))).toBe(1);
      expect((await invite(menu, orderId)).state).toBe("queued");
    });

    it("does not let held invites starve a newer one: a held invite waits a quarter of an hour, never past its expiry (review 5754650341)", async () => {
      await reset(menu);
      await turnOn(menu);
      const held = await guest(menu);
      await c
        .insertInto("crm_messages")
        .values({
          merchant_id: menu.merchantId,
          customer_id: held.customerId,
          template_id: await makeTemplate(menu),
          channel: "whatsapp",
          purpose: "marketing",
          to_address: "+628100000002",
          body: "promo tadi",
          dedupe_key: `promo-tadi-${held.orderId}`,
          status: "sent",
          sent_at: at(-2 * DAY),
          created_at: at(-2 * DAY),
        })
        .execute();
      await rate(menu, held.orderId, 5, T0);
      const fresh = await guest(menu);
      await rate(menu, fresh.orderId, 5, new Date(T0.getTime() + 5 * 60_000));
      // Room for one decision per run: the held invite is the older, so it goes first and is held.
      const run = (when: Date) => runDueReviewInvites(c, when, async () => ({ fallback: "Nostro Cafe", byStore: {} }), 1);
      const now = at(2 * HOUR);
      expect(await run(now)).toBe(0);
      const after = await invite(menu, held.orderId);
      expect(after.state).toBe("pending");
      expect(after.due_at.getTime()).toBe(now.getTime() + REVIEW_INVITE_RETRY_MS);
      // The next run, still one at a time, reaches the newer invite.
      expect(await run(now)).toBe(1);
      expect((await invite(menu, fresh.orderId)).state).toBe("queued");
      // Near the end of the window the wait is cut at the expiry, not pushed past it.
      await run(new Date(after.expires_at.getTime() - 60_000));
      expect((await invite(menu, held.orderId)).due_at.getTime()).toBeLessThanOrEqual(after.expires_at.getTime());
    });

    it("gives up with \"sudah dapat promo minggu ini\" when the cap outlasts the 24 hours (criterion 6)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId, customerId } = await guest(menu);
      await c
        .insertInto("crm_messages")
        .values({
          merchant_id: menu.merchantId,
          customer_id: customerId,
          template_id: await makeTemplate(menu),
          channel: "whatsapp",
          purpose: "marketing",
          to_address: "+628100000001",
          body: "promo kemarin",
          dedupe_key: `promo-kemarin-${orderId}`,
          status: "sent",
          sent_at: at(-DAY),
          created_at: at(-DAY),
        })
        .execute();
      await rate(menu, orderId, 5);
      expect(await tick(at(HOUR))).toBe(0);
      expect((await invite(menu, orderId)).state).toBe("pending");
      expect(await tick(at(24 * HOUR))).toBe(0);
      const row = await invite(menu, orderId);
      expect(row).toMatchObject({ state: "skipped", reason: "promo_cap" });
      expect(inviteView({ ...row, message_status: null, message_reason: null, sent_at: null }).note).toBe("sudah dapat promo minggu ini");
    });

    it("invites a guest at most once per branch in 90 days, then again after (Q-ULS-10)", async () => {
      await reset(menu);
      await turnOn(menu);
      const first = await guest(menu);
      await rate(menu, first.orderId, 5);
      await tick(at(HOUR));
      // A week and a day later the promo cap is over, the 90-day rule is not.
      const secondOrder = await visit(menu, first.customerId, at(7 * DAY));
      await rate(menu, secondOrder, 5, at(8 * DAY));
      await tick(at(8 * DAY + HOUR));
      expect(await invite(menu, secondOrder)).toMatchObject({ state: "skipped", reason: "recent_invite" });
      const third = await visit(menu, first.customerId, at(90 * DAY));
      await rate(menu, third, 5, at(91 * DAY));
      await tick(at(91 * DAY + HOUR));
      expect((await invite(menu, third)).state).toBe("queued");
    });

    it("lets a withdrawn consent (BERHENTI) cancel an invite that is still queued (criterion 8)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId, customerId } = await guest(menu);
      await rate(menu, orderId, 5);
      await tick(at(HOUR));
      await recordConsent(c, menu.merchantId, customerId, "whatsapp", false, "unsubscribe", null, at(HOUR + 60_000));
      const sender = new FakeMessageSender({ channels: ["whatsapp"] });
      await dispatchDueMessages(c, sender, at(HOUR + 120_000));
      expect(sender.sent).toEqual([]);
      expect(await messageOf(menu, orderId)).toMatchObject({ status: "suppressed", suppressed_reason: "no_consent" });
      expect((await invitesForOrders(c, menu.merchantId, [orderId])).get(orderId)).toMatchObject({ status: "skipped", note: "tamu belum setuju terima promo" });
    });

    it("lets an invite that waited more than 24 hours lapse instead of going late (\"Hangus\")", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      await tick(at(HOUR));
      expect(await expireStaleReviewInvites(c, at(24 * HOUR - 1000))).toBe(0);
      expect(await expireStaleReviewInvites(c, at(24 * HOUR))).toBe(1);
      expect(await messageOf(menu, orderId)).toMatchObject({ status: "suppressed", suppressed_reason: "promo_expired" });
      // The invite row follows the message in the same step (review 5755466611): it no longer reads "queued".
      expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "promo_expired" });
      expect(inviteView({ ...(await invite(menu, orderId)), message_status: null, message_reason: null, sent_at: null })).toMatchObject({ status: "expired" });
      const sender = new FakeMessageSender({ channels: ["whatsapp"] });
      await dispatchDueMessages(c, sender, at(25 * HOUR));
      expect(sender.sent).toEqual([]);
      expect((await invitesForOrders(c, menu.merchantId, [orderId])).get(orderId)).toMatchObject({ status: "expired" });
    });

    it("leaves a message the sender already claimed, and its invite, alone when the window ends", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      await tick(at(HOUR));
      await c.updateTable("crm_messages").set({ claimed_at: at(24 * HOUR - 5000) }).where("dedupe_key", "=", `review:${orderId}`).execute();
      expect(await expireStaleReviewInvites(c, at(24 * HOUR))).toBe(0);
      expect((await invite(menu, orderId)).state).toBe("queued");
    });

    it("the Studio preview ends with the stop line exactly as the pipeline appends it", () => {
      const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/feedback/page.tsx", "utf8");
      expect(page).toContain("REVIEW_INVITE_BODY.replace(");
      expect(page).toContain("withStopLine(inviteSample)");
      expect(page).not.toContain("Balas BERHENTI");
    });

    it("queues nothing while WhatsApp has no sender, and lets the invite lapse as not sent", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      await rate(menu, orderId, 5);
      process.env.CRM_MESSAGE_SENDER = "off";
      vi.stubEnv("NODE_ENV", "production");
      try {
        expect(await tick(at(HOUR))).toBe(0);
        expect((await invite(menu, orderId)).state).toBe("pending");
        expect(await tick(at(24 * HOUR))).toBe(0);
        expect(await invite(menu, orderId)).toMatchObject({ state: "skipped", reason: "no_sender" });
        expect(await messageOf(menu, orderId)).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("keeps merchants apart: one merchant's switch and links do not invite another's guests (D1)", async () => {
      await reset(menu);
      await reset(other);
      await turnOn(menu);
      const foreign = await guest(other);
      expect(await rate(other, foreign.orderId, 5)).toBe("off");
      expect(await c.selectFrom("crm_review_invites").select("id").where("merchant_id", "=", other.merchantId).execute()).toEqual([]);
    });
  });

  describe("from the guest's rating", () => {
    const completedOrder = async (m: Menu) =>
      (
        await db
          .insertInto("orders")
          .values({
            merchant_id: m.merchantId,
            store_id: m.storeIds[0],
            source: "web",
            channel: "takeaway",
            business_date: "2026-11-10",
            order_no: `W-${++seq}`,
            status: "completed",
            payment_status: "paid",
            subtotal: 38000,
            grand_total: 42000,
            rounding_mode: "none",
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;

    it("plans exactly one invite when the rating is saved, and none for a second try", async () => {
      await reset(menu);
      await turnOn(menu, "satisfied");
      const high = await completedOrder(menu);
      const low = await completedOrder(menu);
      await submitGuestFeedback(db, "ulasan-a", high, { rating: 5, comment: null, contact: null }, T0);
      await expect(submitGuestFeedback(db, "ulasan-a", high, { rating: 5, comment: null, contact: null }, T0)).rejects.toMatchObject({ code: "already_submitted" });
      await submitGuestFeedback(db, "ulasan-a", low, { rating: 2, comment: "Lama.", contact: null }, T0);
      expect(await invite(menu, high)).toMatchObject({ state: "pending", rating: 5 });
      expect(await invite(menu, low)).toMatchObject({ state: "skipped", reason: "audience" });
      expect(await c.selectFrom("crm_review_invites").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(2);
    });

    it("lists as \"Ajakan belum terkirim\" exactly the ratings whose invite waits, in this merchant and the staff member's branches (#878)", async () => {
      await reset(menu);
      await reset(other);
      const both = { [menu.storeIds[0]]: LINK, [menu.storeIds[1]]: "https://g.page/r/CQx7second/review" };
      await saveReviewSettings(c, menu.merchantId, { enabled: true, audience: "all", links: both }, storeIds(), at(-DAY));
      await turnOn(other);
      // A guest with a CRM profile, a completed order of the given branch and a saved rating of 5.
      const rated = async (m: Menu, slug: string, storeIndex = 0) => {
        const { orderId } = await guest(m, { storeIndex });
        await db
          .insertInto("orders")
          .values({
            id: orderId,
            merchant_id: m.merchantId,
            store_id: m.storeIds[storeIndex],
            source: "web",
            channel: "takeaway",
            business_date: "2026-11-10",
            order_no: `W-${++seq}`,
            status: "completed",
            payment_status: "paid",
            subtotal: 38000,
            grand_total: 42000,
            rounding_mode: "none",
          })
          .execute();
        await submitGuestFeedback(db, slug, orderId, { rating: 5, comment: null, contact: null }, T0);
        return orderId;
      };
      // Three invites reach the queue: one still queued, one whose message failed, one that was suppressed.
      const [queued, failed, suppressed] = [await rated(menu, "ulasan-a"), await rated(menu, "ulasan-a"), await rated(menu, "ulasan-a")];
      expect(await tick(at(HOUR))).toBe(3);
      await c.updateTable("crm_messages").set({ status: "failed" }).where("dedupe_key", "=", `review:${failed}`).execute();
      await c.updateTable("crm_messages").set({ status: "suppressed", suppressed_reason: "no_consent" }).where("dedupe_key", "=", `review:${suppressed}`).execute();
      // One was held back by the CRM before it was queued.
      const held = await rated(menu, "ulasan-a");
      await c.updateTable("crm_review_invites").set({ state: "skipped", reason: "no_consent" }).where("order_id", "=", held).execute();
      // Still pending: one in each branch of this merchant, one in another merchant.
      const pendingTebet = await rated(menu, "ulasan-a");
      const pendingOther = await rated(menu, "ulasan-a", 1);
      const foreign = await rated(other, "ulasan-b");
      const ids = async (m: Menu, scope: string[] | null) => (await listFeedback(db, m.merchantId, { invite: INVITE_UNSENT }, scope, { page: 1, pageSize: 25 })).items.map((row) => row.orderId).sort();
      expect(await ids(menu, null)).toEqual([queued, pendingTebet, pendingOther].sort());
      expect(await ids(menu, [menu.storeIds[1]])).toEqual([pendingOther]);
      expect(await ids(menu, [menu.storeIds[0]])).toEqual([queued, pendingTebet].sort());
      expect(await ids(menu, [])).toEqual([]);
      expect(await ids(other, null)).toEqual([foreign]);
      expect((await listFeedback(db, menu.merchantId, { invite: INVITE_UNSENT }, null, { page: 1, pageSize: 25 })).total).toBe(3);
      // The filter's meaning is the status the list shows: every listed rating reads "Belum", no other does.
      const shown = await invitesForOrders(c, menu.merchantId, [queued, failed, suppressed, held, pendingTebet, pendingOther]);
      const waiting = [...shown].filter(([, view]) => view.status === "waiting").map(([id]) => id).sort();
      expect(waiting).toEqual(await ids(menu, null));
    });

    it("plans one invite when two requests rate the same order at the same moment, without an error (review 5758855023)", async () => {
      await reset(menu);
      await turnOn(menu);
      const { orderId } = await guest(menu);
      const results = await Promise.all([rate(menu, orderId, 5), rate(menu, orderId, 5), rate(menu, orderId, 5)]);
      expect(results).toEqual(["pending", "pending", "pending"]);
      expect(await c.selectFrom("crm_review_invites").select("id").where("merchant_id", "=", menu.merchantId).where("order_id", "=", orderId).execute()).toHaveLength(1);
      expect(readFileSync("src/server/crm/review-invite.ts", "utf8")).toMatch(/\.onConflict\(\(oc\) => oc\.columns\(\["merchant_id", "order_id"\]\)\.doNothing\(\)\)/);
    });

    it("plans nothing while the switch is off", async () => {
      await reset(menu);
      const order = await completedOrder(menu);
      await submitGuestFeedback(db, "ulasan-a", order, { rating: 5, comment: null, contact: null }, T0);
      expect(await c.selectFrom("crm_review_invites").select("id").where("merchant_id", "=", menu.merchantId).execute()).toEqual([]);
    });

    it("never costs the guest the rating: planning is wrapped, and the rating is saved first", () => {
      const source = readFileSync("src/server/feedback/feedback.ts", "utf8");
      expect(source).toMatch(/try \{\s*await planReviewInvite[\s\S]*?\} catch \(error\) \{\s*captureServerError/);
      expect(source.indexOf(".insertInto(\"order_feedback\")")).toBeLessThan(source.indexOf("planReviewInvite(crmDb(db)"));
    });
  });

  async function makeTemplate(m: Menu): Promise<string> {
    return (
      await c
        .insertInto("crm_message_templates")
        .values({ merchant_id: m.merchantId, name: `Promo lama ${++seq}`, channel: "whatsapp", purpose: "marketing", body: "Halo {{nama}}" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }
});
