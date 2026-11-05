import { EMAIL_UNCONFIRMED_ROW } from "@/lib/crm/promo-copy";
import type { EmailHoursView, PromoGate } from "@/server/crm/wa-sender-state";

/**
 * The status a promo shows on Kirim pesan and on Ringkasan's "Promo terakhir" (#544 point 6). A promo
 * is "sent" once its messages are queued, but while none has gone out it says it is waiting, and why:
 * the persona test found "Terkirim" next to "0 terkirim · Menunggu dikirim 2".
 */
const CAMPAIGN_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draf", tone: "" },
  scheduled: { label: "Terjadwal", tone: "warn" },
  sending: { label: "Mengirim", tone: "accent" },
  sent: { label: "Terkirim", tone: "good" },
  cancelled: { label: "Dibatalkan", tone: "bad" },
};

export const WAITING_FOR_WHATSAPP = "Menunggu WhatsApp tersambung";
/** The owner's sentence for a promo pause (04-openwa-saja.md, guard 6). */
export { PROMO_PAUSED } from "@/lib/crm/promo-texts";
import { PROMO_PAUSED } from "@/lib/crm/promo-texts";
/** The PM CRM's sentence when the number was paused twice today (21 Oct). */
export const PROMO_STOPPED_TODAY = "Pengiriman promo dihentikan sampai besok karena WhatsApp bermasalah dua kali hari ini. Pesan yang belum terkirim tidak hilang.";
/** D13: shown while a merchant's own number is disconnected or blocked and Servana's carries its messages. */
export const SHARED_NUMBER_NOTE = "Sementara dikirim lewat nomor Servana. Nomor WhatsApp toko terputus.";
export const WAITING_FOR_EMAIL = "Menunggu email tersambung";
/** A promo whose rest stopped trying (#593, PM CRM option A). Not a failure. */
export const PROMO_EXPIRED = "Kedaluwarsa, tidak dikirim";

export interface CampaignStatusView {
  label: string;
  tone: string;
  /** A full sentence for what is still waiting, when it waits for the number's guards. */
  detail?: string;
}

export type { EmailHoursView, PromoGate };

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);

/**
 * `senderReady`: whether the promo's own channel has a sender (`promoSenderReady`: email from its env mode,
 * WhatsApp from the number that will carry it), so an email promo never waits for WhatsApp (review of #559). A promo nobody received because every message
 * failed is "Gagal terkirim", and one where some failed is "Sebagian gagal": never a green "Terkirim".
 */
