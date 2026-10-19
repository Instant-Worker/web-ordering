import Link from "next/link";
import { ownerChannelName } from "@/lib/stores/owner-words";
import type { PaymentFallback } from "@/server/payments/fallback";

/** Where an owner connects online payment: the Midtrans section of Pembayaran. */
export function connectPaymentHref(slug: string): string {
  return `/admin/m/${encodeURIComponent(slug)}/payments#judul-midtrans`;
}

/** Where an owner turns Tunai on: the methods for every store on Pembayaran. */
export function paymentMethodsHref(slug: string): string {
  return `/admin/m/${encodeURIComponent(slug)}/payments#judul-metode`;
}

/**
 * The QRs a banner is about, in the owner's words (PM, 19 Okt 2026), when they are not all of them:
 * "QR bawa pulang", or with several stores "QR bawa pulang di Tebet dan QR meja di Kemang"; past three,
 * a count.
 */
export function fallbackChannels(fallback: Pick<PaymentFallback, "channels">): string {
  const { channels } = fallback;
  const stores = new Set(channels.map((c) => c.storeName));
  if (channels.length > 3) return `${channels.length} QR di ${stores.size} toko`;
  const names = channels.map((c) => {
    const name = ownerChannelName(c.channel, c.dineInMode);
    return stores.size > 1 ? `${name} di ${c.storeName}` : name;
  });
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} dan ${names[names.length - 1]}` : names[0];
}

/**
 * What every surface says while only sandbox keys are saved: the banner on Beranda and Pembayaran and the
 * note under "Bayar tiap pesan". One sentence, so the next surface cannot word it a third way (review
 * 5566982248 of #349).
 */
export const SANDBOX_FALLBACK_SENTENCE = "Akun Midtrans masih mode uji coba. Tamu membayar di kasir sampai kunci production disimpan.";

/** The banner's sentence. Pure, so each case is tested without rendering. */
export function fallbackText(fallback: PaymentFallback): string {
  if (fallback.state === "blocked") {
    // A channel set to "Bayar di kasir" or open bill is not opened by a gateway, so only Tunai is offered then.
    const fix = fallback.gatewayHelps ? "Nyalakan Tunai, atau sambungkan payment gateway." : "Nyalakan Tunai atau EDC di Pembayaran.";
    const from = fallback.all ? "QR" : fallbackChannels(fallback);
    return `Pesanan dari ${from} belum bisa masuk karena belum ada cara bayar yang aktif. ${fix}`;
  }
  const which = fallback.all ? "" : ` dari ${fallbackChannels(fallback)}`;
  if (fallback.reason === "sandbox") {
    return which
      ? `Akun Midtrans masih mode uji coba, jadi pesanan tamu${which} dibayar di kasir sampai kunci production disimpan.`
      : SANDBOX_FALLBACK_SENTENCE;
  }
  return `Pembayaran online belum tersambung. Pesanan tamu${which} sementara dibayar di kasir.`;
}

/**
 * Shown on Beranda and Pembayaran while a "bayar tiap pesan" channel has no gateway (ADR-034, #162).
 * The decision is the server's (`onlinePaymentFallback`); this only says it. With sandbox keys saved, it
 * says the account is in test mode, as Pembayaran shows it (#336, review of #338). When guests cannot
 * order at all because the till cannot take money either, it says that and opens Pembayaran (#201).
 */
export function PaymentFallbackBanner({ slug, fallback }: { slug: string; fallback: PaymentFallback }) {
  const blocked = fallback.state === "blocked";
  return (
    <div className="studio-callout studio-fallback" role="note" data-state={fallback.state}>
      <p>{fallbackText(fallback)}</p>
      <Link className="admin-button" href={blocked ? paymentMethodsHref(slug) : connectPaymentHref(slug)}>
        {blocked ? "Buka Pembayaran" : "Sambungkan QRIS"}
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
        ? `${SANDBOX_FALLBACK_SENTENCE} `
        : "QRIS belum tersambung. Sampai tersambung, tamu membayar di kasir. "}
      <Link href={connectPaymentHref(slug)}>Sambungkan QRIS</Link>
    </p>
  );
}
