/**
 * `sendQuickPromo`, called directly, refuses what the promo screen blocks (#621, QA S3 on the local
 * smoke of 28 Oct): with the queue full (915 waiting in QA's run) a request that skipped the screen
 * made a scheduled promo that would reach nobody. The server applies the screen's rules before it
 * saves anything, in the screen's own sentences, and leaves no campaign, group or voucher behind.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { runDueCampaigns } from "@/server/crm/messaging";
import { NO_AUDIENCE } from "@/lib/crm/promo-copy";
import { NONE_BEFORE_END_NO_VOUCHER, NONE_BEFORE_END_VOUCHER } from "@/lib/crm/promo-spread";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

const state = vi.hoisted(() => ({ db: null as unknown, merchantId: "" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/db/client", () => ({ getDb: () => state.db }));
vi.mock("@/server/auth/session", () => ({
  requireMerchant: async () => ({ access: { merchantId: state.merchantId, membershipId: "00000000-0000-4000-8000-0000000000aa", permissions: new Set(["crm.campaign", "crm.write"]) } }),
}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/_lib/access", () => ({ crmStoreScope: async () => null }));
vi.mock("@/server/telemetry/staff", () => ({
  trackStaffAction: () => undefined,
  trackStaffActionDenied: () => undefined,
  trackStaffActionRejected: () => undefined,
  trackAiUse: () => undefined,
  aiAssistEnabled: async () => false,
}));

const NOW = new Date("2026-10-28T03:00:00Z"); // 10:00 in Jakarta, inside the send hours
const day = 86_400_000;

describe.skipIf(!testDatabaseUrl)("sendQuickPromo, called directly, applies the screen's blocks (#621)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let sendQuickPromo: typeof import("@/app/admin/(app)/m/[merchant]/crm/promo-actions").sendQuickPromo;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
    state.db = db;
    ({ sendQuickPromo } = await import("@/app/admin/(app)/m/[merchant]/crm/promo-actions"));
  });
  afterAll(async () => db?.destroy());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    // WhatsApp live, one promo a day: a small queue already fills the week (QA's 915 in the small).
    vi.stubEnv("OPENWA_BASE_URL", "https://openwa.example.test");
    vi.stubEnv("OPENWA_API_KEY", "kunci-uji");
    vi.stubEnv("OPENWA_SESSION_ID", "sesi-uji-621");
    vi.stubEnv("WA_PROMO_DAILY_LIMIT", "1");
    vi.stubEnv("WA_PROMO_WARMUP", "1");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  async function merchantWith(slug: string, n: number) {
    const menu = await seedMerchant(db, slug);
    const prefix = `0814${String(++seq).padStart(3, "0")}`;
    for (let i = 0; i < n; i++) {
      const r = await applyOrderSnapshot(c, orderSnapshot(menu, { phone: `${prefix}${String(i).padStart(4, "0")}`, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: new Date(NOW.getTime() - 60 * day) }), new Date(NOW.getTime() - 60 * day), { rewardOnSale: ALWAYS_ON_SALE });
      await recordConsent(c, menu.merchantId, r.customerId!, "whatsapp", true, "checkout", null, new Date(NOW.getTime() - 60 * day));
    }
    return menu;
  }
  const form = (over: Record<string, unknown> = {}) => ({
    group: "everyone",
    reward: { kind: "none" },
    minSpend: 0,
    validDays: 14,
    style: "santai",
    measure: false,
    sendAt: null,
    creationKey: `kunci-${randomUUID()}`,
    holdoutSeed: randomUUID(),
    ...over,
  });
  const campaignsOf = async (merchantId: string) => (await c.selectFrom("crm_campaigns").select("id").where("merchant_id", "=", merchantId).execute()).length;
  const rowsOf = async (merchantId: string) => ({
    campaigns: await campaignsOf(merchantId),
    segments: (await c.selectFrom("crm_segments").select("id").where("merchant_id", "=", merchantId).execute()).length,
    vouchers: (await c.selectFrom("crm_voucher_programs").select("id").where("merchant_id", "=", merchantId).execute()).length,
  });

  it("refuses on the server what the screen disables, and leaves nothing saved", async () => {
    // Another merchant's promo fills the number's queue: 10 waiting against a week of one a day.
    const busy = await merchantWith("antrean-621", 10);
    state.merchantId = busy.merchantId;
    expect(await sendQuickPromo("antrean-621", form({ creationKey: "kunci-antrean-0001" }) as never)).toMatchObject({ ok: true });
    await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
    expect((await c.selectFrom("crm_messages").select("id").where("merchant_id", "=", busy.merchantId).where("status", "=", "queued").execute()).length).toBe(10);

    const cases: { case: string; slug: string; n: number; form: Record<string, unknown>; error: string | RegExp | null; env?: Record<string, string> }[] = [
      // The screen's "Kirim" is off; the request skips the screen.
      { case: "queue full, no voucher", slug: "sk-tanpa-voucher", n: 5, form: {}, error: NONE_BEFORE_END_NO_VOUCHER },
      { case: "queue full, voucher of 1 day", slug: "sk-voucher-1", n: 5, form: { reward: { kind: "amount", amount: 5_000 }, validDays: 1 }, error: NONE_BEFORE_END_VOUCHER },
      { case: "nobody in the group", slug: "sk-kosong", n: 5, form: { group: "birthday" }, error: NO_AUDIENCE },
      { case: "free dish not on the menu", slug: "sk-menu-hilang", n: 5, form: { reward: { kind: "free_dish", dishId: randomUUID() } }, error: /tidak ada|Pilih item|menu/i },
      { case: "WhatsApp off", slug: "sk-wa-mati", n: 5, form: {}, error: "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.", env: { OPENWA_BASE_URL: "", CRM_MESSAGE_SENDER: "off" } },
      // Reverse cases: what the screen leaves on goes through.
      { case: "scheduled for later, same queue", slug: "sk-nanti", n: 5, form: { sendAt: new Date(NOW.getTime() + 2 * day).toISOString() }, error: null },
      { case: "WhatsApp not live (development fake)", slug: "sk-fake", n: 5, form: {}, error: null, env: { OPENWA_BASE_URL: "", OPENWA_API_KEY: "", OPENWA_SESSION_ID: "" } },
    ];
    for (const row of cases) {
      const menu = await merchantWith(row.slug, row.n);
      state.merchantId = menu.merchantId;
      for (const [key, value] of Object.entries(row.env ?? {})) vi.stubEnv(key, value);
      const before = await rowsOf(menu.merchantId);
      const answer = await sendQuickPromo(row.slug, form(row.form) as never);
      if (row.error) {
        expect(answer, row.case).toMatchObject({ ok: false });
        if (!answer.ok && typeof row.error === "string") expect(answer.error, row.case).toBe(row.error);
        else if (!answer.ok) expect(answer.error, row.case).toMatch(row.error);
        // Nothing saved: no promo, no group, no voucher programme.
        expect(await rowsOf(menu.merchantId), row.case).toEqual(before);
      } else {
        expect(answer, row.case).toMatchObject({ ok: true });
        expect((await rowsOf(menu.merchantId)).campaigns, row.case).toBe(before.campaigns + 1);
      }
      vi.unstubAllEnvs();
      vi.stubEnv("OPENWA_BASE_URL", "https://openwa.example.test");
      vi.stubEnv("OPENWA_API_KEY", "kunci-uji");
      vi.stubEnv("OPENWA_SESSION_ID", "sesi-uji-621");
      vi.stubEnv("WA_PROMO_DAILY_LIMIT", "1");
      vi.stubEnv("WA_PROMO_WARMUP", "1");
    }
  });

  it("sends by email when asked (#605): its own readiness, its own count, never WhatsApp's queue", async () => {
    // Guests with a confirmed email and email consent, beside the full WhatsApp queue of the test above.
    const menu = await merchantWith("sk-email", 3);
    const customers = await c.selectFrom("crm_customers").select("id").where("merchant_id", "=", menu.merchantId).execute();
    for (const [i, { id }] of customers.entries()) {
      await c.insertInto("crm_identities").values({ merchant_id: menu.merchantId, customer_id: id, kind: "email", value: `sk${i}@contoh.test`, verified_at: NOW, created_at: NOW }).execute();
      await recordConsent(c, menu.merchantId, id, "email", true, "email_confirm", null, NOW);
    }
    state.merchantId = menu.merchantId;
    const before = await rowsOf(menu.merchantId);
    // No unsubscribe link can be made yet: refused before anything is saved.
    expect(await sendQuickPromo("sk-email", form({ channel: "email" }) as never)).toEqual({ ok: false, error: "Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana." });
    expect(await rowsOf(menu.merchantId)).toEqual(before);

    vi.stubEnv("CRM_UNSUBSCRIBE_SECRET", "f".repeat(40));
    vi.stubEnv("SITE_URL", "https://servana.example.id");
    // The WhatsApp queue is full for a week, which does not hold an email promo.
    const answer = await sendQuickPromo("sk-email", form({ channel: "email" }) as never);
    expect(answer).toMatchObject({ ok: true, audience: 3, tests: 0 });
    const campaignId = answer.ok ? answer.campaignId : "";
    const sent = await c.selectFrom("crm_campaigns as k").innerJoin("crm_message_templates as t", "t.id", "k.template_id").select(["t.channel", "t.style_key"]).where("k.id", "=", campaignId).executeTakeFirstOrThrow();
    expect(sent).toEqual({ channel: "email", style_key: "promo.everyone.santai" });

    // "Kirim lagi" of the email promo goes by email whatever the form says.
    await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
    await c.updateTable("crm_messages").set({ status: "sent", sent_at: NOW }).where("campaign_id", "=", campaignId).execute();
    vi.setSystemTime(new Date(NOW.getTime() + 8 * day));
    const again = await sendQuickPromo("sk-email", form({ channel: "whatsapp", sourceCampaignId: campaignId }) as never);
    expect(again).toMatchObject({ ok: true });
    const againChannel = await c.selectFrom("crm_campaigns as k").innerJoin("crm_message_templates as t", "t.id", "k.template_id").select("t.channel").where("k.id", "=", again.ok ? again.campaignId : "").executeTakeFirstOrThrow();
    expect(againChannel.channel).toBe("email");

    // A channel the form cannot name is refused.
    expect(await sendQuickPromo("sk-email", form({ channel: "sms" }) as never)).toEqual({ ok: false, error: "Pilih kirim lewat WhatsApp, email, atau WhatsApp dan email." });
  });
});
