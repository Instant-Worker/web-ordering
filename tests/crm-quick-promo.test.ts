import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { promoCapacity, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { deleteSegment, getSegment, listSegments, saveSegment, type SegmentRules } from "@/server/crm/segments";
import { listVoucherPrograms, saveVoucherProgram } from "@/server/crm/vouchers";
import {
  FakeMessageSender,
  ProviderError,
  ProviderNotConfigured,
  PROMO_NO_VOUCHER_DAYS,
  PROMO_OFFLINE_HOURS,
  cancelCampaign,
  dispatchDueMessages,
  expireStalePromos,
  getCampaign,
  chainHoldoutIds,
  chainWaitingCount,
  runDueCampaigns,
  runScheduledAutomations,
  saveCampaign,
  sendAgainSkips,
  saveAutomation,
  saveTemplate,
  type MessageSender,
  type OutgoingMessage,
  type SendResult,
} from "@/server/crm/messaging";
import { SEND_GRACE_MS, createQuickPromo, oneOffName, promoSendState, validateQuickPromo, type QuickPromoInput } from "@/server/crm/quick-promo";
import { NO_AUDIENCE, SEND_AGAIN_REFUSALS } from "@/lib/crm/promo-copy";
import { NONE_BEFORE_END_VOUCHER } from "@/lib/crm/promo-spread";
import { PROMO_GROUPS, findPromoGroup, promoGroupForRules } from "@/server/crm/promo-groups";
import { lookUpSendAgain, promoKindForRules, sendAgainName } from "@/server/crm/send-again-source";
import { SUGGESTION_PROMO_KIND, SUGGESTION_RULES } from "@/server/crm/suggestions";
import { ensureStyleTemplate, promoStyleKey, type PromoKind, type PromoStyle } from "@/server/crm/styles";
import { promoAudienceNote, promoChipLabel, promoSendBlock } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
import { HOLDOUT_MIN_GROUP, drawHoldout, holdoutSize } from "@/server/crm/holdout";
import { promoAudience, sendAgainOptions } from "@/server/crm/audience";
import { PROMO_EXPIRED, campaignStatus } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, allWroteFirst } from "./crm-fixtures";
import { scheduleCampaign } from "@/server/crm/send-reach";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const T0 = new Date("2026-03-02T04:00:00Z");
const at = (days: number, minutes = 0) => new Date(T0.getTime() + days * day + minutes * 60_000);

const base = (over: Partial<QuickPromoInput> = {}): QuickPromoInput => ({
  creationKey: "key-0000000001",
  name: "Lama tidak datang · Rp10.000",
  rules: { minOrders: 1 },
  templateId: "00000000-0000-4000-8000-000000000000",
  reward: { kind: "amount", amount: 10_000, minSpend: 0 },
  rewardValidDays: 14,
  holdoutPercent: 10,
  attributionDays: 14,
  sendAt: null,
  ...over,
});

