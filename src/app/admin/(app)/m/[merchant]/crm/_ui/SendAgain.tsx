import Link from "next/link";
import { promoAgainHref } from "../_lib/promo-links";

/**
 * "Kirim lagi" on a sent promo: opens Kirim promo with the same group picked. It never sends by itself
 * (#587 item 6, PM decision), so an old promo cannot go out again without the owner seeing the count.
 */
export function SendAgain({ slug, campaignId }: { slug: string; campaignId: string }) {
  return (
    <Link href={promoAgainHref(`/admin/m/${slug}/crm`, campaignId)} className="admin-button admin-button-quiet admin-button-link">
      Kirim lagi
    </Link>
  );
}
