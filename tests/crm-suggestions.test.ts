import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { runDueCampaigns, saveTemplate } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { birthdayDays, parseSegmentRules } from "@/server/crm/segments";
import {
  cancelSuggestionSend,
  REWARD_MIN_ORDERS,
  SUGGESTION_RULES,
  defaultPromoReward,
  dismissSuggestion,
  getSuggestion,
  listSuggestions,
  POINTS_REMINDER_DAYS,
  previewParts,
  refreshSuggestions,
  sendSuggestion,
  switchOnPointsReminder,
} from "@/server/crm/suggestions";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

describe("default suggestion reward (decision 6 of #400)", () => {
  const reward = (median: number, count = REWARD_MIN_ORDERS) => defaultPromoReward({ count, median });

  it("is 10% of the median rounded half up to Rp5.000, between Rp5.000 and Rp25.000", () => {
    expect(reward(100_000)).toEqual({ amount: 10_000, minSpend: 100_000, validDays: 14, fromOrders: true });
    // 7.500 is exactly half way: up to 10.000.
    expect(reward(75_000).amount).toBe(10_000);
    expect(reward(74_999).amount).toBe(5_000);
    expect(reward(124_999).amount).toBe(10_000);
    expect(reward(125_000).amount).toBe(15_000);
    // Never below Rp5.000, never above Rp25.000.
    expect(reward(20_000).amount).toBe(5_000);
    expect(reward(400_000).amount).toBe(25_000);
  });

  it("asks a minimum spend of the median rounded down to Rp5.000, in whole rupiah", () => {
    expect(reward(74_999).minSpend).toBe(70_000);
    expect(reward(52_500).minSpend).toBe(50_000);
    for (const median of [31_337, 58_250, 99_999, 250_001]) {
      const r = reward(median);
      expect(Number.isInteger(r.amount) && Number.isInteger(r.minSpend)).toBe(true);
      expect(r.amount % 5_000).toBe(0);
      expect(r.minSpend % 5_000).toBe(0);
      expect(r.minSpend).toBeLessThanOrEqual(median);
    }
  });

  it("falls back to Rp10.000 off Rp30.000 with fewer than 30 orders or no median", () => {
    const fallback = { amount: 10_000, minSpend: 30_000, validDays: 14, fromOrders: false };
    expect(reward(200_000, REWARD_MIN_ORDERS - 1)).toEqual(fallback);
    expect(reward(0, 500)).toEqual(fallback);
  });
});

describe("message preview", () => {
  it("highlights what was filled in and keeps the rest as written", () => {
    expect(previewParts("Halo {{nama}}, dari {{cabang}}. {{hadiah}}.", { nama: "Rina", cabang: "Nostro Tebet", hadiah: "Gunakan kode •••" })).toEqual([
      { text: "Halo ", filled: false },
      { text: "Rina", filled: true },
      { text: ", dari ", filled: false },
      { text: "Nostro Tebet", filled: true },
      { text: ". ", filled: false },
      { text: "Gunakan kode •••", filled: true },
      { text: ".", filled: false },
    ]);
  });

  it("does not greet a guest with no name as Kak Kak", () => {
    expect(previewParts("Halo Kak {{nama}}, dari {{cabang}}.", { nama: "Kak", cabang: "Nostro" }).map((p) => p.text).join("")).toBe("Halo Kak, dari Nostro.");
  });

  it("leaves a variable it has no value for visible, never blank", () => {
    expect(previewParts("{{nama}} {{tier}}", { nama: "Rina" })).toEqual([
      { text: "Rina", filled: true },
      { text: " ", filled: false },
      { text: "{{tier}}", filled: false },
    ]);
  });
});

