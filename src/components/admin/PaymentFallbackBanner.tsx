import Link from "next/link";

/** Where an owner connects online payment: the Midtrans section of Pembayaran. */
export function connectPaymentHref(slug: string): string {
  return `/admin/m/${encodeURIComponent(slug)}/payments#judul-midtrans`;
}

/**
 * Shown on Beranda and Pembayaran while guests pay at the counter because no payment gateway is on
 * (ADR-034, #162). The decision is the server's (`onlinePaymentFallback`); this only says it. With
 * sandbox keys saved, it says the account is in test mode, as Pembayaran shows it (#336, review of #338).
 */
export function PaymentFallbackBanner({ slug, reason = "none" }: { slug: string; reason?: "none" | "sandbox" }) {
  return (
    <div className="studio-callout studio-fallback" role="note">
      <p>
        {reason === "sandbox"
          ? "Akun Midtrans masih mode uji coba. Tamu membayar di kasir sampai kunci production disimpan."
          : "Pembayaran online belum tersambung. Pesanan tamu sementara dibayar di kasir."}
      </p>
      <Link className="admin-button" href={connectPaymentHref(slug)}>
        Sambungkan QRIS
      </Link>
    </div>
  );
}

/**
 * The line under "Bayar tiap pesan" in a channel's form while no gateway is on (ADR-034, PM 18 Okt): the
 * choice can still be saved, and guests pay at the counter until the gateway is connected. On sandbox keys
 * it says the account is in test mode, as the banner does (#336, review of #345).
 */
export function PayPerOrderFallbackNote({ slug, id, reason = "none" }: { slug: string; id: string; reason?: "none" | "sandbox" }) {
  return (
    <p className="studio-choice-note" id={id}>
      {reason === "sandbox"
        ? "Akun Midtrans masih mode uji coba. Sampai kunci production disimpan, tamu membayar di kasir. "
        : "QRIS belum tersambung. Sampai tersambung, tamu membayar di kasir. "}
      <Link href={connectPaymentHref(slug)}>Sambungkan QRIS</Link>
    </p>
  );
}
