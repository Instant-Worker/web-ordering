import Link from "next/link";

/**
 * Shown on Beranda and Pembayaran while guests pay at the counter because no payment gateway is on
 * (ADR-034, #162). The decision is the server's (`onlinePaymentFallback`); this only says it.
 */
export function PaymentFallbackBanner({ slug }: { slug: string }) {
  return (
    <div className="studio-callout studio-fallback" role="note">
      <p>Pembayaran online belum tersambung. Pesanan tamu sementara dibayar di kasir.</p>
      <Link className="admin-button" href={`/admin/m/${encodeURIComponent(slug)}/payments#judul-midtrans`}>
        Sambungkan QRIS
      </Link>
    </div>
  );
}
