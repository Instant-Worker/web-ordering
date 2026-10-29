import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Where a short link that cannot be opened lands (#690): one answer for a typo, an unknown code and a removed order. */
export default async function ShortLinkUnknownPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  return (
    <section className="checkout-section" lang="id">
      <div className="empty-state" role="status">
        <h1>Tautan ini tidak bisa dibuka</h1>
        <p>Tautannya mungkin salah ketik atau sudah tidak berlaku. Kalau Anda perlu struk, minta ke kasir.</p>
        <Link className="secondary-button" href={`/order/${encodeURIComponent(tenantSlug)}`}>
          Lihat menu
        </Link>
      </div>
    </section>
  );
}
