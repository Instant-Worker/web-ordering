import { CrmError } from "./errors";
import { findPromoGroup } from "./promo-groups";
import type { PromoReward } from "./quick-promo";
import { STYLE_LABELS, type PromoStyle } from "./styles";
import { SUGGESTION_HOLDOUT_PERCENT } from "./suggestions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the one-screen promo sends; every field is checked here, never trusted from the browser. */
export interface QuickPromoForm {
  group: string;
  reward: { kind: "none" } | { kind: "amount"; amount: number } | { kind: "percent"; percent: number } | { kind: "free_dish"; dishId: string };
  minSpend: number;
  validDays: number;
  style: string;
  /** "Ukur hasilnya": keep the control group back. */
  measure: boolean;
  /** "Jadwalkan…" as an ISO time, or null for now. */
  sendAt: string | null;
  creationKey: string;
  holdoutSeed: string;
  /** "Kirim lagi": the promo this one sends again, when its group is still the one picked. */
  sourceCampaignId?: string | null;
  /** "Lewat": WhatsApp, email or "both" (#605, #540). A send again goes by its source's channel whatever this says. */
  channel?: string;
}


/** Parses the form, or throws CrmError with the sentence the screen shows. */
export function parseQuickPromoForm(form: QuickPromoForm, canReward: boolean, now: Date) {
  const group = findPromoGroup(String(form.group));
  if (!group) throw new CrmError("Pilih kepada siapa promo dikirim.");
  if (!(String(form.style) in STYLE_LABELS)) throw new CrmError("Pilih gaya pesan.");
  if (!UUID.test(String(form.holdoutSeed))) throw new CrmError("Muat ulang halaman, lalu kirim lagi.");
  const channel = form.channel ?? "whatsapp";
  if (channel !== "whatsapp" && channel !== "email" && channel !== "both") throw new CrmError("Pilih kirim lewat WhatsApp, email, atau WhatsApp dan email.");
  const r = form.reward ?? { kind: "none" };
  let reward: PromoReward;
  const minSpend = Number(form.minSpend);
  if (r.kind === "none") reward = { kind: "none" };
  else if (!canReward) throw new CrmError("Hadiah butuh izin voucher dari owner. Pilih Tanpa.");
  else if (r.kind === "amount") reward = { kind: "amount", amount: Number(r.amount), minSpend };
  else if (r.kind === "percent") reward = { kind: "percent", percent: Number(r.percent), maxDiscount: null, minSpend };
  else if (r.kind === "free_dish") reward = { kind: "free_dish", dishId: String(r.dishId), minSpend };
  else throw new CrmError("Pilih hadiah.");
  const source = form.sourceCampaignId == null || form.sourceCampaignId === "" ? null : String(form.sourceCampaignId);
  if (source !== null && !UUID.test(source)) throw new CrmError("Muat ulang halaman, lalu kirim lagi.");
  let sendAt: Date | null = null;
  if (form.sendAt) {
    sendAt = new Date(form.sendAt);
    if (Number.isNaN(sendAt.getTime()) || sendAt.getTime() < now.getTime() - 60_000 || sendAt.getTime() > now.getTime() + 60 * 86_400_000) {
      throw new CrmError("Jadwal kirim antara sekarang dan 60 hari lagi.");
    }
  }
  return {
    group,
    style: String(form.style) as PromoStyle,
    reward,
    validDays: Number(form.validDays),
    holdoutPercent: form.measure ? SUGGESTION_HOLDOUT_PERCENT : 0,
    holdoutSeed: String(form.holdoutSeed),
    creationKey: String(form.creationKey),
    sendAt,
    sourceCampaignId: source,
    channel: channel as "whatsapp" | "email" | "both",
  };
}

