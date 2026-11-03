import "server-only";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { ensureMerchantProgram, loadSenderNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { promoCapDays, senderModes, voucherVariables } from "@/server/crm/messaging";
import type { StoreScope } from "@/server/crm/scope";
import { senderNameFor } from "@/server/crm/sender-names";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { promoChannelOff } from "@/server/crm/quick-promo";
import { STYLE_LABELS, listStyleTexts, promoStyleKey, readyStyleKeys, styleBodies, type PromoStyle } from "@/server/crm/styles";
import { SUGGESTION_PROMO_KIND, listSuggestions, previewName, previewParts, suggestionBothReach, type Suggestion } from "@/server/crm/suggestions";
import { CRM_TIME_ZONE } from "@/server/crm/time";
import { getDb } from "@/server/db/client";
import { feedbackSummary } from "@/server/feedback/feedback";
import { formatIdr, formatNumber } from "../_ui/format";
import type { PreviewPiece, ReadyCard, ReadyCards } from "../_ui/ReadySuggestions";
import { outgoingPromoSubject } from "@/lib/crm/style-text";

/** Ratings that need the owner's attention: the feedback page's default view (#400 unit 2). */
const LOW_RATING_MAX = 3;
/** Shown in place of each customer's own voucher code in a preview. */
const CODE_MASK = "••••••";

/** The subject an email promo goes out with, as preview pieces: as written, or the replacement when it names a reward (#676). */
function outgoingSubject(subject: string | null, vars: Record<string, string>): PreviewPiece[] | null {
  if (!subject) return null;
  const parts = previewParts(subject, vars);
  const out = outgoingPromoSubject(parts.map((p) => p.text).join(""), vars.cabang ?? "");
  return out.word === null ? parts : [{ text: out.subject ?? "", filled: false }];
}

/**
 * The "Yang bisa Anda lakukan sekarang" cards for one staff member (#400 unit 6, spec §10 A): ready
 * promos and the points reminder for staff who may send them, low ratings of the last 7 days for
 * everyone who reads CRM. At most three. Ready promos are merchant-wide, so staff limited to some
 * stores see only the ratings card, counted in their stores.
 */
const hour = (h: number) => `${String(h).padStart(2, "0")}.00`;

export async function loadReadyCards(slug: string, access: MerchantAccess, storeScope: StoreScope, now = new Date()): Promise<ReadyCards> {
  const db = getDb();
  // The last 7 Jakarta days, today included: the same whole days the feedback page's filter shows.
  const fromDay = new Intl.DateTimeFormat("en-CA", { timeZone: CRM_TIME_ZONE }).format(new Date(now.getTime() - 6 * 86_400_000));
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  const mode = senderModes().whatsapp;
  const whatsAppReady = mode !== "off";
  // A voucher in the message needs crm.write as well (a campaign-only role sends reward "Tanpa").
  const maySend = !storeScope && hasPermission(access, "crm.campaign") && hasPermission(access, "crm.write");
  const mayRemind = !storeScope && hasPermission(access, "crm.campaign");
  const [suggestions, ratings, program] = await Promise.all([
    maySend || mayRemind ? listSuggestions(crm, merchantId, now) : Promise.resolve([] as Suggestion[]),
    feedbackSummary(db, merchantId, { from: new Date(`${fromDay}T00:00:00+07:00`) }, storeScope),
    ensureMerchantProgram(db, merchantId),
  ]);
  // A points card made before the programme became a stamp card is not shown (#601 sweep).
  const stamps = program.mode === "stamps";
  const cards: ReadyCard[] = [];
  const needs = suggestions.some((s) => SUGGESTION_PROMO_KIND[s.kind] && maySend);
  const [ready, names, capDays, bodies, texts] = needs
    ? await Promise.all([
        readyStyleKeys(crm, merchantId),
        loadSenderNames(db, merchantId),
        promoCapDays(crm, merchantId),
        styleBodies(crm, merchantId),
        listStyleTexts(crm, merchantId),
      ])
    : [new Set<string>(), null, 0, new Map<string, string>(), []];
  // "WhatsApp dan email" (#737, ADR-093): the same style's email text, with its subject.
  const emailTexts = new Map(texts.filter((t) => t.channel === "email").map((t) => [t.key, t]));
  const bothOff = promoChannelOff("both");
  for (const s of suggestions) {
    const promoKind = SUGGESTION_PROMO_KIND[s.kind];
    if (promoKind && maySend && s.reward && names) {
      const name = (await previewName(crm, merchantId, s.rules, now)) ?? "Kak";
      const expiresAt = new Date(now.getTime() + s.reward.validDays * 86_400_000);
      const reward = voucherVariables(
        { name: "", discountType: "amount", value: s.reward.amount, maxDiscount: null, minSpend: s.reward.minSpend },
        { code: CODE_MASK, expiresAt },
        // The guest sees the code in bold on WhatsApp, so the preview does too (#555 review).
        { bold: true },
      );
      const vars = { nama: name, cabang: senderNameFor(names, null), ...reward };
      // Email shows the code in its code card, not in bold (#539).
      const emailVars = {
        nama: name,
        cabang: senderNameFor(names, null),
        ...voucherVariables(
          { name: "", discountType: "amount", value: s.reward.amount, maxDiscount: null, minSpend: s.reward.minSpend },
          { code: CODE_MASK, expiresAt },
        ),
      };
      const both = bothOff ? null : await suggestionBothReach(crm, merchantId, s, now);
      const birthday = s.kind === "birthday_week";
      cards.push({
        id: s.id,
        kind: "promo",
        tag: birthday ? "Ulang tahun" : "Saran siap kirim",
        title: birthday ? `${formatNumber(s.audience)} pelanggan ulang tahun minggu ini` : `${formatNumber(s.audience)} pelanggan setia lama tidak datang`,
        detail: `Voucher ${formatIdr(s.reward.amount)} sudah disiapkan.`,
        button: birthday ? "Kirim ucapan" : "Kirim ajakan",
        sheet: {
          title: birthday ? "Ucapkan selamat ulang tahun" : "Ajak kembali pelanggan setia",
          to: birthday ? `${formatNumber(s.audience)} pelanggan` : `${formatNumber(s.audience)} pelanggan setia`,
          toNote: birthday ? "ulang tahun dalam 7 hari" : "belum datang 30+ hari",
          reward: `Voucher ${formatIdr(s.reward.amount)}`,
          rewardNote: `belanja minimal ${formatIdr(s.reward.minSpend)}, berlaku ${s.reward.validDays} hari`,
          audience: s.audience,
          filterNote:
            `${formatNumber(s.audience)} orang sudah disaring: setuju terima promo, punya nomor` +
            (capDays > 0 ? `, belum dapat promo ${capDays} hari terakhir.` : ".") +
            (s.heldOut > 0 ? ` ${formatNumber(s.heldOut)} orang lagi sengaja tidak dikirimi untuk mengukur hasil.` : "") +
            " Kode voucher berbeda untuk tiap orang.",
          both,
          styles: (Object.keys(STYLE_LABELS) as PromoStyle[]).map((style) => {
            const key = promoStyleKey(promoKind, style);
            const email = emailTexts.get(key);
            return {
              key,
              label: STYLE_LABELS[style],
              parts: previewParts(bodies.get(key)!, vars),
              ready: ready.has(key),
              email: email ? { subject: outgoingSubject(email.subject, emailVars), parts: previewParts(email.body, emailVars) } : null,
            };
          }),
        },
      });
    } else if (!promoKind && mayRemind && !stamps) {
      cards.push({
        id: s.id,
        kind: "remind",
        tag: "Poin",
        title: `Poin ${formatNumber(s.audience)} pelanggan hangus dalam 7 hari`,
        detail: "Pengingat poin sudah disiapkan. Ingatkan menyalakan pesan otomatis “Poin akan hangus”.",
        button: "Ingatkan",
      });
    }
  }
  const low = ratings.perRating.filter((r) => r.rating <= LOW_RATING_MAX).reduce((sum, r) => sum + r.count, 0);
  if (low > 0) {
    // At most three cards; low ratings keep their place (a one-tap task in spec §10), so promos give way.
    cards.splice(2);
    cards.push({
      id: "ratings",
      kind: "ratings",
      tag: "Penilaian tamu",
      title: `${formatNumber(low)} penilaian rendah minggu ini`,
      detail: `Nilai 1 sampai ${LOW_RATING_MAX} dari tamu dalam 7 hari terakhir.`,
      button: "Lihat",
    });
  }
  return {
    cards: cards.slice(0, 3),
    whatsAppReady,
    bothOff,
    emailHours: { from: hour(waGuardConfig().hours[0]), to: hour(waGuardConfig().hours[1]) },
    feedbackHref: `/admin/m/${slug}/crm/feedback?rating=low&from=${fromDay}`,
  };
}
