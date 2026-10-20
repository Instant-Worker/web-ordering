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

export function campaignStatus(
  campaign: { status: string; counts: { queued: number; sent: number; delivered: number; read: number } },
  whatsAppReady: boolean,
): { label: string; tone: string } {
  const c = campaign.counts;
  const reached = c.sent + c.delivered + c.read;
  // Cancelling stops only what the dispatcher has not taken (ADR-069). Messages it took are sent or
  // still retrying, so a promo some customers received is not called "Dibatalkan" (review of #412).
  if (campaign.status === "cancelled" && reached + c.queued > 0) return { label: "Dihentikan, sebagian terkirim", tone: "warn" };
  if ((campaign.status === "sent" || campaign.status === "sending") && reached === 0 && c.queued > 0) {
    return { label: whatsAppReady ? "Menunggu dikirim" : WAITING_FOR_WHATSAPP, tone: "warn" };
  }
  return CAMPAIGN_STATUS[campaign.status] ?? { label: campaign.status, tone: "" };
}
