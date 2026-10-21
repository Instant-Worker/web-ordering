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
export const WAITING_FOR_EMAIL = "Menunggu email tersambung";

/**
 * `senderReady`: whether the promo's own channel has a sender (`senderModes()[campaign.channel]`), so an
 * email promo never waits for WhatsApp (review of #559). A promo nobody received because every message
 * failed is "Gagal terkirim", and one where some failed is "Sebagian gagal": never a green "Terkirim".
 */
export function campaignStatus(
  campaign: { status: string; channel?: string; counts: { queued: number; sent: number; delivered: number; read: number; failed?: number } },
  senderReady: boolean,
): { label: string; tone: string } {
  const c = campaign.counts;
  const failed = c.failed ?? 0;
  const reached = c.sent + c.delivered + c.read;
  // Cancelling stops only what the dispatcher has not taken (ADR-069). Messages it took are sent or
  // still retrying, so a promo some customers received is not called "Dibatalkan" (review of #412).
  if (campaign.status === "cancelled" && reached + c.queued > 0) return { label: "Dihentikan, sebagian terkirim", tone: "warn" };
  if (campaign.status === "sent" || campaign.status === "sending") {
    // Failures first: a promo that lost messages is not "waiting", even while others still are (review of #559).
    if (failed > 0) return reached === 0 && c.queued === 0 ? { label: "Gagal terkirim", tone: "bad" } : { label: "Sebagian gagal", tone: "warn" };
    if (reached === 0 && c.queued > 0) {
      const waiting = campaign.channel === "email" ? WAITING_FOR_EMAIL : WAITING_FOR_WHATSAPP;
      return { label: senderReady ? "Menunggu dikirim" : waiting, tone: "warn" };
    }
  }
  return CAMPAIGN_STATUS[campaign.status] ?? { label: campaign.status, tone: "" };
}

export const CHANNEL_NAME: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

/**
 * Why a promo on `channel` cannot be sent now, or null when its sender is connected. Every send path
 * asks the promo's own channel, so an email promo is never refused for WhatsApp (review of #559).
 */
export function senderOffMessage(channel: string, modes: Readonly<Record<string, string>>): string | null {
  if (modes[channel] !== "off") return null;
  return `${CHANNEL_NAME[channel] ?? channel} belum tersambung. Hubungi tim Servana untuk menyambungkannya.`;
}
