import "server-only";
import { sendAgainNote } from "./promo-send-block";
import { chainWaitingCount } from "@/server/crm/messaging";
import { programTabLabel } from "@/lib/studio/crm-tabs";
import { PROMO_MAX_VALID_DAYS, PROMO_NO_VOUCHER_DAYS, SEND_AGAIN_REFUSALS } from "@/lib/crm/promo-copy";
import { randomUUID } from "node:crypto";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { ensureMerchantProgram, loadMenuIndex, loadSenderNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { promoCapDays, senderModes } from "@/server/crm/messaging";
import { PROMO_GROUPS } from "@/server/crm/promo-groups";
import { sendAgainOptions, type AudienceOptions } from "@/server/crm/audience";
import { lookUpSendAgain } from "@/server/crm/send-again-source";
import type { SegmentRules } from "@/server/crm/segments";
import type { StoreScope } from "@/server/crm/scope";
import { senderNameFor } from "@/server/crm/sender-names";
import { STYLE_LABELS, listStyleTexts, promoStyleKey, readyStyleKeys, styleBodies, type PromoKind, type PromoStyle } from "@/server/crm/styles";
import { promoChannelOff } from "@/server/crm/quick-promo";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { SUGGESTION_HOLDOUT_PERCENT, defaultPromoReward, orderValueStats, previewName, promoAudience } from "@/server/crm/suggestions";
import { withUnconfirmedEmail, withoutPromoConsent } from "@/server/crm/audience";
import { getDb } from "@/server/db/client";
import { liveWhatsAppGuard, promoBacklog, promoCapacity, promoGateView, type PromoCapacityDay } from "@/server/crm/wa-sender-state";
import type { CrmConn } from "@/server/crm/db";
import { numberView } from "@/server/whatsapp/choose-sender";

const hour = (h: number) => `${String(h).padStart(2, "0")}.00`;

/** The number's send hours and today's promo limit, from the live guard (ADR-071). */
async function promoSendWindow(crm: CrmConn, now: Date): Promise<PromoScreen["sendWindow"]> {
  const guard = liveWhatsAppGuard();
  if (!guard) return null;
  const [view, capacity, backlog] = await Promise.all([
    promoGateView(crm, guard.config, guard.senderKey, now),
    // As far ahead as the longest promo can live, so the spread note never runs out of days (#593 review 5600790556).
    promoCapacity(crm, guard.config, guard.senderKey, now, PROMO_MAX_VALID_DAYS + 1),
    promoBacklog(crm),
  ]);
  return { from: hour(guard.config.hours[0]), to: hour(guard.config.hours[1]), limitToday: view.limitToday, capacity, backlog };
}

/** Who a group reaches on one channel, counted the way the send counts. */
export interface PromoGroupReach {
  /** Who it reaches with "Ukur hasilnya" on. */
  audience: number;
  /** Kept back by "Ukur hasilnya"; reached too when it is off. */
  heldOut: number;
  /** The owner's test customers it also goes to (ADR-079): never in `audience`, said on their own line. */
  tests: number;
  /** Left out for want of the guest's own yes on this channel (#544 point 10; for email, ADR-082). */
  noConsent: number;
  /** Email only: guests with an address but none confirmed, left out and said so (PM CRM on #673); 0 for WhatsApp. */
  unconfirmed: number;
  /** Each style's text on this channel, variables still in; email has its subject. */
  styles: { style: PromoStyle; label: string; body: string; ready: boolean; subject?: string }[];
}

/** One chip of "Kepada siapa", counted the way the send counts. Its own counts are WhatsApp's; `email` is email's (#605). */
export interface PromoScreenGroup extends PromoGroupReach {
  key: PromoKind;
  label: string;
  note: string;
  email: PromoGroupReach;
  /**
   * "WhatsApp dan email" (#540, ADR-088): the people either channel reaches, each once, with the
   * comparison group drawn from them, and how many of those who get the promo each channel carries.
   */
  both: { audience: number; heldOut: number; tests: number; whatsapp: number; email: number };
  /** A first name from this group for the preview, or null when it has nobody named (#587 item 8). */
  sampleName: string | null;
}

export interface PromoScreen {
  groups: PromoScreenGroup[];
  /** Dishes the owner may give away: the merchant's own active menu. */
  dishes: { id: string; name: string }[];
  /** The suggested amount and minimum spend (decision 6 of #400), in rupiah. */
  suggested: { amount: number; minSpend: number; validDays: number; /** ISO time a voucher made now would expire, for the preview. */ expiresAt: string };
  /** The rules tab's name in the programme's mode, for "Ubah di …" (PM CRM on #604). */
  programLabel: string;
  /** ISO time a promo without a voucher queued now stops being sent (PROMO_NO_VOUCHER_DAYS). */
  noVoucherEndsAt: string;
  capDays: number;
  holdoutPercent: number;
  /** A first name from the merchant's customers for the preview, and the sender name. */
  sample: { nama: string; cabang: string };
  whatsAppReady: boolean;
  /** The merchant's own number is down and Servana's carries its promos: Studio says so (D13). */
  sharedNumber: boolean;
  /** Why email promos cannot go now (`promoChannelOff`), or null (#605). */
  emailOff: string | null;
  /** The promo send hours email keeps too (ADR-082), as Studio writes them. */
  emailHours: { from: string; to: string };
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
   * "Kirim lagi" (#593 review 5600304483): the sent promo and its own group, shown fixed under the
   * promo's name in place of the chips. Its count leaves out who the promo brought back or who still
   * holds its voucher, and keeps its comparison group; the send always carries the promo as source.
   */
  again: { campaignId: string; group: PromoScreenGroup; style: PromoStyle | null; channel: "whatsapp" | "email" | "both" } | null;
  /**
   * "Kirim lagi" was tapped but the promo cannot be sent again: the sentence that says why
   * (SEND_AGAIN_REFUSALS), so the screen never opens silently on another group. Null otherwise.
   */
  againRefusal: string | null;
}


/**
 * Everything the one-screen promo shows (#400 unit 5). The counts use the seed the send will use, so
 * "Kirim ke N orang" is the number of messages that go out.
 */
export async function loadPromoScreen(access: MerchantAccess, storeScope: StoreScope, now = new Date(), againId: string | null = null, againGiven = againId !== null): Promise<PromoScreen | null> {
  // A promo goes to customers of every store, so staff limited to some stores cannot send one.
  if (storeScope || !hasPermission(access, "crm.campaign")) return null;
  const db = getDb();
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  const mode = senderModes().whatsapp;
  const holdoutSeed = randomUUID();
  const [capDays, ready, names, menu, stats, bodies, texts] = await Promise.all([
    promoCapDays(crm, merchantId),
    readyStyleKeys(crm, merchantId),
    loadSenderNames(db, merchantId),
    loadMenuIndex(db, merchantId),
    orderValueStats(crm, merchantId, now),
    styleBodies(crm, merchantId),
    listStyleTexts(crm, merchantId),
  ]);
  const emailTexts = new Map(texts.filter((t) => t.channel === "email").map((t) => [t.key, t]));
  const counting = { purpose: "marketing" as const, capDays, holdoutPercent: SUGGESTION_HOLDOUT_PERCENT, seed: holdoutSeed };
  // Each channel counted the way its send counts (#605): a number and WhatsApp consent, or a confirmed email and email consent.
  const reach = async (kind: PromoKind, rules: SegmentRules, channel: "whatsapp" | "email", extra: Partial<AudienceOptions>): Promise<PromoGroupReach> => {
    const counted = await promoAudience(crm, merchantId, rules, now, { ...counting, channel, ...extra });
    return {
      audience: counted.audience,
      heldOut: counted.heldOut,
      tests: counted.tests,
      noConsent: await withoutPromoConsent(crm, merchantId, rules, now, channel),
      unconfirmed: channel === "email" ? await withUnconfirmedEmail(crm, merchantId, rules, now) : 0,
      styles: (Object.keys(STYLE_LABELS) as PromoStyle[]).map((style) => {
        const key = promoStyleKey(kind, style);
        const email = emailTexts.get(key);
        return channel === "email"
          ? { style, label: STYLE_LABELS[style], body: email?.body ?? "", subject: email?.subject ?? "", ready: Boolean(email) }
          : { style, label: STYLE_LABELS[style], body: bodies.get(key)!, ready: ready.has(key) };
      }),
    };
  };
  const bothReach = async (rules: SegmentRules, extra: Partial<AudienceOptions>): Promise<PromoScreenGroup["both"]> => {
    const counted = await promoAudience(crm, merchantId, rules, now, { ...counting, channel: "both", ...extra });
    return { audience: counted.audience, heldOut: counted.heldOut, tests: counted.tests, whatsapp: counted.byChannel?.whatsapp ?? 0, email: counted.byChannel?.email ?? 0 };
  };
  const screenGroup = async (
    group: { key: PromoKind; label: string; note: string },
    rules: SegmentRules,
    extra: Partial<AudienceOptions> = {},
  ): Promise<PromoScreenGroup> => ({
    key: group.key,
    label: group.label,
    note: group.note,
    ...(await reach(group.key, rules, "whatsapp", extra)),
    email: await reach(group.key, rules, "email", extra),
    both: await bothReach(rules, extra),
    sampleName: await previewName(crm, merchantId, rules, now),
  });
  // "Kirim lagi": the source promo's own group, never a chip it may or may not match.
  const found = againId ? await lookUpSendAgain(crm, merchantId, againId, now) : null;
  const source = found?.ok ? found.source : null;
  // An address id that is not a promo id is "missing" too (QA R4 of #601).
  const againRefusal = found && !found.ok ? SEND_AGAIN_REFUSALS[found.reason] : againGiven && !found ? SEND_AGAIN_REFUSALS.missing : null;
  const again = source
    ? {
        campaignId: source.campaignId,
        style: source.style,
        channel: source.channel,
        group: await screenGroup(
          { key: source.kind, label: source.name, note: sendAgainNote(await chainWaitingCount(crm, merchantId, source.campaignId)) },
          source.rules,
          await sendAgainOptions(crm, merchantId, source.campaignId, now),
        ),
      }
    : null;
  const groups: PromoScreenGroup[] = [];
  for (const group of PROMO_GROUPS) groups.push(await screenGroup(group, group.rules(now)));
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
    programLabel: programTabLabel((await ensureMerchantProgram(db, merchantId)).mode),
    noVoucherEndsAt: new Date(now.getTime() + PROMO_NO_VOUCHER_DAYS * 86_400_000).toISOString(),
    capDays,
    holdoutPercent: SUGGESTION_HOLDOUT_PERCENT,
    sample: { nama: (await previewName(crm, merchantId, {}, now)) ?? "Kak", cabang: senderNameFor(names, null) },
    whatsAppReady: mode !== "off",
    sharedNumber: (await numberView(db, merchantId, now, process.env)).fellBack,
    emailOff: promoChannelOff("email"),
    emailHours: { from: hour(waGuardConfig().hours[0]), to: hour(waGuardConfig().hours[1]) },
    sendWindow: await promoSendWindow(crm, now),
    canReward: hasPermission(access, "crm.write"),
    canRecordConsent: hasPermission(access, "crm.write"),
    creationKey: `promo-${randomUUID()}`,
    holdoutSeed,
    again,
    againRefusal,
  };
}