describe("suggestion groups", () => {
  it("are valid segment rules", () => {
    for (const rules of Object.values(SUGGESTION_RULES)) expect(parseSegmentRules(rules)).toEqual(rules);
  });

  it("refuses birthday and points windows out of range", () => {
    expect(() => parseSegmentRules({ birthdayWithinDays: 32 })).toThrow();
    expect(() => parseSegmentRules({ pointsExpiringWithinDays: 0 })).toThrow(/1 sampai 90/);
    expect(() => parseSegmentRules({ pointsExpiringWithinDays: 91 })).toThrow();
  });

  it("counts birthday days in Jakarta time, across the year end", () => {
    // 18:00 UTC on 31 December is 01:00 on 1 January in Jakarta.
    expect(birthdayDays(new Date("2026-12-31T18:00:00Z"), 1)).toEqual([
      { month: 1, day: 1 },
      { month: 1, day: 2 },
    ]);
    expect(birthdayDays(new Date("2026-12-30T10:00:00Z"), 2)).toEqual([
      { month: 12, day: 30 },
      { month: 12, day: 31 },
      { month: 1, day: 1 },
    ]);
  });

  it("celebrates 29 February on the 28th in a year without one, and once in a leap year", () => {
    const plain = birthdayDays(new Date("2027-02-26T03:00:00Z"), 3);
    expect(plain).toEqual([
      { month: 2, day: 26 },
      { month: 2, day: 27 },
      { month: 2, day: 28 },
      { month: 2, day: 29 },
      { month: 3, day: 1 },
    ]);
    const leap = birthdayDays(new Date("2028-02-27T03:00:00Z"), 3);
    expect(leap.filter((d) => d.month === 2 && d.day === 29)).toHaveLength(1);
    expect(leap).toHaveLength(4);
  });
});

