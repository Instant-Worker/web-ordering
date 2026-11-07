import Link from "next/link";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { getDb } from "@/server/db/client";
import { quotaBanner } from "@/server/order/wa/quota-banner";
import { getQuotaStatus } from "@/server/order/wa/quota-status";
import { getWaOrderSettings } from "@/server/order/wa/settings";

/** On Ringkasan for who manages order by WhatsApp: nothing until 80 percent of the month's automatic replies are used. */
export async function QuotaBanner({ slug, access }: { slug: string; access: MerchantAccess }) {
  if (!hasPermission(access, "wa_order.manage")) return null;
  const db = getDb();
  const [settings, status] = await Promise.all([getWaOrderSettings(db, access.merchantId), getQuotaStatus(db, access.merchantId)]);
  const banner = quotaBanner(settings, status);
  if (!banner) return null;
  return (
    <p className="quota-banner crm-rise" role="status">
      <strong>{banner.title}.</strong> {banner.text} <Link href={`/admin/m/${slug}/kak-servi/kuota`}>Lihat kuota</Link>
    </p>
  );
}