export function campaignStatus(
  campaign: { status: string; channel?: string; people?: { reached: number; total: number; waiting: number } | null; counts: { queued: number; sent: number; delivered: number; read: number; failed?: number; expired?: number } },
  senderReady: boolean,
  gate: PromoGate | null = null,
  emailHours: EmailHoursView | null = null,
  /** The number that will carry a WhatsApp promo, so a waiting promo says whose it waits for (D16). */
  via: "merchant" | "shared" | null = null,
): CampaignStatusView {
  const c = campaign.counts;
  const failed = c.failed ?? 0;
  const reached = c.sent + c.delivered + c.read;
  // "WhatsApp dan email" counts guests, not their two messages. A guest counts as reached once either channel
  // went, so those who still wait on the other channel are said apart (#540).
  const progress = () => (campaign.people ? `Terjangkau ${count(campaign.people.reached)} dari ${count(campaign.people.total)} orang` : `Terkirim ${count(reached)} dari ${count(reached + c.queued)}`);
  // A ready WhatsApp promo that waits for hours or the number's guards says whose number it waits for (D16, #787 T1).
  const sender = campaign.channel !== "email" && via ? ` Pengirim: ${via === "merchant" ? "nomor cabang" : "nomor Servana"}.` : "";
  const waitingNote = campaign.people && campaign.people.waiting > 0 ? ` ${count(campaign.people.waiting)} orang masih punya pesan yang menunggu dikirim, di salah satu kanal.` : "";
  // Cancelling stops only what the dispatcher has not taken (ADR-069). Messages it took are sent or
  // still retrying, so a promo some customers received is not called "Dibatalkan" (review of #412).
  if (campaign.status === "cancelled" && reached + c.queued > 0) return { label: "Dihentikan, sebagian terkirim", tone: "warn" };
  if (campaign.status === "sent" || campaign.status === "sending") {
    // Failures first: a promo that lost messages is not "waiting", even while others still are (review of #559).
    if (failed > 0) return reached === 0 && c.queued === 0 ? { label: "Gagal terkirim", tone: "bad" } : { label: "Sebagian gagal", tone: "warn" };
    // Expired is not failed: nothing went wrong in sending, it was not sent at all (#587 item 6).
    const expired = c.expired ?? 0;
    if (expired > 0 && c.queued === 0) {
      if (reached === 0) return { label: PROMO_EXPIRED, tone: "warn", detail: "Sisa promo ini tidak dikirim: WhatsApp terputus lebih dari 24 jam, vouchernya habis, atau sudah 7 hari. Kirim promo baru kalau masih perlu." };
      return { label: campaign.people ? `Terjangkau ${count(campaign.people.reached)} orang, ${count(expired)} pesan kedaluwarsa` : `Terkirim ${count(reached)}, ${count(expired)} kedaluwarsa`, tone: "warn" };
    }
    if (c.queued > 0) {
      if (!senderReady && reached === 0) {
        return { label: campaign.channel === "email" ? WAITING_FOR_EMAIL : WAITING_FOR_WHATSAPP, tone: "warn" };
      }
      // An email promo waits only for its send hours (ADR-082), and says from when (QA N1 on #673).
      if (campaign.channel === "email" && senderReady && emailHours && !emailHours.inHours) {
        const from = `mulai ${emailHours.resumeTomorrow ? "besok " : ""}${emailHours.resumeAt}`;
        if (reached === 0) return { label: "Menunggu jam kirim", tone: "warn", detail: `Menunggu jam kirim. ${from[0]!.toUpperCase()}${from.slice(1)}.` };
        const label = progress();
        return { label, tone: "accent", detail: `${label}. Sisanya dikirim ${from}.${waitingNote}` };
      }
      // Only WhatsApp promos wait for the number's guards; email has none.
      const guarded = campaign.channel !== "email" && senderReady ? gate : null;
      if (guarded?.stoppedForDay) return { label: "Dihentikan sampai besok", tone: "warn", detail: PROMO_STOPPED_TODAY };
      if (guarded?.paused) return { label: "Dijeda", tone: "warn", detail: `${PROMO_PAUSED}${sender}` };
      const later = guarded && (guarded.capped || !guarded.inHours) ? `${guarded.resumeTomorrow ? "besok " : ""}mulai ${guarded.resumeAt}` : null;
      if (reached === 0) {
        if (guarded && !guarded.inHours && !guarded.capped) return { label: "Menunggu jam kirim", tone: "warn", detail: `Menunggu jam kirim. Mulai ${guarded.resumeTomorrow ? "besok " : ""}${guarded.resumeAt}.${sender}` };
        return later ? { label: "Menunggu dikirim", tone: "warn", detail: `Dikirim ${later}.` } : { label: "Menunggu dikirim", tone: "warn" };
      }
      // Never a bare "Terkirim" while some still wait (guard 10): say how many went, of how many.
      const label = progress();
      return later ? { label, tone: "accent", detail: `${label}. Sisanya dikirim ${later}.${waitingNote}` } : { label, tone: "accent", ...(waitingNote ? { detail: `${label}.${waitingNote}` } : {}) };
    }
  }
  return CAMPAIGN_STATUS[campaign.status] ?? { label: campaign.status, tone: "" };
}

/**
 * Whether a promo has a sender. WhatsApp counts as ready only when a number will carry it (`numberView().via`),
 * not from the env mode alone: with both numbers down the promo waits for WhatsApp and says whose it waits for (#787 T1).
 */
export function promoSenderReady(campaign: { channel: string; both?: boolean }, modes: { whatsapp: string; email: string }, via: "merchant" | "shared" | null): boolean {
  const whatsapp = via !== null;
  const email = modes.email !== "off";
  if (campaign.both) return whatsapp || email;
  return campaign.channel === "email" ? email : whatsapp;
}

