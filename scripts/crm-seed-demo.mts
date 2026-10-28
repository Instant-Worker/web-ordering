// Fills CRM with a believable history for one merchant, for development and demos:
// members with phone numbers, four months of orders from the merchant's own menu, consents,
// segments, a sent campaign, automations, an offer rule and recommendation scores.
//
//   npm run crm:seed-demo -- --merchant nostro-cafe
//
// Orders go straight into CRM (not the ordering tables), so nothing reaches the POS or payments.
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { DB } from "../src/server/db/types.ts";
import type { OrderSnapshot, OrderSnapshotItem } from "../src/server/crm/contracts.ts";
import { crmDb } from "../src/server/crm/db.ts";
import { recordConsent, updateProfile } from "../src/server/crm/customers.ts";
import { FakeMessageSender, dispatchDueMessages, runDueCampaigns, saveAutomation, saveCampaign, saveTemplate } from "../src/server/crm/messaging.ts";
import { scheduleCampaign } from "../src/server/crm/send-reach.ts";
import { applyOrderSnapshot } from "../src/server/crm/orders.ts";
import { computeAffinities, getRecommendations, recordOfferOutcome } from "../src/server/crm/recommendations.ts";
import { SEGMENT_PRESETS, saveSegment } from "../src/server/crm/segments.ts";
import { saveVoucherProgram } from "../src/server/crm/vouchers.ts";

const { values } = parseArgs({ options: { merchant: { type: "string", default: "nostro-cafe" }, customers: { type: "string", default: "300" } } });
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("Demo data must not be written to production.");
  process.exit(1);
}

const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: process.env.DATABASE_URL }) }) });
const crm = crmDb(db);

let seed = 42;
const random = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
  return seed / 2 ** 31;
};
const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];

const FIRST = ["Rani", "Dimas", "Sari", "Budi", "Ayu", "Putri", "Agus", "Nadia", "Fajar", "Indah", "Rizky", "Maya", "Yoga", "Citra", "Bayu", "Dewi", "Arif", "Laras"];
const LAST = ["Pratama", "Wijaya", "Saputra", "Lestari", "Hidayat", "Kusuma", "Nugroho", "Permata", "Santoso", "Rahma"];