describe("the comparison group's size (#587 item 5, PM decision)", () => {
  it("keeps nobody back under 20 people, and a fixed share from 20 on", () => {
    expect(HOLDOUT_MIN_GROUP).toBe(20);
    expect(holdoutSize(3, 10)).toBe(0);
    expect(holdoutSize(19, 50)).toBe(0);
    expect(holdoutSize(20, 10)).toBe(2);
    expect(holdoutSize(25, 10)).toBe(2);
    expect(holdoutSize(100, 10)).toBe(10);
    expect(holdoutSize(100, 0)).toBe(0);
  });

  it("draws exactly that many whatever the seed, so the count never moves", () => {
    const ids = Array.from({ length: 25 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const sizes = new Set(["a", "b", "c", "d", "e", "f"].map((seed) => drawHoldout(seed, ids, 10).size));
    expect([...sizes]).toEqual([2]);
    expect(drawHoldout("a", ids.slice(0, 3), 50).size).toBe(0);
    // A send again keeps its source's people, where still eligible.
    expect(drawHoldout("a", ids, 10, new Set([ids[4], "someone-else"]))).toEqual(new Set([ids[4]]));
    // The source group stays back however few of the group remain.
    expect(drawHoldout("a", ids.slice(0, 5), 10, new Set([ids[4]]))).toEqual(new Set([ids[4]]));
  });
});

describe("one-screen promo input (#400)", () => {
  it("refuses a missing or odd creation key, a bad reward and a bad window", () => {
    expect(() => validateQuickPromo(base())).not.toThrow();
    expect(() => validateQuickPromo(base({ creationKey: "short" }))).toThrow(/Muat ulang/);
    expect(() => validateQuickPromo(base({ creationKey: "has spaces in it" }))).toThrow(/Muat ulang/);
    expect(() => validateQuickPromo(base({ reward: { kind: "amount", amount: 500, minSpend: 0 } }))).toThrow(/Rp1\.000/);
    expect(() => validateQuickPromo(base({ reward: { kind: "amount", amount: 10_000.5, minSpend: 0 } }))).toThrow();
    expect(() => validateQuickPromo(base({ reward: { kind: "percent", percent: 120, maxDiscount: null, minSpend: 0 } }))).toThrow(/persen/);
    expect(() => validateQuickPromo(base({ reward: { kind: "free_dish", dishId: "", minSpend: 0 } }))).toThrow(/item menu/);
    expect(() => validateQuickPromo(base({ rewardValidDays: 0 }))).toThrow(/Masa berlaku/);
    expect(() => validateQuickPromo(base({ holdoutPercent: 60 }))).toThrow();
    expect(() => validateQuickPromo(base({ name: " " }))).toThrow();
  });
});

/** Claims messages and fails like a provider that timed out: the message may have gone out. */
class FlakySender implements MessageSender {
  readonly channels = ["whatsapp"] as const;
  async send(): Promise<SendResult> {
    throw new ProviderError("Provider timed out", true);
  }
}

/** Claims messages but is not set up yet: nothing reached the provider. */
class UnconfiguredSender implements MessageSender {
  readonly channels = ["whatsapp"] as const;
  readonly seen: OutgoingMessage[] = [];
  async send(message: OutgoingMessage): Promise<SendResult> {
    this.seen.push(message);
    throw new ProviderNotConfigured("Pengiriman WhatsApp belum diatur.");
  }
}

describe("hidden group name of a one-off promo (#511 CI)", () => {
  it("differs for keys that share a long prefix", () => {
    expect(oneOffName("Ajak balik", "saran-batal-0001")).not.toBe(oneOffName("Ajak balik", "saran-batal-0002"));
    const uuidA = "saran-0f1e2d3c-aaaa-4bbb-8ccc-000000000001";
    const uuidB = "saran-0f1e2d3c-aaaa-4bbb-8ccc-000000000002";
    expect(oneOffName("Ajak balik", uuidA)).not.toBe(oneOffName("Ajak balik", uuidB));
  });

  it("stays the same for the same key, and fits the 80-character limit", () => {
    expect(oneOffName("Ajak balik", "saran-batal-0001")).toBe(oneOffName(" Ajak balik ", "saran-batal-0001"));
    expect(oneOffName("x".repeat(200), `lagi-${"f".repeat(36)}`).length).toBeLessThanOrEqual(80);
  });
});

describe.skipIf(!testDatabaseUrl)("one-screen promo against PostgreSQL (#400)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  /** A merchant with `n` customers who ordered on day 0 and agreed to WhatsApp promos. */
  async function merchantWith(slug: string, n: number, prefix: string) {
    const menu = await seedMerchant(db, slug);
    const customers: string[] = [];
    const phones: string[] = [];
    for (let i = 0; i < n; i++) {
      const phone = `${prefix}${String(i).padStart(4, "0")}`;
      const r = await applyOrderSnapshot(c, orderSnapshot(menu, { phone, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await recordConsent(c, menu.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(0));
      await allWroteFirst(c as never, at(0));
      customers.push(r.customerId!);
      phones.push(phone);
    }
    const promoTemplate = await saveTemplate(c, menu.merchantId, null, {
      name: "Santai",
      channel: "whatsapp",
      purpose: "marketing",
      subject: null,
      body: "Halo {{nama}}, pakai {{kode_voucher}} untuk {{nilai_voucher}}.",
      providerTemplateName: "santai_v1",
    });
    const known = { segment: { tierIds: new Set<string>(), dishIds: new Set(Object.values(menu.dishes).map((d) => d.id)), storeIds: new Set(menu.storeIds) }, dishIds: new Set(Object.values(menu.dishes).map((d) => d.id)) };
    return { menu, customers, phones, promoTemplate, known };
  }

  /**
   * The dispatcher is global: it takes the oldest due messages of every merchant. A test that
   * dispatches a limited number puts its own campaign first, so the claim lands on it (review of #412).
   */
  const firstInQueue = (campaignId: string) =>
    c.updateTable("crm_messages").set({ send_after: new Date(T0.getTime() - day) }).where("campaign_id", "=", campaignId).where("status", "=", "queued").execute();

  const messagesOf = (campaignId: string) =>
    c.selectFrom("crm_messages").select(["customer_id", "status", "suppressed_reason", "voucher_id", "claimed_at"]).where("campaign_id", "=", campaignId).execute();

  it("makes group, one-off voucher and campaign once for a double tap, hidden from the saved lists", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-sekali", 3, "08137000");
    const input = base({ creationKey: "tap-aaaaaaaaaaaa", templateId: promoTemplate, holdoutPercent: 0 });
    const [a, b] = await Promise.all([
      createQuickPromo(c, menu.merchantId, input, known, null, at(1)),
      createQuickPromo(c, menu.merchantId, input, known, null, at(1)),
    ]);
    expect(a.campaignId).toBe(b.campaignId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    const campaigns = await c.selectFrom("crm_campaigns").select(["status", "scheduled_at", "voucher_program_id", "segment_id"]).where("merchant_id", "=", menu.merchantId).execute();
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0].status).toBe("scheduled");
    expect(campaigns[0].scheduled_at!.getTime()).toBe(at(1).getTime() + SEND_GRACE_MS);
    expect(await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(1);
    expect(await c.selectFrom("crm_voucher_programs").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(1);
    expect(await listSegments(c, menu.merchantId)).toEqual([]);
    expect(await listVoucherPrograms(c, menu.merchantId)).toEqual([]);
  });

  it("makes two promos with the same name from keys that share a long prefix (#511 CI)", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-awalan", 3, "08137050");
    const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "saran-awalan-sama-0001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    const second = await createQuickPromo(c, menu.merchantId, base({ creationKey: "saran-awalan-sama-0002", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    expect(second.created).toBe(true);
    expect(second.campaignId).not.toBe(first.campaignId);
    expect(await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(2);
  });

  it("makes nothing when one part fails, and refuses another merchant's message or dish", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-gagal", 1, "08137100");
    const other = await merchantWith("promo-lain", 1, "08137200");
    // Another merchant's approved message: refused, and the group made before it is rolled back.
    await expect(createQuickPromo(c, menu.merchantId, base({ creationKey: "tap-bbbbbbbbbbbb", templateId: other.promoTemplate }), known, null, at(1))).rejects.toThrow(/tidak ditemukan/);
    expect(await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(0);
    const foreignDish = Object.values(other.menu.dishes)[0].id;
    await expect(
      createQuickPromo(c, menu.merchantId, base({ creationKey: "tap-cccccccccccc", templateId: promoTemplate, reward: { kind: "free_dish", dishId: foreignDish, minSpend: 0 } }), known, null, at(1)),
    ).rejects.toThrow(/Item menu/);
    // The same key in another merchant is another promo.
    const mine = await createQuickPromo(c, menu.merchantId, base({ creationKey: "tap-shared-000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    const theirs = await createQuickPromo(c, other.menu.merchantId, base({ creationKey: "tap-shared-000001", templateId: other.promoTemplate, holdoutPercent: 0 }), other.known, null, at(1));
    expect(mine.created && theirs.created).toBe(true);
    expect(mine.campaignId).not.toBe(theirs.campaignId);
  });

  it("counts a scheduled promo at its send time: past the cap it is made and sent, inside the cap it is refused (review 5588323952)", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-jadwal", 3, "08137700");
    const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "jadwal-first-001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    await runDueCampaigns(c, at(1, 1));
    expect((await messagesOf(first.campaignId)).map((m) => m.status)).toEqual(["queued", "queued", "queued"]);

    // Booked on day 2 for day 20: the weekly cap has long passed by then, so everyone is reachable.
    const later = await createQuickPromo(
      c,
      menu.merchantId,
      base({ creationKey: "jadwal-later-001", templateId: promoTemplate, holdoutPercent: 0, sendAt: at(20) }),
      known,
      null,
      at(2),
    );
    expect(later.created).toBe(true);
    await runDueCampaigns(c, at(20, 1));
    expect((await messagesOf(later.campaignId)).map((m) => m.status)).toEqual(["queued", "queued", "queued"]);

    // The reverse cases: booked for day 5, or sent now on day 2, everyone is still inside the cap.
    await expect(
      createQuickPromo(c, menu.merchantId, base({ creationKey: "jadwal-inside-01", templateId: promoTemplate, holdoutPercent: 0, sendAt: at(5) }), known, null, at(2)),
    ).rejects.toThrow(NO_AUDIENCE);
    await expect(
      createQuickPromo(c, menu.merchantId, base({ creationKey: "jadwal-now-00001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(2)),
    ).rejects.toThrow(NO_AUDIENCE);
  });

  it("greets the birthdays of the month a scheduled promo goes out, not the month it was made (review 5588763881)", async () => {
    const birthday = PROMO_GROUPS.find((g) => g.key === "birthday")!;
    // T0 is 2 March 2026; at(40) is 11 April.
    const { menu, customers, promoTemplate, known } = await merchantWith("promo-ultah-april", 2, "08137800");
    const [march, april] = customers;
    await c.updateTable("crm_customers").set({ birth_date: "1990-03-15" }).where("id", "=", march).execute();
    await c.updateTable("crm_customers").set({ birth_date: "1992-04-15" }).where("id", "=", april).execute();
    const booked = await createQuickPromo(
      c,
      menu.merchantId,
      base({ creationKey: "ultah-april-0001", templateId: promoTemplate, holdoutPercent: 0, rules: birthday.rules(at(0)), sendAt: at(40) }),
      known,
      null,
      at(0),
    );
    expect(booked.created).toBe(true);
    await runDueCampaigns(c, at(40, 1));
    expect((await messagesOf(booked.campaignId)).map((m) => m.customer_id)).toEqual([april]);

    // Only April birthdays: booked from March for April it is made and reaches them; sent now in March it reaches nobody.
    const only = await merchantWith("promo-ultah-hanya", 2, "08137900");
    await c.updateTable("crm_customers").set({ birth_date: "1991-04-20" }).where("id", "in", only.customers).execute();
    await expect(
      createQuickPromo(c, only.menu.merchantId, base({ creationKey: "ultah-hanya-now1", templateId: only.promoTemplate, holdoutPercent: 0, rules: birthday.rules(at(0)) }), only.known, null, at(0)),
    ).rejects.toThrow(NO_AUDIENCE);
    const next = await createQuickPromo(
      c,
      only.menu.merchantId,
      base({ creationKey: "ultah-hanya-0001", templateId: only.promoTemplate, holdoutPercent: 0, rules: birthday.rules(at(0)), sendAt: at(40) }),
      only.known,
      null,
      at(0),
    );
    expect(next.created).toBe(true);
    await runDueCampaigns(c, at(40, 1));
    expect((await messagesOf(next.campaignId)).map((m) => m.customer_id).sort()).toEqual([...only.customers].sort());
  });

  it("caps promos at one per customer per week across promos and promo automations, never account messages", async () => {
    const { menu, customers, promoTemplate, known } = await merchantWith("promo-batas", 4, "08137300");
    const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "cap-first-000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    // Two promos booked before either goes out: each is counted at its own send time, when nobody has
    // had a promo yet, so both are made. At send time the cap (`hadRecentPromo`) holds the later one back.
    const second = await createQuickPromo(
      c,
      menu.merchantId,
      base({ creationKey: "cap-second-00001", templateId: promoTemplate, holdoutPercent: 0, sendAt: at(3) }),
      known,
      null,
      at(1),
    );
    await runDueCampaigns(c, at(1, 1));
    expect((await messagesOf(first.campaignId)).map((m) => m.status)).toEqual(["queued", "queued", "queued", "queued"]);
    expect(await messagesOf(second.campaignId)).toEqual([]);

    // A promo made now would reach nobody: refused, and nothing of it is kept (QA re-smoke of #511, R4).
    const campaignsBefore = await c.selectFrom("crm_campaigns").select("id").where("merchant_id", "=", menu.merchantId).execute();
    const segmentsBefore = await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", menu.merchantId).execute();
    await expect(
      createQuickPromo(c, menu.merchantId, base({ creationKey: "cap-nobody-00001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(2)),
    ).rejects.toThrow(NO_AUDIENCE);
    expect(await c.selectFrom("crm_campaigns").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(campaignsBefore.length);
    expect(await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(segmentsBefore.length);

    // Same week: the scheduled second promo and a promo automation are both held back by the cap.
    await runDueCampaigns(c, at(3, 1));
    const capped = await messagesOf(second.campaignId);
    expect(capped.every((m) => m.status === "suppressed" && m.suppressed_reason === "promo_cap" && !m.voucher_id)).toBe(true);
    // The campaign list shows them apart from refusals; the first promo still waits unclaimed (#412 review).
    expect((await getCampaign(c, menu.merchantId, second.campaignId))!.counts).toMatchObject({ capped: 4, suppressed: 0 });
    expect((await getCampaign(c, menu.merchantId, first.campaignId))!.counts).toMatchObject({ queued: 4, unclaimed: 4, capped: 0 });

    const info = await saveTemplate(c, menu.merchantId, null, { name: "Info", channel: "whatsapp", purpose: "transactional", subject: null, body: "Poin {{nama}}: {{poin}}", providerTemplateName: "info_v1" });
    const promoAuto = await saveAutomation(c, menu.merchantId, null, { name: "Kangen", trigger: "inactive", days: 2, templateId: promoTemplate, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const infoAuto = await saveAutomation(c, menu.merchantId, null, { name: "Info", trigger: "inactive", days: 2, templateId: info, voucherProgramId: null, cooldownDays: 0, isActive: true });
    await runScheduledAutomations(c, at(4));
    const byAuto = (id: string) => c.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("automation_id", "=", id).execute();
    expect((await byAuto(promoAuto)).every((m) => m.suppressed_reason === "promo_cap")).toBe(true);
    expect((await byAuto(infoAuto)).map((m) => m.status)).toEqual(["queued", "queued", "queued", "queued"]);

    // Eight days after the first promo the next one goes out; with the cap at 0 there is no cap.
    const later = await createQuickPromo(c, menu.merchantId, base({ creationKey: "cap-later-000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(9));
    await runDueCampaigns(c, at(9, 1));
    expect((await messagesOf(later.campaignId)).every((m) => m.status === "queued")).toBe(true);
    await c.insertInto("crm_programs").values({ merchant_id: menu.merchantId, promo_cap_days: 0 }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ promo_cap_days: 0 })).execute();
    const uncapped = await createQuickPromo(c, menu.merchantId, base({ creationKey: "cap-off-00000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(9, 5));
    await runDueCampaigns(c, at(9, 6));
    expect((await messagesOf(uncapped.campaignId)).filter((m) => m.status === "queued")).toHaveLength(customers.length);
  });

  it("never lets a promo in the week before cost the birthday greeting (#412 review)", async () => {
    const { menu, customers, promoTemplate, known } = await merchantWith("promo-ultah", 1, "08137600");
    // T0 is 2 March 2026; the birthday is 4 March, two days after the promo.
    await c.updateTable("crm_customers").set({ birth_date: "1995-03-04" }).where("id", "=", customers[0]).execute();
    const promo = await createQuickPromo(c, menu.merchantId, base({ creationKey: "ultah-promo-0001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(0));
    await runDueCampaigns(c, at(0, 1));
    expect((await messagesOf(promo.campaignId)).map((m) => m.status)).toEqual(["queued"]);

    // The birthday automation sends a marketing style (unit 4), yet the cap does not hold it back.
    const birthday = await saveAutomation(c, menu.merchantId, null, { name: "Ulang tahun", trigger: "birthday", days: 0, templateId: promoTemplate, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const lapsed = await saveAutomation(c, menu.merchantId, null, { name: "Kangen", trigger: "inactive", days: 1, templateId: promoTemplate, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const byAuto = (id: string) => c.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("automation_id", "=", id).execute();
    await runScheduledAutomations(c, at(2));
    await runScheduledAutomations(c, at(2, 60));
    expect(await byAuto(birthday)).toEqual([{ status: "queued", suppressed_reason: null }]);
    // A promo automation in the same week is still capped.
    expect(await byAuto(lapsed)).toEqual([{ status: "suppressed", suppressed_reason: "promo_cap" }]);
  });

  it("can be undone until a message is claimed; a claimed message and its voucher stay", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-batal", 3, "08137400");
    const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "undo-0000000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
    expect(await promoSendState(c, menu.merchantId, campaignId)).toMatchObject({ status: "scheduled", undoable: true });
    await runDueCampaigns(c, at(1, 1));
    expect(await promoSendState(c, menu.merchantId, campaignId)).toMatchObject({ status: "sent", undoable: true, recipients: 3, claimed: 0 });

    // A provider with no template id yet: nothing reached it, so the message is still withdrawable.
    const unconfigured = new UnconfiguredSender();
    await firstInQueue(campaignId);
    await dispatchDueMessages(c, unconfigured, at(1, 2), 1);
    expect(unconfigured.seen).toHaveLength(1);
    const triedId = unconfigured.seen[0].id;
    const tried = await c.selectFrom("crm_messages").select(["campaign_id", "claimed_at", "attempts", "status"]).where("id", "=", triedId).executeTakeFirstOrThrow();
    // The claim landed on this campaign, and the not-configured answer gave the claim back.
    expect(tried).toEqual({ campaign_id: campaignId, claimed_at: null, attempts: 0, status: "queued" });
    expect(await promoSendState(c, menu.merchantId, campaignId)).toMatchObject({ undoable: true, claimed: 0 });

    // The provider timed out on one message: it may have gone out, so it is claimed for good.
    await firstInQueue(campaignId);
    await dispatchDueMessages(c, new FlakySender(), at(1, 3), 1);
    expect(await promoSendState(c, menu.merchantId, campaignId)).toMatchObject({ undoable: false, claimed: 1 });

    await cancelCampaign(c, menu.merchantId, campaignId);
    const after = await messagesOf(campaignId);
    const claimed = after.filter((m) => m.claimed_at);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].status).toBe("queued");
    expect(after.filter((m) => !m.claimed_at).every((m) => m.status === "suppressed" && m.suppressed_reason === "campaign_cancelled")).toBe(true);
    const vouchers = await c.selectFrom("crm_vouchers").select(["id", "status"]).where("merchant_id", "=", menu.merchantId).execute();
    expect(vouchers.find((v) => v.id === claimed[0].voucher_id)?.status).toBe("active");
    expect(vouchers.filter((v) => v.id !== claimed[0].voucher_id).every((v) => v.status === "void")).toBe(true);
    // Cancelled once: a second cancel says so.
    await expect(cancelCampaign(c, menu.merchantId, campaignId)).rejects.toThrow(/sudah terkirim atau dibatalkan/);
  });

  it("shows the count that goes out on every opening, and draws the comparison group once, at send (#587 item 5)", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-pembanding", 25, "08137800");
    // Six openings of the screen, each with its own seed, as loadPromoScreen makes: one number.
    const counts = new Set<string>();
    for (const seed of ["s1", "s2", "s3", "s4", "s5", "s6"]) {
      const n = await promoAudience(c, menu.merchantId, { minOrders: 1 }, at(1), { purpose: "marketing", channel: "whatsapp", capDays: 7, holdoutPercent: 10, seed });
      counts.add(`${n.audience}/${n.heldOut}`);
    }
    expect([...counts]).toEqual(["23/2"]);

    const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "draw-000000001", templateId: promoTemplate, holdoutPercent: 10, holdoutSeed: "f2f2f2f2-0000-4000-8000-000000000001" }), known, null, at(1));
    await runDueCampaigns(c, at(1, 1));
    const sent = await messagesOf(campaignId);
    expect(sent.filter((m) => m.status === "holdout")).toHaveLength(2);
    expect(sent.filter((m) => m.status === "queued")).toHaveLength(23);
    const drawn = await c.selectFrom("crm_campaigns").select("holdout_drawn_at").where("id", "=", campaignId).executeTakeFirstOrThrow();
    expect(drawn.holdout_drawn_at).toEqual(at(1, 1));

    // A resumed tick finds the draw done and draws nobody new.
    await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", campaignId).execute();
    await runDueCampaigns(c, at(1, 5));
    const again = await messagesOf(campaignId);
    expect(again.filter((m) => m.status === "holdout").map((m) => m.customer_id).sort()).toEqual(
      sent.filter((m) => m.status === "holdout").map((m) => m.customer_id).sort(),
    );
    expect(again).toHaveLength(25);
  });

  it("sends to everyone in a group under 20 people, with Ukur hasilnya on (#587 item 5, reverse case)", async () => {
    const { menu, promoTemplate, known } = await merchantWith("promo-kecil", 3, "08137900");
    const n = await promoAudience(c, menu.merchantId, { minOrders: 1 }, at(1), { purpose: "marketing", channel: "whatsapp", capDays: 7, holdoutPercent: 10, seed: "any" });
    expect(n).toEqual({ audience: 3, heldOut: 0, tests: 0 });
    const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "small-00000001", templateId: promoTemplate, holdoutPercent: 50 }), known, null, at(1));
    await runDueCampaigns(c, at(1, 1));
    expect((await messagesOf(campaignId)).map((m) => m.status)).toEqual(["queued", "queued", "queued"]);
  });

  describe("when a queued promo stops trying (#593, PM CRM option A)", () => {
    const H = 3_600_000;
    const plus = (from: Date, ms: number) => new Date(from.getTime() + ms);
    const statuses = async (id: string) => (await messagesOf(id)).map((m) => [m.status, m.suppressed_reason]);
    /** A sender whose number used up today's limit: nothing goes, though WhatsApp is connected. */
    const cappedGuard = (): WhatsAppGuard => ({ config: { ...waGuardConfig({}), dailyLimit: 1, warmup: [1] }, senderKey: "uji-batas" });
    const spendToday = async (now: Date) =>
      c
        .insertInto("crm_whatsapp_senders")
        .values({ sender_key: "uji-batas", first_promo_on: now, promo_day: now, promo_count: 999, updated_at: now })
        .onConflict((oc) => oc.column("sender_key").doUpdateSet({ promo_count: 999, promo_day: now }))
        .execute();

    beforeEach(async () => {
      await c.deleteFrom("crm_whatsapp_offline_periods").execute();
      await c.deleteFrom("crm_whatsapp_senders").where("sender_key", "=", "uji-batas").execute();
    });
    afterEach(async () => {
      await c.deleteFrom("crm_whatsapp_offline_periods").execute();
    });

    it("refuses on the server, in the screen's words, a send now that nobody gets before it ends (QA on #604)", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-tak-sampai", 3, "08137610");
      const now = at(1);
      await spendToday(now);
      const campaigns = async () => (await c.selectFrom("crm_campaigns").select("id").where("merchant_id", "=", menu.merchantId).execute()).length;
      const rows: { case: string; input: Partial<QuickPromoInput>; guard: WhatsAppGuard | null; refused: string | null }[] = [
        // Today's promo quota is spent and a one-day voucher ends before tomorrow's sending.
        { case: "send now, nobody before the voucher ends", input: { creationKey: "tak-sampai-0001", rewardValidDays: 1 }, guard: cappedGuard(), refused: NONE_BEFORE_END_VOUCHER },
        // Reverse cases: a scheduled send is counted at its time; a number with room today, more than the
        // queue other tests left behind; no live guard, no capacity to read.
        { case: "scheduled", input: { creationKey: "tak-sampai-0002", rewardValidDays: 1, sendAt: at(1, 120) }, guard: cappedGuard(), refused: null },
        { case: "a number with room today", input: { creationKey: "tak-sampai-0003", rewardValidDays: 1 }, guard: { config: { ...waGuardConfig({}), dailyLimit: 100_000, warmup: [100_000] }, senderKey: "uji-sisa-hari-ini" }, refused: null },
        { case: "WhatsApp not live", input: { creationKey: "tak-sampai-0004", rewardValidDays: 1 }, guard: null, refused: null },
      ];
      for (const row of rows) {
        const before = await campaigns();
        const run = createQuickPromo(c, menu.merchantId, base({ templateId: promoTemplate, holdoutPercent: 0, ...row.input }), known, null, now, row.guard);
        if (row.refused) {
          await expect(run, row.case).rejects.toThrow(row.refused);
          // Rolled back: no promo, group or voucher programme is left behind.
          expect(await campaigns(), row.case).toBe(before);
        } else {
          await expect(run, row.case).resolves.toMatchObject({ created: true });
        }
      }
      // The server's sentence is the screen's.
      const { promoNoneBeforeEnd } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
      expect(promoNoneBeforeEnd).toBe((await import("@/lib/crm/promo-spread")).promoNoneBeforeEnd);
    });

    it("refuses the campaign form's send the same way, on the server, by the same rule (#601 follow-up)", async () => {
      const { menu, promoTemplate } = await merchantWith("form-tak-sampai", 3, "08137620");
      const now = at(1);
      await spendToday(now);
      // Email customers of their own merchant: an email send is counted on email addresses and email consent.
      const mail = await seedMerchant(db, "form-email");
      for (let i = 0; i < 2; i++) {
        const r = await applyOrderSnapshot(c, orderSnapshot(mail, { email: `tamu${i}@contoh.test`, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        await recordConsent(c, mail.merchantId, r.customerId!, "email", true, "checkout", null, at(0));
        // Confirmed, as through Poin saya: a guest's email promo needs it (ADR-082).
        await c.updateTable("crm_identities").set({ verified_at: at(0) }).where("customer_id", "=", r.customerId!).where("kind", "=", "email").execute();
      }
      const emailTemplate = (merchantId: string) =>
        saveTemplate(c, merchantId, null, { name: "Kabar", channel: "email", purpose: "marketing", subject: "Kabar untuk {{nama}}", body: "Halo {{nama}}", providerTemplateName: null });
      const voucher = (merchantId: string, validDays: number) =>
        saveVoucherProgram(c, merchantId, null, {
          name: `Promo ${validDays} hari`, discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, freeDishId: null, storeIds: null, channels: null,
          sharedCode: null, validDays, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: null, minTierRank: 0, isActive: true,
        });
      const roomy: WhatsAppGuard = { config: { ...waGuardConfig({}), dailyLimit: 100_000, warmup: [100_000] }, senderKey: "uji-sisa-hari-ini" };
      const rows: { case: string; merchantId: string; rules: SegmentRules; template: () => Promise<string>; validDays: number | null; at: Date; guard: WhatsAppGuard | null; refused: string | null }[] = [
        // Today's quota is spent and a one-day voucher ends before tomorrow's sending: the quick promo's sentence.
        { case: "send now, nobody before the voucher ends", merchantId: menu.merchantId, rules: { minOrders: 1 }, template: async () => promoTemplate, validDays: 1, at: now, guard: cappedGuard(), refused: NONE_BEFORE_END_VOUCHER },
        { case: "nobody in the group", merchantId: menu.merchantId, rules: { minOrders: 50 }, template: async () => promoTemplate, validDays: 1, at: now, guard: null, refused: NO_AUDIENCE },
        { case: "nobody in a scheduled group", merchantId: menu.merchantId, rules: { minOrders: 50 }, template: async () => promoTemplate, validDays: null, at: at(2), guard: null, refused: NO_AUDIENCE },
        // Email to WhatsApp-only customers: none of them has an address to send to.
        { case: "email to a group without email", merchantId: menu.merchantId, rules: { minOrders: 1 }, template: () => emailTemplate(menu.merchantId), validDays: null, at: now, guard: cappedGuard(), refused: NO_AUDIENCE },
        // Reverse cases: a schedule is not held to today's quota; a number with room; WhatsApp not live;
        // email has no daily quota.
        { case: "scheduled", merchantId: menu.merchantId, rules: { minOrders: 1 }, template: async () => promoTemplate, validDays: 1, at: at(1, 120), guard: cappedGuard(), refused: null },
        { case: "a number with room today", merchantId: menu.merchantId, rules: { minOrders: 1 }, template: async () => promoTemplate, validDays: 1, at: now, guard: roomy, refused: null },
        { case: "WhatsApp not live", merchantId: menu.merchantId, rules: { minOrders: 1 }, template: async () => promoTemplate, validDays: 1, at: now, guard: null, refused: null },
        { case: "email to email customers", merchantId: mail.merchantId, rules: { minOrders: 1 }, template: () => emailTemplate(mail.merchantId), validDays: 1, at: now, guard: cappedGuard(), refused: null },
      ];
      for (const [i, row] of rows.entries()) {
        const segmentId = await saveSegment(c, row.merchantId, null, { name: `Kelompok ${i}`, description: null, rules: row.rules }, now);
        const voucherProgramId = row.validDays === null ? null : await voucher(row.merchantId, row.validDays);
        const campaignId = await saveCampaign(c, row.merchantId, null, { name: `Form ${i}`, segmentId, templateId: await row.template(), voucherProgramId, holdoutPercent: 0, attributionDays: 7 });
        const run = scheduleCampaign(c, row.merchantId, campaignId, row.at, now, row.guard);
        const status = async () => (await c.selectFrom("crm_campaigns").select("status").where("id", "=", campaignId).executeTakeFirstOrThrow()).status;
        if (row.refused) {
          await expect(run, row.case).rejects.toThrow(row.refused);
          // Nothing changed: the draft stays a draft, to fix and send again.
          expect(await status(), row.case).toBe("draft");
        } else {
          await expect(run, row.case).resolves.toBeUndefined();
          expect(await status(), row.case).toBe("scheduled");
        }
      }
    });

    it("draws an email promo's comparison group from the people email reaches (#601 follow-up)", async () => {
      const mail = await seedMerchant(db, "form-email-pembanding");
      for (let i = 0; i < 25; i++) {
        const r = await applyOrderSnapshot(c, orderSnapshot(mail, { email: `banding${i}@contoh.test`, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        await recordConsent(c, mail.merchantId, r.customerId!, "email", true, "checkout", null, at(0));
        // Confirmed, as through Poin saya: a guest's email promo needs it (ADR-082).
        await c.updateTable("crm_identities").set({ verified_at: at(0) }).where("customer_id", "=", r.customerId!).where("kind", "=", "email").execute();
      }
      const segmentId = await saveSegment(c, mail.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 1 } }, at(1));
      const templateId = await saveTemplate(c, mail.merchantId, null, { name: "Kabar", channel: "email", purpose: "marketing", subject: "Kabar untuk {{nama}}", body: "Halo {{nama}}", providerTemplateName: null });
      const campaignId = await saveCampaign(c, mail.merchantId, null, { name: "Email", segmentId, templateId, voucherProgramId: null, holdoutPercent: 10, attributionDays: 7 });
      // The count the form is checked on, and the draw at send, are the same people.
      const counted = await promoAudience(c, mail.merchantId, { minOrders: 1 }, at(1), { purpose: "marketing", channel: "email", capDays: 7, holdoutPercent: 10, seed: campaignId });
      expect(counted).toEqual({ audience: 23, heldOut: 2, tests: 0 });
      await scheduleCampaign(c, mail.merchantId, campaignId, at(1), at(1), null);
      await runDueCampaigns(c, at(1, 1));
      const rows = await messagesOf(campaignId);
      expect(rows.filter((m) => m.status === "holdout")).toHaveLength(2);
      expect(rows.filter((m) => m.status !== "holdout")).toHaveLength(23);
    });

    it("sends every promo start through the one reach rule (#601 follow-up, source guard)", async () => {
      const { readFileSync } = await import("node:fs");
      const read = (path: string) => readFileSync(path, "utf8");
      const actions = read("src/app/admin/(app)/m/[merchant]/crm/actions.ts");
      expect(actions).toMatch(/import \{[^}]*\bscheduleCampaign\b[^}]*\} from "@\/server\/crm\/send-reach"/);
      // The unchecked write is not reachable by its old name: a screen cannot schedule around the rule.
      expect(await import("@/server/crm/messaging")).not.toHaveProperty("scheduleCampaign");
      expect(read("src/server/crm/quick-promo.ts")).toMatch(/reachRefusal\(trx, merchantId,/);
      // A walk over src/, no shell: the guard holds on any box (Hermes on #609).
      const { readdirSync } = await import("node:fs");
      const callers = (readdirSync("src", { recursive: true }) as string[])
        .map((file) => `src/${String(file).split("\\").join("/")}`)
        .filter((file) => /\.tsx?$/.test(file) && read(file).includes("markCampaignScheduled"));
      expect(callers.sort()).toEqual(["src/server/crm/messaging.ts", "src/server/crm/send-reach.ts"]);
    });

    it("expires after 24 hours of WhatsApp off, not before: Kedaluwarsa, tidak dikirim, not Gagal", async () => {
      expect([PROMO_OFFLINE_HOURS, PROMO_NO_VOUCHER_DAYS]).toEqual([24, 7]);
      const { menu, promoTemplate, known } = await merchantWith("promo-kedaluwarsa", 3, "08137600");
      const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "expire-00000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
      const queuedAt = at(1, 1);
      await runDueCampaigns(c, queuedAt);
      // Queued while WhatsApp was off: the tick opens an offline period. Just under 24 hours later it still waits.
      await dispatchDueMessages(c, null, queuedAt);
      await dispatchDueMessages(c, null, plus(queuedAt, 24 * H - 60_000));
      expect((await messagesOf(campaignId)).map((m) => m.status)).toEqual(["queued", "queued", "queued"]);

      // One message was taken by the sender just before, and is still on its lease when the day passes.
      const [taken] = await messagesOf(campaignId);
      await c.updateTable("crm_messages").set({ claimed_at: queuedAt, send_after: new Date(T0.getTime() - day) }).where("campaign_id", "=", campaignId).where("customer_id", "=", taken.customer_id).execute();

      // WhatsApp connects after 24 hours off: the untaken ones expire on the tick, and the taken one at send.
      const later = plus(queuedAt, 24 * H);
      const sender = new FakeMessageSender();
      await dispatchDueMessages(c, sender, later, 100);
      const ours = new Set((await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", campaignId).execute()).map((m) => m.id));
      expect(sender.sent.filter((m) => ours.has(m.id))).toEqual([]);
      expect(await statuses(campaignId)).toEqual([
        ["suppressed", "promo_expired"],
        ["suppressed", "promo_expired"],
        ["suppressed", "promo_expired"],
      ]);
      // Their vouchers are withdrawn, as cancelling does.
      const vouchers = await c.selectFrom("crm_vouchers").select("status").where("merchant_id", "=", menu.merchantId).execute();
      expect(vouchers.length).toBe(3);
      expect(vouchers.every((v) => v.status === "void")).toBe(true);
      // The tick that found WhatsApp back closed the period.
      expect(await c.selectFrom("crm_whatsapp_offline_periods").select("ended_at").execute()).toEqual([{ ended_at: later }]);

      const summary = (await getCampaign(c, menu.merchantId, campaignId))!;
      expect(summary.counts).toMatchObject({ failed: 0, queued: 0, expired: 3, suppressed: 3 });
      expect(campaignStatus(summary, true)).toMatchObject({ label: PROMO_EXPIRED, tone: "warn" });
      expect(campaignStatus(summary, true).label).not.toMatch(/Gagal/);
    });

    it("adds up separate offline spells, and counts a disconnected session as off", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-putus", 2, "08137610");
      const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "spells-0000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
      const t = at(1, 1);
      await runDueCampaigns(c, t);
      const guard = cappedGuard();
      await spendToday(t);
      // 12 hours off, then a day connected but held by the daily limit, then the session drops for 12 hours.
      await dispatchDueMessages(c, null, t);
      await dispatchDueMessages(c, new FakeMessageSender(), plus(t, 12 * H), 100, { whatsAppGuard: guard });
      await dispatchDueMessages(c, new FakeMessageSender(), plus(t, 36 * H), 100, { whatsAppGuard: guard });
      await c.updateTable("crm_whatsapp_senders").set({ paused_reason: "session_down", paused_until: plus(t, 100 * H) }).where("sender_key", "=", "uji-batas").execute();
      await dispatchDueMessages(c, new FakeMessageSender(), plus(t, 36 * H), 100, { whatsAppGuard: guard });
      await dispatchDueMessages(c, new FakeMessageSender(), plus(t, 48 * H - 60_000), 100, { whatsAppGuard: guard });
      expect((await messagesOf(campaignId)).every((m) => m.status === "queued")).toBe(true);
      await dispatchDueMessages(c, new FakeMessageSender(), plus(t, 48 * H), 100, { whatsAppGuard: guard });
      expect((await statuses(campaignId)).every(([, reason]) => reason === "promo_expired")).toBe(true);
    });

    it("keeps a promo the daily limit holds back going until its voucher expires (reverse case)", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-bertahap", 2, "08137620");
      const { campaignId } = await createQuickPromo(
        c,
        menu.merchantId,
        base({ creationKey: "limit-00000001", templateId: promoTemplate, holdoutPercent: 0, rewardValidDays: 5 }),
        known,
        null,
        at(1),
      );
      const t = at(1, 1);
      await runDueCampaigns(c, t);
      const guard = cappedGuard();
      // Connected all along, but the number has used up its days: three days later it still waits.
      for (const d of [0, 1, 2, 3]) {
        await spendToday(plus(t, d * day));
        await dispatchDueMessages(c, new FakeMessageSender(), plus(t, d * day), 100, { whatsAppGuard: guard });
      }
      expect((await messagesOf(campaignId)).every((m) => m.status === "queued")).toBe(true);
      // Its voucher ran out: the rest stops, as Kedaluwarsa.
      const expiry = (await c.selectFrom("crm_vouchers").select("expires_at").where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).expires_at;
      await dispatchDueMessages(c, new FakeMessageSender(), plus(expiry, 60_000), 100, { whatsAppGuard: guard });
      expect(await statuses(campaignId)).toEqual([
        ["suppressed", "promo_expired"],
        ["suppressed", "promo_expired"],
      ]);
    });

    it("holds a voucher's expiry to the millisecond, on the queue and at the send (#580 S3)", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-tepat", 2, "08137700");
      const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "tepat-0000001", templateId: promoTemplate, holdoutPercent: 0, rewardValidDays: 5 }), known, null, at(1));
      const t = at(1, 1);
      await runDueCampaigns(c, t);
      const guard = cappedGuard();
      // Held back by the daily limit every day, as the queue now spans days (ADR-071).
      await spendToday(t);
      const expiry = (await c.selectFrom("crm_vouchers").select("expires_at").where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).expires_at;

      // One millisecond before the voucher ends: still waiting, and nothing is withdrawn yet.
      await spendToday(plus(expiry, -1));
      await dispatchDueMessages(c, new FakeMessageSender(), plus(expiry, -1), 100, { whatsAppGuard: guard });
      expect(await statuses(campaignId)).toEqual([["queued", null], ["queued", null]]);
      expect((await c.selectFrom("crm_vouchers").select("status").where("merchant_id", "=", menu.merchantId).execute()).every((v) => v.status === "active")).toBe(true);

      // At the expiry instant itself: Kedaluwarsa, and the code is withdrawn so the till never sees it.
      await spendToday(expiry);
      await dispatchDueMessages(c, new FakeMessageSender(), expiry, 100, { whatsAppGuard: guard });
      expect(await statuses(campaignId)).toEqual([["suppressed", "promo_expired"], ["suppressed", "promo_expired"]]);
      expect((await c.selectFrom("crm_vouchers").select("status").where("merchant_id", "=", menu.merchantId).execute()).every((v) => v.status === "void")).toBe(true);
      // Nothing else changed: the guest received nothing, and no row is left behind in the queue.
      expect((await getCampaign(c, menu.merchantId, campaignId))!.counts).toMatchObject({ sent: 0, failed: 0, queued: 0, expired: 2 });
    });

    it("still sends one millisecond before the voucher ends, and stops one the sender already took (#580 S3)", async () => {
      const roomy: WhatsAppGuard = { config: { ...waGuardConfig({}), dailyLimit: 100_000, warmup: [100_000] }, senderKey: "uji-sisa-hari-ini" };
      const promo = async (slug: string, key: string) => {
        const { menu, promoTemplate, known } = await merchantWith(slug, 1, slug === "promo-tepat-kirim" ? "08137750" : "08137760");
        const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: key, templateId: promoTemplate, holdoutPercent: 0, rewardValidDays: 5 }), known, null, at(1));
        await runDueCampaigns(c, at(1, 1));
        const expiry = (await c.selectFrom("crm_vouchers").select("expires_at").where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).expires_at;
        return { campaignId, merchantId: menu.merchantId, expiry };
      };

      // The other side of the rule: alive one millisecond before it ends, so the promo goes out.
      const alive = await promo("promo-tepat-kirim", "tepat-0000002");
      const first = new FakeMessageSender();
      await dispatchDueMessages(c, first, plus(alive.expiry, -1), 100, { whatsAppGuard: roomy });
      expect(first.sent).toHaveLength(1);
      expect(await statuses(alive.campaignId)).toEqual([["sent", null]]);

      // A message the sender took a minute before the end, whose send waits past it: checked again at send.
      const late = await promo("promo-tepat-ditahan", "tepat-0000003");
      await c.updateTable("crm_messages").set({ claimed_at: plus(late.expiry, -60_000), send_after: new Date(T0.getTime() - day) }).where("campaign_id", "=", late.campaignId).execute();
      // No guard this tick: the message was already taken, so it goes straight to the send check.
      const second = new FakeMessageSender();
      await dispatchDueMessages(c, second, late.expiry, 100);
      // It does not go out, and is not recorded as a failure; its code is withdrawn.
      expect(second.sent).toEqual([]);
      expect(await statuses(late.campaignId)).toEqual([["suppressed", "promo_expired"]]);
      expect((await c.selectFrom("crm_vouchers").select("status").where("merchant_id", "=", late.merchantId).execute()).map((v) => v.status)).toEqual(["void"]);
    });

    it("stops a promo without a voucher 7 days after it was queued, not before", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-tanpa", 2, "08137630");
      const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "novoucher-00001", templateId: promoTemplate, holdoutPercent: 0, reward: { kind: "none" } }), known, null, at(1));
      const t = at(1, 1);
      await runDueCampaigns(c, t);
      expect((await messagesOf(campaignId)).every((m) => m.voucher_id === null)).toBe(true);
      await expireStalePromos(c, plus(t, 7 * day - 60_000));
      expect((await messagesOf(campaignId)).every((m) => m.status === "queued")).toBe(true);
      await expireStalePromos(c, plus(t, 7 * day));
      expect((await statuses(campaignId)).every(([, reason]) => reason === "promo_expired")).toBe(true);
    });

    it("reads the number's capacity from the warm-up limits for the spread note", async () => {
      const config = waGuardConfig({});
      // 10.00 WIB on a number that has never sent a promo: 30 a day in week one, 100 in week two, then 200.
      const morning = new Date("2026-03-02T03:00:00Z");
      const fresh = await promoCapacity(c, config, "uji-kapasitas", morning, 15);
      expect(fresh.map((d) => d.slots)).toEqual([30, 30, 30, 30, 30, 30, 30, 100, 100, 100, 100, 100, 100, 100, 200]);
      expect(fresh[0].endsAt).toBe("2026-03-02T13:00:00.000Z");
      // 25 sent today leaves 5; after 20.00 WIB today has none.
      await c.insertInto("crm_whatsapp_senders").values({ sender_key: "uji-kapasitas", first_promo_on: morning, promo_day: morning, promo_count: 25, updated_at: morning }).execute();
      expect((await promoCapacity(c, config, "uji-kapasitas", morning, 2)).map((d) => d.slots)).toEqual([5, 30]);
      expect((await promoCapacity(c, config, "uji-kapasitas", new Date("2026-03-02T13:30:00Z"), 2)).map((d) => d.slots)).toEqual([0, 30]);
    });

    it("leaves a fresh promo alone (reverse case)", async () => {
      const { menu, promoTemplate, known } = await merchantWith("promo-segar", 2, "08137700");
      const { campaignId } = await createQuickPromo(c, menu.merchantId, base({ creationKey: "fresh-000000001", templateId: promoTemplate, holdoutPercent: 0 }), known, null, at(1));
      await runDueCampaigns(c, at(1, 1));
      await expireStalePromos(c, at(1, 2));
      expect((await messagesOf(campaignId)).every((m) => m.status === "queued")).toBe(true);
    });
  });

  it("sends again from the promo screen (?lagi=) with the source's skips and comparison group (#593 review, major)", async () => {
    const { menu, customers, phones, promoTemplate, known } = await merchantWith("promo-lagi-layar", 40, "08137560");
    const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "screen-first-001", templateId: promoTemplate, holdoutPercent: 20 }), known, null, at(1));
    // Not finished yet: the screen cannot send it again.
    await expect(
      createQuickPromo(c, menu.merchantId, base({ creationKey: "screen-early-001", templateId: promoTemplate, holdoutPercent: 20, sourceCampaignId: first.campaignId }), known, null, at(1)),
    ).rejects.toThrow(/belum selesai/);
    await runDueCampaigns(c, at(1, 1));
    await firstInQueue(first.campaignId);
    await dispatchDueMessages(c, new FakeMessageSender(), at(1, 2), 40);
    const firstMessages = await messagesOf(first.campaignId);
    const held = new Set(firstMessages.filter((m) => m.status === "holdout").map((m) => m.customer_id));
    expect(held.size).toBe(8);
    const treated = firstMessages.filter((m) => m.status === "sent").map((m) => m.customer_id);
    const returning = treated[0];
    await applyOrderSnapshot(c, orderSnapshot(menu, { phone: phones[customers.indexOf(returning)], lines: [{ dish: "Croissant" }], at: at(3) }), at(3), { rewardOnSale: ALWAYS_ON_SALE });
    const stillHolding = treated.slice(1, 4);
    await c.updateTable("crm_vouchers").set({ status: "void" }).where("merchant_id", "=", menu.merchantId).where("customer_id", "not in", stillHolding).execute();

    // Another merchant's promo is not a source.
    const other = await merchantWith("promo-lagi-lain", 1, "08137570");
    await expect(
      createQuickPromo(c, other.menu.merchantId, base({ creationKey: "screen-other-001", templateId: other.promoTemplate, holdoutPercent: 0, sourceCampaignId: first.campaignId }), other.known, null, at(10)),
    ).rejects.toThrow(/tidak ditemukan/);

    // Ten days on, the screen's count (with the source's options) is what the send queues.
    const options = await sendAgainOptions(c, menu.merchantId, first.campaignId, at(10));
    const shown = await promoAudience(c, menu.merchantId, { minOrders: 1 }, at(10), { purpose: "marketing", channel: "whatsapp", capDays: 7, holdoutPercent: 20, seed: "screen-seed", ...options });
    const again = await createQuickPromo(c, menu.merchantId, base({ creationKey: "screen-again-001", templateId: promoTemplate, holdoutPercent: 20, sourceCampaignId: first.campaignId }), known, null, at(10));
    const row = await c.selectFrom("crm_campaigns").select("source_campaign_id").where("id", "=", again.campaignId).executeTakeFirstOrThrow();
    expect(row.source_campaign_id).toBe(first.campaignId);
    await runDueCampaigns(c, at(10, 1));
    const second = await messagesOf(again.campaignId);
    const reached = new Set(second.map((m) => m.customer_id));
    // Who came back, and who still holds the first voucher, are left out.
    expect(reached.has(returning)).toBe(false);
    for (const id of stillHolding) expect(reached.has(id)).toBe(false);
    // The same comparison group, not a fresh draw.
    expect(new Set(second.filter((m) => m.status === "holdout").map((m) => m.customer_id))).toEqual(new Set([...held].filter((id) => reached.has(id))));
    expect(second.filter((m) => m.status === "queued")).toHaveLength(shown.audience);
    expect(second.filter((m) => m.status === "holdout")).toHaveLength(shown.heldOut);
  });

  it("finds the chip a promo went to from its group's stored rules, not its name (#593 review, minor 3)", async () => {
    const shop = await seedMerchant(db, "promo-chip");
    for (const group of PROMO_GROUPS) {
      const id = await saveSegment(c, shop.merchantId, null, { name: `x-${group.key}`, description: null, rules: group.rules(at(1)), oneOff: true }, at(1));
      const stored = (await getSegment(c, shop.merchantId, id))!;
      expect(promoGroupForRules(stored.rules, at(1))?.key, group.key).toBe(group.key);
    }
    expect(promoGroupForRules({ minOrders: 1 }, at(1))).toBeNull();
  });

  /**
   * "Kirim lagi" from every way a promo is made (#593 audit, after two majors on it). Each row makes a
   * sent promo the way the product does; the runner then sends it again from the screen, with the
   * wrong chip's rules on purpose, and checks: the source is carried, its group is the new promo's
   * group, who came back / still holds the voucher / still waits are left out, the comparison group is
   * the source's, the screen's count is what is queued, and the name and kind the screen shows.
   */
  type Made = { campaignId: string; rules: SegmentRules; kind: PromoKind; style: PromoStyle | null; name: string };
  type Shop = Awaited<ReturnType<typeof merchantWith>>;
  const sendAgainRows: { name: string; prefix: string; t1: Date; t2: Date; prepare: (shop: Shop, t1: Date) => Promise<Made> }[] = [
    {
      name: "a chip promo (Pelanggan setia)",
      prefix: "08137700",
      t1: at(1),
      t2: at(3),
      prepare: async ({ menu, known }, t1) => {
        await c.updateTable("crm_customers").set({ order_count: 3 }).where("merchant_id", "=", menu.merchantId).execute();
        const rules = findPromoGroup("loyal")!.rules(t1);
        const template = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("loyal", "formal"));
        const made = await createQuickPromo(c, menu.merchantId, base({ creationKey: "row-chip-0001", name: "Pelanggan setia", rules, templateId: template.id, holdoutPercent: 20 }), known, null, t1);
        return { campaignId: made.campaignId, rules, kind: "loyal", style: "formal", name: "Pelanggan setia" };
      },
    },
    ...(["lapsed_loyal", "birthday_week"] as const).map((kind) => ({
      name: `a ${kind} suggestion card promo (no chip matches)`,
      prefix: kind === "lapsed_loyal" ? "08137710" : "08137720",
      t1: kind === "lapsed_loyal" ? at(40) : at(1),
      t2: kind === "lapsed_loyal" ? at(42) : at(3),
      prepare: async ({ menu, known }: Shop, t1: Date): Promise<Made> => {
        // lapsed_loyal: 3 orders, the last 40 days back. birthday_week: a birthday on 8 March, within six days of both sends.
        if (kind === "lapsed_loyal") await c.updateTable("crm_customers").set({ order_count: 3 }).where("merchant_id", "=", menu.merchantId).execute();
        else await c.updateTable("crm_customers").set({ birth_date: "1990-03-08" }).where("merchant_id", "=", menu.merchantId).execute();
        const rules = SUGGESTION_RULES[kind];
        const promoKind = SUGGESTION_PROMO_KIND[kind]!;
        expect(promoGroupForRules(rules, t1)).toBeNull();
        expect(promoKindForRules(rules, t1)).toBe(promoKind);
        const template = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey(promoKind, "singkat"));
        // What sendSuggestion makes: the suggestion's own rules, through createQuickPromo.
        const made = await createQuickPromo(c, menu.merchantId, base({ creationKey: `row-${kind}-01`, name: "Saran hari ini", rules, templateId: template.id, holdoutPercent: 20 }), known, null, t1);
        return { campaignId: made.campaignId, rules, kind: promoKind, style: "singkat", name: "Saran hari ini" };
      },
    })),
    {
      name: "a Studio promo to a saved group, with a typed message (no style key)",
      prefix: "08137730",
      t1: at(1),
      t2: at(3),
      prepare: async ({ menu, promoTemplate }, t1) => {
        const rules: SegmentRules = { minOrders: 1, orderedWithinDays: 30 };
        const segmentId = await saveSegment(c, menu.merchantId, null, { name: "Tamu bulan ini", description: null, rules }, t1);
        const campaignId = await saveCampaign(c, menu.merchantId, null, { name: "Promo Studio", segmentId, templateId: promoTemplate, voucherProgramId: null, holdoutPercent: 20, attributionDays: 14 });
        await scheduleCampaign(c, menu.merchantId, campaignId, t1, t1);
        return { campaignId, rules, kind: "everyone", style: null, name: "Promo Studio" };
      },
    },
    {
      name: "a send again of a send again (chain)",
      prefix: "08137740",
      t1: at(1),
      t2: at(5),
      prepare: async ({ menu, known }, t1) => {
        const rules = findPromoGroup("everyone")!.rules(t1);
        const template = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"));
        const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "row-chain-001", name: "Semua", rules, templateId: template.id, holdoutPercent: 20 }), known, null, t1);
        await sendAndVoid(menu.merchantId, first.campaignId, t1, 6);
        // The first send again, two days on: it carries the first's comparison group and skips.
        const t = new Date(t1.getTime() + 2 * day);
        const second = await createQuickPromo(c, menu.merchantId, base({ creationKey: "row-chain-002", name: sendAgainName("Semua"), rules: {}, templateId: template.id, holdoutPercent: 20, sourceCampaignId: first.campaignId }), known, null, t);
        return { campaignId: second.campaignId, rules, kind: "everyone", style: "santai", name: "Semua · lagi" };
      },
    },
  ];

  /**
   * Marks a campaign's queued messages sent, but the last `leaveQueued`, as if the daily limit held
   * them. Direct, not through the global dispatcher, so other tests' queues cannot change the result.
   */
  async function markSent(campaignId: string, at: Date, leaveQueued = 0) {
    const queued = await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", campaignId).where("status", "=", "queued").orderBy("id").execute();
    const ids = queued.slice(0, queued.length - leaveQueued).map((m) => m.id);
    if (ids.length) await c.updateTable("crm_messages").set({ status: "sent", sent_at: at, claimed_at: at }).where("id", "in", ids).execute();
  }

  /** Runs and sends a promo, then voids every voucher but those of `keep` treated customers. */
  async function sendAndVoid(merchantId: string, campaignId: string, t: Date, keep: number) {
    await runDueCampaigns(c, new Date(t.getTime() + 60_000));
    await markSent(campaignId, new Date(t.getTime() + 120_000));
    const treated = (await messagesOf(campaignId)).filter((m) => m.status === "sent").map((m) => m.customer_id);
    const kept = treated.slice(0, keep);
    await c
      .updateTable("crm_vouchers")
      .set({ status: "void" })
      .where("merchant_id", "=", merchantId)
      .$if(kept.length > 0, (q) => q.where("customer_id", "not in", kept))
      .execute();
  }

  it.each(sendAgainRows)("sends again $name: source carried, same group, skips applied, same comparison group, count kept", async ({ prefix, t1, t2, prepare }) => {
    const shop = await merchantWith(`lagi-${prefix}`, 40, prefix);
    const { menu, customers, phones, known } = shop;
    await c.insertInto("crm_programs").values({ merchant_id: menu.merchantId, promo_cap_days: 0 }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ promo_cap_days: 0 })).execute();
    const made = await prepare(shop, t1);
    // Not sent yet: no send again, and the screen says why.
    expect(await lookUpSendAgain(c, menu.merchantId, made.campaignId, t1)).toEqual({ ok: false, reason: "not_sent" });
    // Run at the promo's own time (the chain's second send goes two days after t1).
    const due = (await c.selectFrom("crm_campaigns").select("scheduled_at").where("id", "=", made.campaignId).executeTakeFirstOrThrow()).scheduled_at!;
    await runDueCampaigns(c, new Date(due.getTime() + 60_000));
    // Four still wait behind the daily limit when it is sent again.
    await markSent(made.campaignId, new Date(due.getTime() + 120_000), 4);
    const sourceMessages = await messagesOf(made.campaignId);
    const held = new Set((await chainHoldoutIds(c, menu.merchantId, made.campaignId)).values());
    expect(held.size).toBeGreaterThan(0);
    const treated = sourceMessages.filter((m) => m.status === "sent").map((m) => m.customer_id);
    const waiting = sourceMessages.filter((m) => m.status === "queued").map((m) => m.customer_id);
    expect(waiting.length).toBeGreaterThan(0);
    // The screen's note says how many still wait, so a "· 0" while they do is explained (QA on #604).
    expect(await chainWaitingCount(c, menu.merchantId, made.campaignId)).toBe(waiting.length);
    expect(await chainWaitingCount(c, "00000000-0000-4000-8000-000000000000", made.campaignId)).toBe(0);
    const returning = treated[0];
    await applyOrderSnapshot(c, orderSnapshot(menu, { phone: phones[customers.indexOf(returning)], lines: [{ dish: "Croissant" }], at: new Date(t2.getTime() - 3600_000) }), new Date(t2.getTime() - 3600_000), { rewardOnSale: ALWAYS_ON_SALE });
    // A promo without a voucher has nobody holding one.
    const holding = sourceMessages.filter((m) => m.status === "sent" && m.voucher_id).map((m) => m.customer_id).slice(1, 4);
    await c.updateTable("crm_vouchers").set({ status: "void" }).where("merchant_id", "=", menu.merchantId).where("customer_id", "not in", [...holding, ...waiting]).execute();

    // What the screen shows: the promo's own group, name, kind and style, from the campaign.
    const found = await lookUpSendAgain(c, menu.merchantId, made.campaignId, t2);
    expect(found).toEqual({ ok: true, source: { campaignId: made.campaignId, name: made.name, rules: made.rules, kind: made.kind, style: made.style, channel: "whatsapp" } });
    // Merchant scope: another merchant's id is missing, never its promo.
    expect(await lookUpSendAgain(c, "00000000-0000-4000-8000-000000000000", made.campaignId, t2)).toEqual({ ok: false, reason: "missing" });
    const shown = await promoAudience(c, menu.merchantId, made.rules, t2, { purpose: "marketing", channel: "whatsapp", capDays: 0, holdoutPercent: 20, seed: "screen-seed", ...(await sendAgainOptions(c, menu.merchantId, made.campaignId, t2)) });
    expect(shown.audience).toBeGreaterThan(0);

    // The send, with the wrong chip's rules ({} is "Semua"): the source's group goes out.
    const template = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey(made.kind, "santai"));
    const again = await createQuickPromo(c, menu.merchantId, base({ creationKey: `again-${prefix}`, name: sendAgainName(made.name), rules: { minOrders: 99 }, templateId: template.id, holdoutPercent: 20, sourceCampaignId: made.campaignId }), known, null, t2);
    const row = await c.selectFrom("crm_campaigns").select(["source_campaign_id", "segment_id", "name"]).where("id", "=", again.campaignId).executeTakeFirstOrThrow();
    expect(row.source_campaign_id).toBe(made.campaignId);
    expect(row.name).toBe(`${made.name.replace(/ · lagi$/, "")} · lagi`);
    expect((await getSegment(c, menu.merchantId, row.segment_id))!.rules).toEqual(made.rules);
    await runDueCampaigns(c, new Date(t2.getTime() + 60_000));
    const second = await messagesOf(again.campaignId);
    const reached = new Set(second.map((m) => m.customer_id));
    expect(reached.has(returning)).toBe(false);
    for (const id of holding) expect(reached.has(id), "still holds the voucher").toBe(false);
    for (const id of waiting) expect(reached.has(id), "still waits for the first message").toBe(false);
    expect(new Set(second.filter((m) => m.status === "holdout").map((m) => m.customer_id))).toEqual(new Set([...held].filter((id) => reached.has(id))));
    expect(second.filter((m) => m.status === "queued")).toHaveLength(shown.audience);
    expect(second.filter((m) => m.status === "holdout")).toHaveLength(shown.heldOut);
  });

  it("refuses to send again what cannot be, and says why: not sent, cancelled, another merchant's, another channel (#593 audit, #605)", async () => {
    const { menu, promoTemplate, known } = await merchantWith("lagi-weigert", 3, "08137750");
    const scheduled = await createQuickPromo(c, menu.merchantId, base({ creationKey: "refuse-sched-01", templateId: promoTemplate, holdoutPercent: 0, sendAt: at(5) }), known, null, at(1));
    expect(await lookUpSendAgain(c, menu.merchantId, scheduled.campaignId, at(1))).toEqual({ ok: false, reason: "not_sent" });
    await cancelCampaign(c, menu.merchantId, scheduled.campaignId);
    // Cancelled is said apart from "belum selesai terkirim" (QA on #604).
    expect(await lookUpSendAgain(c, menu.merchantId, scheduled.campaignId, at(1))).toEqual({ ok: false, reason: "cancelled" });
    const email = await saveTemplate(c, menu.merchantId, null, { name: "Email", channel: "email", purpose: "marketing", subject: "Promo", body: "Halo {{nama}}", providerTemplateName: null });
    const segmentId = await saveSegment(c, menu.merchantId, null, { name: "Semua email", description: null, rules: {} }, at(1));
    const byEmail = await saveCampaign(c, menu.merchantId, null, { name: "Promo email", segmentId, templateId: email, voucherProgramId: null, holdoutPercent: 0, attributionDays: 14 });
    await c.updateTable("crm_campaigns").set({ status: "sent", started_at: at(1) }).where("id", "=", byEmail).execute();
    // An email promo is sent again, by email only (#605, ADR-082): never by WhatsApp to the same comparison group.
    expect(await lookUpSendAgain(c, menu.merchantId, byEmail, at(2))).toMatchObject({ ok: true, source: { channel: "email" } });
    await expect(createQuickPromo(c, menu.merchantId, base({ creationKey: "refuse-email-01", templateId: promoTemplate, holdoutPercent: 0, sourceCampaignId: byEmail }), known, null, at(2))).rejects.toThrow("Promo ini dikirim lewat email, jadi dikirim lagi lewat email.");
    expect(await lookUpSendAgain(c, menu.merchantId, "00000000-0000-4000-8000-000000000001", at(2))).toEqual({ ok: false, reason: "missing" });
    // A promo's group cannot be deleted while a promo uses it, so "Kirim lagi" never finds it gone.
    await expect(deleteSegment(c, menu.merchantId, segmentId)).rejects.toThrow(/dipakai promo/);
    // Every reason has a sentence on the screen; none falls back silently to another group.
    for (const reason of ["missing", "not_sent", "cancelled"] as const) expect(SEND_AGAIN_REFUSALS[reason]).toMatch(/ini promo baru\.$/);
    // Points reminders and the starter pack's automatic messages are not promos: no "Kirim lagi" to start from.
    expect(SUGGESTION_PROMO_KIND.points_expiring).toBeNull();
    expect(sendAgainName("Semua · lagi · lagi")).toBe("Semua · lagi");
  });

  it("walks a chain of any length back to the first send's comparison group and start (#593 audit: it stopped at ten)", async () => {
    const { menu, customers, phones, promoTemplate, known } = await merchantWith("lagi-panjang", 40, "08137760");
    await c.insertInto("crm_programs").values({ merchant_id: menu.merchantId, promo_cap_days: 0 }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ promo_cap_days: 0 })).execute();
    const first = await createQuickPromo(c, menu.merchantId, base({ creationKey: "long-chain-000", templateId: promoTemplate, holdoutPercent: 20 }), known, null, at(1));
    await sendAndVoid(menu.merchantId, first.campaignId, at(1), 0);
    const held = await chainHoldoutIds(c, menu.merchantId, first.campaignId);
    expect(held.size).toBe(8);
    const sent = (await messagesOf(first.campaignId)).filter((m) => m.status === "sent").map((m) => m.customer_id);
    await applyOrderSnapshot(c, orderSnapshot(menu, { phone: phones[customers.indexOf(sent[0])], lines: [{ dish: "Croissant" }], at: at(1, 30) }), at(1, 30), { rewardOnSale: ALWAYS_ON_SALE });
    let last = first.campaignId;
    for (let hop = 1; hop <= 12; hop++) {
      const next = await createQuickPromo(c, menu.merchantId, base({ creationKey: `long-chain-${String(hop).padStart(3, "0")}`, templateId: promoTemplate, holdoutPercent: 20, sourceCampaignId: last }), known, null, at(2));
      // Marked sent without sending: only the chain's links matter here.
      await c.updateTable("crm_campaigns").set({ status: "sent", started_at: at(2) }).where("id", "=", next.campaignId).execute();
      last = next.campaignId;
    }
    expect(await chainHoldoutIds(c, menu.merchantId, last)).toEqual(held);
    // Who came back after the FIRST send (not after the twelfth) is still left out.
    expect((await sendAgainSkips(c, menu.merchantId, last, at(3))).has(sent[0])).toBe(true);
  });
});