export const CHANNEL_NAME: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

export type CampaignMeterKey = "queued" | "sent" | "delivered" | "read" | "failed" | "refused" | "expired" | "capped" | "unconfirmed" | "holdout";

/**
 * The rows of a promo's result, in the words true for its channel (PM CRM on #673). WhatsApp reports
 * sent, delivered and read. Email reports only that the service took it and that the guest's mail
 * server accepted it: nothing says it was opened, so an email promo has no "Dibaca" row, and a "Sampai"
 * there would claim the inbox. A guest left out for an unconfirmed address is said apart, in the promo
 * screen's words (`EMAIL_UNCONFIRMED_ROW`, as `EMAIL_UNCONFIRMED_SKIP`).
 */
export function campaignMeterRows(
  channel: string,
  c: { queued: number; sent: number; delivered: number; read: number; failed: number; suppressed: number; expired: number; capped: number; unconfirmed: number; holdout: number },
): { key: CampaignMeterKey; label: string; value: number }[] {
  const email = channel === "email";
  const rows: { key: CampaignMeterKey; label: string; value: number }[] = [
    { key: "queued", label: "Menunggu dikirim", value: c.queued },
    { key: "sent", label: email ? "Terkirim, belum ada kabar diterima" : "Terkirim", value: c.sent },
    { key: "delivered", label: email ? "Diterima server email tamu" : "Sampai", value: c.delivered },
    ...(email ? [] : [{ key: "read" as const, label: "Dibaca", value: c.read }]),
    { key: "failed", label: email ? "Gagal (alamat menolak atau tidak bisa dikirim)" : "Gagal", value: c.failed },
    { key: "refused", label: "Tidak dikirim", value: c.suppressed - c.expired },
    // Stopped trying (#593): not a failure, and not a refusal either (#599).
    { key: "expired", label: "Kedaluwarsa, tidak dikirim", value: c.expired },
    // Kept apart from refusals: the weekly limit protecting guests from too many promos.
    { key: "capped", label: "Sudah dapat promo minggu ini", value: c.capped },
    ...(email || c.unconfirmed > 0 ? [{ key: "unconfirmed" as const, label: EMAIL_UNCONFIRMED_ROW, value: c.unconfirmed }] : []),
    { key: "holdout", label: "Sengaja tidak dikirimi", value: c.holdout },
  ];
  return rows;
}

/**
 * The honest one-liner of a "WhatsApp dan email" promo (#540, ADR-088), each channel on its own count of
 * what the service took: "WhatsApp terkirim 180, email terkirim 95". Reached is sent, delivered or read.
 */
export function bothResultLine(by: Record<"whatsapp" | "email", { counts: { sent: number; delivered: number; read: number } }>): string {
  const reached = ({ counts: c }: (typeof by)["email"]) => count(c.sent + c.delivered + c.read);
  return `WhatsApp terkirim ${reached(by.whatsapp)}, email terkirim ${reached(by.email)}.`;
}

/** The channel a promo is called by on Kirim pesan: "WhatsApp dan email" when it went by both. */
export const promoChannelName = (campaign: { channel: string; both?: boolean }): string => (campaign.both ? "WhatsApp dan email" : (CHANNEL_NAME[campaign.channel] ?? campaign.channel));

/**
 * Why a promo on `channel` cannot be sent now, or null when its sender is connected. Every send path
 * asks the promo's own channel, so an email promo is never refused for WhatsApp (review of #559).
 */
export function senderOffMessage(channel: string, modes: Readonly<Record<string, string>>): string | null {
  if (modes[channel] !== "off") return null;
  return `${CHANNEL_NAME[channel] ?? channel} belum tersambung. Hubungi tim Servana untuk menyambungkannya.`;
}

/** The whole sentence a promo form shows, and the server refuses with, when its sender is off (#578). */
export function promoSenderOffText(channel: string): string {
  return `${CHANNEL_NAME[channel] ?? channel} belum tersambung. Hubungi tim Servana untuk menyambungkannya. Sementara itu promo bisa disimpan sebagai draf.`;
}