try {
  const merchant = await db.selectFrom("merchants").select(["id", "name"]).where("slug", "=", values.merchant!).executeTakeFirst();
  if (!merchant) throw new Error(`Merchant "${values.merchant}" not found. Run npm run db:seed first.`);
  const stores = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchant.id).execute();
  const dishes = await db
    .selectFrom("dishes")
    .select(["id", "name", "base_price"])
    .where("merchant_id", "=", merchant.id)
    .where("kind", "=", "item")
    .where("is_active", "=", true)
    .where("base_price", ">", "0")
    .execute();
  if (!stores.length || dishes.length < 4) throw new Error("The merchant needs a store and at least four dishes.");
  const existing = await crm.selectFrom("crm_customers").select("id").where("merchant_id", "=", merchant.id).executeTakeFirst();
  if (existing) throw new Error("This merchant already has CRM data; the demo seed only fills an empty CRM.");

  // A few dishes people tend to order together, so pairing scores have something to find.
  const favourites = dishes.slice(0, Math.min(dishes.length, 8));
  const pairs = favourites.map((d, i) => [d, favourites[(i + 1) % favourites.length]] as const);
  const now = new Date();
  const days = 120;
  const customerCount = Number(values.customers);
  const phones = Array.from({ length: customerCount }, (_, i) => `08${String(1_200_000_000 + i * 7_919).slice(0, 10)}`);
  const names = phones.map(() => `${pick(FIRST)} ${pick(LAST)}`);
  const weight = phones.map((_, i) => 1 / (1 + i / 15));
  const totalWeight = weight.reduce((a, b) => a + b, 0);
  const pickCustomer = () => {
    let r = random() * totalWeight;
    for (let i = 0; i < phones.length; i++) if ((r -= weight[i]) <= 0) return i;
    return phones.length - 1;
  };

  let orders = 0;
  for (let n = 0; n < customerCount * 8; n++) {
    const who = random() < 0.12 ? null : pickCustomer();
    const orderedAt = new Date(now.getTime() - random() * days * 86_400_000);
    const [a, b] = pick(pairs);
    const lines = random() < 0.7 ? [a, b] : [pick(dishes)];
    if (random() < 0.25) lines.push(pick(dishes));
    const items: OrderSnapshotItem[] = lines.map((d) => {
      const qty = random() < 0.15 ? 2 : 1;
      return { id: randomUUID(), parentId: null, dishId: d.id, customizationOptionId: null, depth: 0, name: d.name, qty, unitPrice: Number(d.base_price), lineTotal: Number(d.base_price) * qty };
    });
    const total = items.reduce((s, i) => s + i.lineTotal, 0);
    const cancelled = random() < 0.04;
    const snapshot: OrderSnapshot = {
      merchantId: merchant.id,
      orderId: randomUUID(),
      storeId: pick(stores).id,
      orderNo: `D-${String(n).padStart(5, "0")}`,
      source: pick(["qr_table", "qr_table", "qr_table", "web", "kiosk", "console"] as const),
      channel: pick(["dine_in", "dine_in", "takeaway"]),
      deviceId: null,
      status: cancelled ? "cancelled" : "completed",
      paymentStatus: "paid",
      contact: who === null ? null : { phone: phones[who], email: null, name: names[who] },
      identifiedBy: who === null ? "none" : "phone_typed",
      subtotal: total,
      discountTotal: 0,
      grandTotal: total,
      refundedAmount: 0,
      orderedAt,
      completedAt: cancelled ? null : new Date(orderedAt.getTime() + 20 * 60_000),
      items,
    };
    // The stamp reward's on-sale check (#574, T-31). The live relay's `stampRewardOnSale` sits behind
    // "server-only"; the demo's dishes are all on sale, so every full card turns into its reward here.
    const result = await applyOrderSnapshot(crm, snapshot, new Date(orderedAt.getTime() + 25 * 60_000), { rewardOnSale: async () => true });
    orders++;
    if (result.customerId && result.firstOrder && who !== null) {
      if (random() < 0.7) await recordConsent(crm, merchant.id, result.customerId, "whatsapp", true, "checkout", null, orderedAt);
      if (random() < 0.3) {
        const month = String(1 + Math.floor(random() * 12)).padStart(2, "0");
        const day = String(1 + Math.floor(random() * 28)).padStart(2, "0");
        await updateProfile(crm, merchant.id, result.customerId, { name: names[who], birthDate: `${1975 + Math.floor(random() * 30)}-${month}-${day}` });
      }
    }
  }
  console.log(`Orders: ${orders} for ${customerCount} customers`);

  const segmentIds: string[] = [];
  for (const preset of SEGMENT_PRESETS) {
    segmentIds.push(await saveSegment(crm, merchant.id, null, { name: preset.name, description: preset.description, rules: preset.rules }));
  }
  const voucher = await saveVoucherProgram(crm, merchant.id, null, {
    name: "Kangen kamu Rp15.000",
    discountType: "amount",
    value: 15_000,
    maxDiscount: null,
    minSpend: 50_000,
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
  });
  await saveVoucherProgram(crm, merchant.id, null, {
    name: `Gratis ${favourites[1].name}`,
    discountType: "free_dish",
    value: 0,
    maxDiscount: null,
    minSpend: 0,
    freeDishId: favourites[1].id,
    storeIds: null,
    channels: null,
    sharedCode: null,
    validDays: 30,
    startsAt: null,
    endsAt: null,
    usageLimit: null,
    perCustomerLimit: 3,
    pointsCost: 250,
    minTierRank: 0,
    isActive: true,
  });
  const promo = await saveTemplate(crm, merchant.id, null, {
    name: "Ajak kembali",
    channel: "whatsapp",
    purpose: "marketing",
    subject: null,
    body: `Halo {{nama}}, sudah lama nggak mampir ke ${merchant.name}. Pakai kode {{kode_voucher}} untuk potongan {{nilai_voucher}}, berlaku sampai {{berlaku_sampai}}.`,
    providerTemplateName: null,
  });
  const thanks = await saveTemplate(crm, merchant.id, null, {
    name: "Terima kasih order pertama",
    channel: "whatsapp",
    purpose: "transactional",
    subject: null,
    body: "Terima kasih {{nama}}! Kamu dapat poin dari order ini. Saldo sekarang {{poin}} poin.",
    providerTemplateName: null,
  });
  const campaign = await saveCampaign(crm, merchant.id, null, {
    name: "Ajak pelanggan yang hampir hilang",
    segmentId: segmentIds[2],
    templateId: promo,
    voucherProgramId: voucher,
    holdoutPercent: 10,
    attributionDays: 7,
  });
  await scheduleCampaign(crm, merchant.id, campaign, now, now);
  await runDueCampaigns(crm, now);
  await dispatchDueMessages(crm, new FakeMessageSender(), now, 1000);
  await saveAutomation(crm, merchant.id, null, { name: "Terima kasih", trigger: "first_order", days: 0, templateId: thanks, voucherProgramId: null, cooldownDays: 0, isActive: true });

  const scores = await computeAffinities(crm, merchant.id, now);
  console.log(`Scores: ${scores.customerRows} customer, ${scores.pairRows} pairs`);
  const catalog = dishes.map((d) => ({ id: d.id, name: d.name, price: Number(d.base_price), categoryIds: [], imageUrl: null, available: true }));
  for (let i = 0; i < 400; i++) {
    const [a] = pick(pairs);
    const shown = await getRecommendations(crm, {
      merchantId: merchant.id,
      storeId: pick(stores).id,
      source: "qr_table",
      placement: "cart",
      catalog,
      cart: [{ dishId: a.id, qty: 1, lineTotal: Number(a.base_price), optionIds: [] }],
      now: new Date(now.getTime() - random() * 20 * 86_400_000),
    });
    for (const r of shown) if (random() < 0.2) await recordOfferOutcome(crm, merchant.id, r.impressionId, random() < 0.7 ? "accepted" : "dismissed");
  }
  console.log("CRM demo data ready.");
} finally {
  await db.destroy();
}
