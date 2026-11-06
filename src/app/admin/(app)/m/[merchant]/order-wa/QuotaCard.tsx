import type { QuotaStatus } from "@/server/order/wa/quota-status";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** `2026-12-01` as "1 Des". */
export function dayMonth(iso: string): string {
  const [, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

const number = (n: number) => n.toLocaleString("id-ID");

/**
 * The quota of AI replies this month, in the three states of the design (normal, nearly used up at 80 percent,
 * used up). Headings and the near and out sentences are the PM's wording from the ORD2-06 card.
 */
export function QuotaCard({ status }: { status: QuotaStatus }) {
  const again = dayMonth(status.resetsOn);
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="wa-quota" data-quota={status.state}>
      <h2 id="wa-quota">Kuota balasan otomatis</h2>
      {status.state === "near" && (
        <p className="summary-banner" role="status">
          <strong>Kuota balasan otomatis hampir habis.</strong> Terpakai {number(status.used)} dari {number(status.quota)} bulan ini. Kembali penuh tanggal 1.
        </p>
      )}
      {status.state === "out" && (
        <p className="summary-banner" role="status">
          <strong>Kuota balasan otomatis habis.</strong> Tamu yang chat kini dikirimi tautan menu, dan staf diberi tahu. Kuota kembali penuh tanggal 1.
        </p>
      )}
      <p>
        <strong>{number(status.remaining)}</strong> dari {number(status.quota)} tersisa bulan ini ({status.percent}% terpakai).
      </p>
      <p className="admin-muted">
        Hanya balasan agen otomatis yang dihitung. Balasan POIN, VOUCHER, dan pesan struk tidak memakai kuota. Kuota kembali penuh tiap awal bulan ({again}). Penambahan
        lewat tim Servana.
      </p>
    </section>
  );
}
