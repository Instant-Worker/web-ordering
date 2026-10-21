import "server-only";
import { randomUUID } from "node:crypto";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { loadMenuIndex, loadSenderNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { promoCapDays, senderModes } from "@/server/crm/messaging";
import { PROMO_GROUPS, promoGroupForRules } from "@/server/crm/promo-groups";
import { sendAgainOptions } from "@/server/crm/audience";
import { getCampaign } from "@/server/crm/messaging";
import { getSegment } from "@/server/crm/segments";
import type { StoreScope } from "@/server/crm/scope";
import { senderNameFor } from "@/server/crm/sender-names";
import { STYLE_LABELS, promoStyleKey, readyStyleKeys, styleBodies, type PromoKind, type PromoStyle } from "@/server/crm/styles";
import { SUGGESTION_HOLDOUT_PERCENT, defaultPromoReward, orderValueStats, previewName, promoAudience } from "@/server/crm/suggestions";
import { withoutPromoConsent } from "@/server/crm/audience";
import { getDb } from "@/server/db/client";
import { liveWhatsAppGuard, promoBacklog, promoCapacity, promoGateView, type PromoCapacityDay } from "@/server/crm/wa-sender-state";
import type { CrmConn } from "@/server/crm/db";

/** The chip of a sent promo, read from its group's rules (never its name), or null. */
async function againGroup(crm: CrmConn, merchantId: string, campaignId: string, now: Date): Promise<PromoScreen["again"]> {
  const campaign = await getCampaign(crm, merchantId, campaignId);
  if (!campaign || campaign.status !== "sent") return null;
  const segment = await getSegment(crm, merchantId, campaign.segmentId);
  const group = segment ? promoGroupForRules(segment.rules, now) : null;
  return group ? { campaignId, groupKey: group.key } : null;
}

const hour = (h: number) => `${String(h).padStart(2, "0")}.00`;

/** The number's send hours and today's promo limit, from the live guard (ADR-071). */
async function promoSendWindow(crm: CrmConn, now: Date): Promise<PromoScreen["sendWindow"]> {
  const guard = liveWhatsAppGuard();
  if (!guard) return null;
  const [view, capacity, backlog] = await Promise.all([
    promoGateView(crm, guard.config, guard.senderKey, now),
    promoCapacity(crm, guard.config, guard.senderKey, now),
    promoBacklog(crm),
  ]);
  return { from: hour(guard.config.hours[0]), to: hour(guard.config.hours[1]), limitToday: view.limitToday, capacity, backlog };
}

/** One chip of "Kepada siapa", counted the way the send counts. */
export interface PromoScreenGroup {
  key: PromoKind;
  label: string;
  note: string;
  /** Who it reaches with "Ukur hasilnya" on. */
  audience: number;
  /** Kept back by "Ukur hasilnya"; reached too when it is off. */
  heldOut: number;
  /** In the group with a number, but never agreed to receive promos: not counted (#544 point 10). */
  noConsent: number;
  /** A first name from this group for the preview, or null when it has nobody named (#587 item 8). */
  sampleName: string | null;
  /** Each style's body for this group, with its variables still in. */
  styles: { style: PromoStyle; label: string; body: string; ready: boolean }[];
}

export interface PromoScreen {
  groups: PromoScreenGroup[];
  /** Dishes the owner may give away: the merchant's own active menu. */
  dishes: { id: string; name: string }[];
  /** The suggested amount and minimum spend (decision 6 of #400), in rupiah. */
  suggested: { amount: number; minSpend: number; validDays: number; /** ISO time a voucher made now would expire, for the preview. */ expiresAt: string };
  capDays: number;
  holdoutPercent: number;
  /** A first name from the merchant's customers for the preview, and the sender name. */
  sample: { nama: string; cabang: string };
  whatsAppReady: boolean;
  /** When promos go out and how many a day, said before sending (QA, uji-574-576-581 576-1). Null without live WhatsApp. */
  sendWindow: { from: string; to: string; limitToday: number; capacity: PromoCapacityDay[]; backlog: number } | null;
  /** Vouchers need crm.write as well (decision 5): without it only "Tanpa" is offered. */
  canReward: boolean;
  /** Recording a customer's promo consent needs `crm.write`; the no-consent note says who can. */
  canRecordConsent: boolean;
  /** Made per opening: one tap is one promo, and the count shown is the control group sent. */
  creationKey: string;
  holdoutSeed: string;
  /**
   * "Kirim lagi" (#593 review): the sent promo and its group's chip. That chip's count leaves out who
   * the promo brought back or who still holds its voucher, and keeps its comparison group; the send
   * carries the promo as its source while that chip is picked.
   */
  again: { campaignId: string; groupKey: PromoKind } | null;
}

/**
 * Everything the one-screen promo shows (#400 unit 5). The counts use the seed the send will use, so
 * "Kirim ke N orang" is the number of messages that go out.
 */
export async function loadPromoScreen(access: MerchantAccess, storeScope: StoreScope, now = new Date(), againId: string | null = null): Promise<PromoScreen | null> {
  // A promo goes to customers of every store, so staff limited to some stores cannot send one.
  if (storeScope || !hasPermission(access, "crm.campaign")) return null;
  const db = getDb();
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  const mode = senderModes().whatsapp;
  const holdoutSeed = randomUUID();
  const [capDays, ready, names, menu, stats, bodies] = await Promise.all([
    promoCapDays(crm, merchantId),
    readyStyleKeys(crm, merchantId),
    loadSenderNames(db, merchantId),
    loadMenuIndex(db, merchantId),
    orderValueStats(crm, merchantId, now),
    styleBodies(crm, merchantId),
  ]);
  const again = againId ? await againGroup(crm, merchantId, againId, now) : null;
  const againOptions = again ? await sendAgainOptions(crm, merchantId, again.campaignId, now) : {};
  const groups: PromoScreenGroup[] = [];
  for (const group of PROMO_GROUPS) {
    const counted = await promoAudience(crm, merchantId, group.rules(now), now, {
      purpose: "marketing",
      capDays,
      holdoutPercent: SUGGESTION_HOLDOUT_PERCENT,
      seed: holdoutSeed,
      ...(group.key === again?.groupKey ? againOptions : {}),
    });
    const noConsent = await withoutPromoConsent(crm, merchantId, group.rules(now), now);
    const sampleName = await previewName(crm, merchantId, group.rules(now), now);
    groups.push({
      key: group.key,
      label: group.label,
      note: group.note,
      audience: counted.audience,
      heldOut: counted.heldOut,
      noConsent,
      sampleName,
      styles: (Object.keys(STYLE_LABELS) as PromoStyle[]).map((style) => {
        const key = promoStyleKey(group.key, style);
        return { style, label: STYLE_LABELS[style], body: bodies.get(key)!, ready: ready.has(key) };
      }),
    });
  }
  const suggested = defaultPromoReward(stats);
  return {
    groups,
    dishes: menu.dishes.map((d) => ({ id: d.id, name: d.name })),
    suggested: {
      amount: suggested.amount,
      minSpend: suggested.minSpend,
      validDays: suggested.validDays,
      expiresAt: new Date(now.getTime() + suggested.validDays * 86_400_000).toISOString(),
    },
    capDays,
    holdoutPercent: SUGGESTION_HOLDOUT_PERCENT,
    sample: { nama: (await previewName(crm, merchantId, {}, now)) ?? "Kak", cabang: senderNameFor(names, null) },
    whatsAppReady: mode !== "off",
    sendWindow: await promoSendWindow(crm, now),
    canReward: hasPermission(access, "crm.write"),
    canRecordConsent: hasPermission(access, "crm.write"),
    creationKey: `promo-${randomUUID()}`,
    holdoutSeed,
    again,
  };
}
