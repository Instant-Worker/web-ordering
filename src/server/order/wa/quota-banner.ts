import type { QuotaStatus } from "./quota-status";
import type { WaOrderSettings } from "./settings";

/**
 * Whether Ringkasan shows the quota banner (ADR-090, part d2; PM ordering 5 Nov 2026): only from 80 percent used,
 * and only while the merchant takes orders on WhatsApp with the automatic replies on, since otherwise the quota
 * changes nothing for them. The words are the PM's, from the ORD2-06 card.
 */
export function quotaBanner(settings: Pick<WaOrderSettings, "enabled" | "aiEnabled">, status: Pick<QuotaStatus, "state" | "used" | "quota">): { title: string; text: string } | null {
  if (!settings.enabled || !settings.aiEnabled || status.state === "ok") return null;
  const number = (n: number) => n.toLocaleString("id-ID");
  return status.state === "near"
    ? { title: "Kuota balasan otomatis hampir habis", text: `Terpakai ${number(status.used)} dari ${number(status.quota)} bulan ini. Kembali penuh tanggal 1.` }
    : { title: "Kuota balasan otomatis habis", text: "Tamu yang chat kini dikirimi tautan menu, dan staf diberi tahu. Kuota kembali penuh tanggal 1." };
}