describe.skipIf(!testDatabaseUrl)("ready suggestions against PostgreSQL (#400 unit 6)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  const day = 86_400_000;
  const T0 = new Date("2026-03-02T04:00:00Z");
  const at = (days: number) => new Date(T0.getTime() + days * day);

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  /** `loyal` customers with three orders on days 0-2 and promo consent; `fresh` with one order on day 39. */
  async function merchantWith(slug: string, prefix: string, loyal: number, fresh = 0) {
    const menu = await seedMerchant(db, slug);
    const customers: string[] = [];
    for (let i = 0; i < loyal + fresh; i++) {
      const phone = `${prefix}${String(i).padStart(4, "0")}`;
      const days = i < loyal ? [0, 1, 2] : [39];
      let customerId = "";
      for (const d of days) {
        const r = await applyOrderSnapshot(c, orderSnapshot(menu, { phone, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(d) }), at(d), { rewardOnSale: ALWAYS_ON_SALE });
        customerId = r.customerId!;
      }
      await recordConsent(c, menu.merchantId, customerId, "whatsapp", true, "checkout", null, at(0));
      customers.push(customerId);
    }
    const template = await saveTemplate(c, menu.merchantId, null, {
      name: "Santai",
      channel: "whatsapp",
      purpose: "marketing",
      subject: null,
      body: "Halo {{nama}}, pakai {{kode_voucher}} untuk {{nilai_voucher}}.",
      providerTemplateName: "santai_v1",
    });
    return { menu, customers, template };
  }

  it("suggests the loyal customers who stopped coming, counted the way the send counts", async () => {
    const { menu, customers } = await merchantWith("saran-setia", "08138000", 4, 2);
    expect(await refreshSuggestions(c, menu.merchantId, at(40))).toBe(1);
    const [lapsed] = await listSuggestions(c, menu.merchantId, at(40));
    expect(lapsed.kind).toBe("lapsed_loyal");
    // Only the four with three orders; the two who came yesterday are not in it.
    // All four: a group under 20 people has no comparison group (#587 item 5).
    expect(lapsed.audience).toBe(4);
    // Fewer than 30 orders: the fallback reward.
    expect(lapsed.reward).toEqual({ amount: 10_000, minSpend: 30_000, validDays: 14 });
    expect(customers).toHaveLength(6);
  });

  it("keeps a day's seed when it recounts, and expires what was not sent by the next day", async () => {
    const { menu } = await merchantWith("saran-ulang", "08138100", 5);
    await refreshSuggestions(c, menu.merchantId, at(40));
    const [first] = await listSuggestions(c, menu.merchantId, at(40));
    await refreshSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 3_600_000));
    const [again] = await listSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 3_600_000));
    expect(again.id).toBe(first.id);
    expect(again.holdoutSeed).toBe(first.holdoutSeed);
    // The next day: yesterday's is expired and a new one replaces it.
    await refreshSuggestions(c, menu.merchantId, at(41));
    const old = await c.selectFrom("crm_suggestions").select("status").where("id", "=", first.id).executeTakeFirstOrThrow();
    expect(old.status).toBe("expired");
    const [next] = await listSuggestions(c, menu.merchantId, at(41));
    expect(next.id).not.toBe(first.id);
    // Past its expiry it is not listed, even before the nightly run.
    expect(await listSuggestions(c, menu.merchantId, at(43))).toEqual([]);
  });

  it("suggests this week's birthdays and withdraws a group that is empty", async () => {
    const { menu, customers } = await merchantWith("saran-ultah", "08138200", 0, 6);
    // On day 40 (11 April 2026 in Jakarta), five birthdays three days ahead and one a month later.
    const week = customers.slice(0, 5);
    await c
      .updateTable("crm_customers")
      .set({ birth_date: new Date("1990-04-14T00:00:00Z") })
      .where("id", "in", week)
      .execute();
    await c
      .updateTable("crm_customers")
      .set({ birth_date: new Date("1990-05-20T00:00:00Z") })
      .where("id", "=", customers[5])
      .execute();
    await refreshSuggestions(c, menu.merchantId, at(40));
    const list = await listSuggestions(c, menu.merchantId, at(40));
    expect(list.map((s) => s.kind)).toEqual(["birthday_week"]);
    // All five: under 20 people there is no comparison group (#587 item 5).
    expect(list[0].audience).toBe(5);
    // Consent withdrawn later the same day: recounted to nobody, the card goes.
    for (const id of week) await recordConsent(c, menu.merchantId, id, "whatsapp", false, "checkout", null, at(40));
    await refreshSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 60_000));
    expect(await listSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 60_000))).toEqual([]);
  });

  it("sends a suggestion once with its seed and reward, and never another merchant's", async () => {
    const mine = await merchantWith("saran-kirim", "08138300", 5);
    const other = await merchantWith("saran-tetangga", "08138400", 5);
    await refreshSuggestions(c, mine.menu.merchantId, at(40));
    await refreshSuggestions(c, other.menu.merchantId, at(40));
    const [suggestion] = await listSuggestions(c, mine.menu.merchantId, at(40));
    const [theirs] = await listSuggestions(c, other.menu.merchantId, at(40));

    // Another merchant cannot read, dismiss or send it.
    expect(await getSuggestion(c, other.menu.merchantId, suggestion.id, at(40))).toBeNull();
    await dismissSuggestion(c, other.menu.merchantId, suggestion.id, at(40));
    await expect(
      sendSuggestion(
        c,
        other.menu.merchantId,
        { suggestionId: suggestion.id, creationKey: "saran-xxxxxxxxxx", templateId: other.template, name: "Ajak balik" },
        null,
        at(40),
      ),
    ).rejects.toThrow(/tidak ditemukan/);

    const input = { suggestionId: suggestion.id, creationKey: "saran-aaaaaaaaaa", templateId: mine.template, name: "Ajak balik pelanggan setia" };
    const [a, b] = await Promise.all([
      sendSuggestion(c, mine.menu.merchantId, input, null, at(40)),
      sendSuggestion(c, mine.menu.merchantId, input, null, at(40)),
    ]);
    expect(a.campaignId).toBe(b.campaignId);
    const campaign = await c
      .selectFrom("crm_campaigns")
      .select(["holdout_seed", "holdout_percent", "voucher_program_id"])
      .where("id", "=", a.campaignId)
      .executeTakeFirstOrThrow();
    expect(campaign.holdout_seed).toBe(suggestion.holdoutSeed);
    expect(campaign.holdout_percent).toBe(suggestion.holdoutPercent);
    const program = await c.selectFrom("crm_voucher_programs").selectAll().where("id", "=", campaign.voucher_program_id!).executeTakeFirstOrThrow();
    expect(program.merchant_id).toBe(mine.menu.merchantId);
    expect(await listSuggestions(c, mine.menu.merchantId, at(40))).toEqual([]);
    // Sent today: the next run the same day does not bring it back.
    await refreshSuggestions(c, mine.menu.merchantId, new Date(at(40).getTime() + 60_000));
    expect(await listSuggestions(c, mine.menu.merchantId, new Date(at(40).getTime() + 60_000))).toEqual([]);
    // The neighbour's suggestion is untouched.
    expect((await getSuggestion(c, other.menu.merchantId, theirs.id, at(40)))?.id).toBe(theirs.id);
  });

  it("brings a suggestion back when its send is cancelled in time, and keeps it sent once a message went (QA smoke of #511)", async () => {
    const mine = await merchantWith("saran-batal", "08138500", 8);
    await refreshSuggestions(c, mine.menu.merchantId, at(40));
    const [suggestion] = await listSuggestions(c, mine.menu.merchantId, at(40));
    const send = (key: string) =>
      sendSuggestion(c, mine.menu.merchantId, { suggestionId: suggestion.id, creationKey: key, templateId: mine.template, name: "Ajak balik" }, null, at(40));

    // Cancelled before the system claims anything: the card is back, ready for a new send.
    const first = await send("saran-batal-0001");
    await cancelSuggestionSend(c, mine.menu.merchantId, first.campaignId, at(40));
    const [back] = await listSuggestions(c, mine.menu.merchantId, at(40));
    expect(back?.id).toBe(suggestion.id);
    const second = await send("saran-batal-0002");
    expect(second.campaignId).not.toBe(first.campaignId);

    // The reverse case: a message was claimed, so the send happened and the card stays away.
    await runDueCampaigns(c, new Date(at(40).getTime() + 3_600_000));
    const [claimed] = await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", second.campaignId).where("status", "=", "queued").limit(1).execute();
    await c.updateTable("crm_messages").set({ claimed_at: at(40) }).where("id", "=", claimed.id).execute();
    await cancelSuggestionSend(c, mine.menu.merchantId, second.campaignId, at(40));
    expect(await listSuggestions(c, mine.menu.merchantId, at(40))).toEqual([]);
    const row = await c.selectFrom("crm_suggestions").select(["status", "campaign_id"]).where("id", "=", suggestion.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "sent", campaign_id: second.campaignId });
  });

  it("dismisses for the day only", async () => {
    const { menu } = await merchantWith("saran-tutup", "08138500", 5);
    await refreshSuggestions(c, menu.merchantId, at(40));
    const [s] = await listSuggestions(c, menu.merchantId, at(40));
    await dismissSuggestion(c, menu.merchantId, s.id, at(40));
    await refreshSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 60_000));
    expect(await listSuggestions(c, menu.merchantId, new Date(at(40).getTime() + 60_000))).toEqual([]);
    await refreshSuggestions(c, menu.merchantId, at(41));
    expect((await listSuggestions(c, menu.merchantId, at(41))).map((x) => x.kind)).toEqual(["lapsed_loyal"]);
  });

  it("suggests no points reminder for a stamp card, though its stamps expire (#601 sweep)", async () => {
    const { menu } = await merchantWith("saran-stempel", "08138650", 2);
    const lot = await c.selectFrom("crm_point_lots").select((eb) => eb.fn.min("expires_at").as("first")).where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow();
    const now = new Date(new Date(lot.first as unknown as string).getTime() - 3 * day);
    await c.insertInto("crm_programs").values({ merchant_id: menu.merchantId, mode: "stamps" }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ mode: "stamps" })).execute();
    await refreshSuggestions(c, menu.merchantId, now);
    expect((await listSuggestions(c, menu.merchantId, now)).map((s) => s.kind)).not.toContain("points_expiring");
    // The same customers in points mode get the card (reverse case).
    await c.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", menu.merchantId).execute();
    await refreshSuggestions(c, menu.merchantId, new Date(now.getTime() + 60_000));
    expect((await listSuggestions(c, menu.merchantId, new Date(now.getTime() + 60_000))).map((s) => s.kind)).toContain("points_expiring");
  });

  it("turns the points card into the points reminder, once, and stops suggesting it", async () => {
    const { menu } = await merchantWith("saran-poin", "08138600", 2);
    const lot = await c
      .selectFrom("crm_point_lots")
      .select((eb) => eb.fn.min("expires_at").as("first"))
      .where("merchant_id", "=", menu.merchantId)
      .executeTakeFirstOrThrow();
    expect(lot.first).not.toBeNull();
    const now = new Date(new Date(lot.first as unknown as string).getTime() - 3 * day);
    await refreshSuggestions(c, menu.merchantId, now);
    const [points] = await listSuggestions(c, menu.merchantId, now);
    expect(points.kind).toBe("points_expiring");
    // An account message: no control group, no reward.
    expect(points.audience).toBe(2);
    expect(points.heldOut).toBe(0);
    expect(points.reward).toBeNull();
    // A points card is not sent as a promo.
    await expect(
      sendSuggestion(
        c,
        menu.merchantId,
        { suggestionId: points.id, creationKey: "saran-poin-000001", templateId: "00000000-0000-4000-8000-000000000000", name: "x" },
        null,
        now,
      ),
    ).rejects.toThrow(/pengingat/);

    expect(await switchOnPointsReminder(c, menu.merchantId, points.id, now)).toEqual({ created: true });
    expect(await switchOnPointsReminder(c, menu.merchantId, points.id, now)).toEqual({ created: false });
    const automations = await c
      .selectFrom("crm_automations")
      .select(["trigger", "days", "is_active", "template_id"])
      .where("merchant_id", "=", menu.merchantId)
      .execute();
    expect(automations).toEqual([expect.objectContaining({ trigger: "points_expiring", days: POINTS_REMINDER_DAYS, is_active: true })]);
    const template = await c
      .selectFrom("crm_message_templates")
      .select(["style_key", "purpose"])
      .where("id", "=", automations[0].template_id)
      .executeTakeFirstOrThrow();
    expect(template).toEqual({ style_key: "auto.points_expiring.santai", purpose: "transactional" });
    // With the reminder on, the card does not come back, today or tomorrow.
    await refreshSuggestions(c, menu.merchantId, new Date(now.getTime() + 60_000));
    await refreshSuggestions(c, menu.merchantId, new Date(now.getTime() + day));
    expect(await listSuggestions(c, menu.merchantId, new Date(now.getTime() + day))).toEqual([]);
  });

  it("switches an existing points reminder back on as it was set, and refuses another merchant's card", async () => {
    const { menu } = await merchantWith("saran-poin-ada", "08138700", 1);
    const other = await merchantWith("saran-poin-lain", "08138800", 1);
    const lot = await c
      .selectFrom("crm_point_lots")
      .select((eb) => eb.fn.min("expires_at").as("first"))
      .where("merchant_id", "=", menu.merchantId)
      .executeTakeFirstOrThrow();
    const now = new Date(new Date(lot.first as unknown as string).getTime() - 3 * day);
    const reminderTemplate = await saveTemplate(c, menu.merchantId, null, {
      name: "Poin",
      channel: "whatsapp",
      purpose: "transactional",
      subject: null,
      body: "Poin {{nama}}",
      providerTemplateName: null,
    });
    const off = await c
      .insertInto("crm_automations")
      .values({
        merchant_id: menu.merchantId,
        name: "Poin akan hangus",
        trigger: "points_expiring",
        days: 5,
        template_id: reminderTemplate,
        cooldown_days: 0,
        is_active: false,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await refreshSuggestions(c, menu.merchantId, now);
    const [points] = await listSuggestions(c, menu.merchantId, now);
    await expect(switchOnPointsReminder(c, other.menu.merchantId, points.id, now)).rejects.toThrow(/tidak ditemukan/);
    expect(await switchOnPointsReminder(c, menu.merchantId, points.id, now)).toEqual({ created: false });
    const rows = await c.selectFrom("crm_automations").select(["id", "days", "is_active"]).where("merchant_id", "=", menu.merchantId).execute();
    expect(rows).toEqual([{ id: off.id, days: 5, is_active: true }]);
  });
});
