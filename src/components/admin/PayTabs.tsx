import Link from "next/link";

/** The two ways to take payment, as tabs on Pembayaran (design frame STUDIO SERVANA PAY 1). */
export function PayTabs({ slug, current }: { slug: string; current: "pay" | "channels" | "cashier" | "history" }) {
  return (
    <nav className="studio-pay-tabs" aria-label="Jenis pembayaran">
      <Link href={`/admin/m/${slug}/payments/pay`} aria-current={current === "pay" ? "page" : undefined}>Servana Pay</Link>
      <Link href={`/admin/m/${slug}/payments/channels`} aria-current={current === "channels" ? "page" : undefined}>Pilihan bayar</Link>
      <Link href={`/admin/m/${slug}/payments/history`} aria-current={current === "history" ? "page" : undefined}>Riwayat</Link>
      <Link href={`/admin/m/${slug}/payments`} aria-current={current === "cashier" ? "page" : undefined}>Bayar di kasir</Link>
    </nav>
  );
}