describe("Kirim on the promo screen (QA re-smoke of #511, R4; review 5588323952)", () => {
  const ready = { whatsAppReady: true, styleReady: true, freeDishMissing: false };

  it("is blocked for a send now to nobody, with the server's own words", () => {
    expect(promoSendBlock({ ...ready, audience: 0, scheduled: false })).toBe(NO_AUDIENCE);
  });

  it("is not blocked by the page-load count once a date is picked: the server counts at that date (the reverse case)", () => {
    expect(promoSendBlock({ ...ready, audience: 0, scheduled: true })).toBeNull();
    expect(promoSendBlock({ ...ready, audience: 3, scheduled: false })).toBeNull();
  });

  it("still says why for the other blocks, scheduled or not", () => {
    expect(promoSendBlock({ ...ready, whatsAppReady: false, audience: 3, scheduled: true })).toMatch(/WhatsApp belum tersambung/);
    expect(promoSendBlock({ ...ready, styleReady: false, audience: 3, scheduled: false })).toMatch(/belum disetujui/);
    expect(promoSendBlock({ ...ready, freeDishMissing: true, audience: 3, scheduled: true })).toMatch(/Pilih item menu/);
  });
});

describe("the sentence under Kirim (review 5588763881, minor)", () => {
  const state = { audience: 12, heldOut: 2, capDays: 7, measure: true };

  it("gives the screen's count and today's cap window for a send now", () => {
    expect(promoAudienceNote({ ...state, scheduled: false })).toBe(
      "12 orang sudah disaring: setuju terima promo, punya nomor, belum dapat promo 7 hari terakhir. 2 orang lagi sengaja tidak dikirimi untuk mengukur hasil.",
    );
  });

  it("says a group under 20 people is sent to in full, without a measure (#587 item 5)", () => {
    expect(promoAudienceNote({ audience: 3, heldOut: 0, capDays: 7, measure: true, scheduled: false })).toBe(
      "3 orang sudah disaring: setuju terima promo, punya nomor, belum dapat promo 7 hari terakhir. Di bawah 20 orang, semua dikirimi dan hasilnya tidak diukur.",
    );
    expect(promoAudienceNote({ audience: 0, heldOut: 0, capDays: 7, measure: true, scheduled: false })).not.toMatch(/Di bawah/);
    expect(promoAudienceNote({ audience: 3, heldOut: 0, capDays: 7, measure: false, scheduled: false })).not.toMatch(/Di bawah/);
  });

  it("promises no number and no 'hari terakhir' once a date is picked (the reverse case)", () => {
    const note = promoAudienceNote({ ...state, scheduled: true });
    expect(note).toBe(
      "Penerima dihitung saat promo dikirim: yang setuju terima promo, punya nomor, dan belum dapat promo 7 hari sebelum waktu kirim. Sebagian sengaja tidak dikirimi untuk mengukur hasil.",
    );
    expect(note).not.toMatch(/12|hari terakhir/);
  });
});

describe("a group chip on the promo screen (review 5588933791, minor)", () => {
  const group = { label: "Ulang tahun bulan ini", audience: 12, heldOut: 2 };

  it("shows today's count for a send now, with the held-out guests unless results are measured", () => {
    expect(promoChipLabel(group, { measure: true, scheduled: false })).toBe("Ulang tahun bulan ini · 12");
    expect(promoChipLabel(group, { measure: false, scheduled: false })).toBe("Ulang tahun bulan ini · 14");
  });

  it("shows no count once a date is picked: the send counts at its own time (the reverse case)", () => {
    expect(promoChipLabel(group, { measure: true, scheduled: true })).toBe("Ulang tahun bulan ini");
    expect(promoChipLabel({ ...group, audience: 0, heldOut: 0 }, { measure: false, scheduled: true })).toBe("Ulang tahun bulan ini");
  });
});
