import type { QuotaStatus } from "@/server/order/wa/quota-status";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** `2026-12-01` as "1 Des". */
export function dayMonth(iso: string): string {
  const [, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

const number = (n: number) => n.toLocaleString("id-ID");

/** What differs between the two channels: the heading, the sentence when the quota is out, and the note under the count. */
const COPY = {
  wa: {
    title: "Kuota balasan WhatsApp",
    out: "Tamu yang chat kini dikirimi tautan menu, dan staf diberi tahu.",
    note: "Hanya balasan agen otomatis yang dihitung. Balasan POIN, VOUCHER, dan pesan struk tidak memakai kuota.",
  },
  web: {
    title: "Kuota balasan chat web",
    out: "Chat web menjawab bahwa asisten sedang tidak menjawab; tamu tetap bisa mencari menu.",
    note: "Hanya balasan model di chat web yang dihitung. Pencarian menu tidak memakai kuota.",
  },
} as const;

/**
 * The quota of AI replies this month, in the three states of the design (normal, nearly used up at 80 percent,
 * used up). Headings and the near and out sentences are the PM's wording from the ORD2-06 card; the web channel
 * (ROB-01e) uses the same states with its own sentences.
 */
export function QuotaCard({ status, channel = "wa" }: { status: QuotaStatus; channel?: "wa" | "web" }) {
  const again = dayMonth(status.resetsOn);
  const copy = COPY[channel];
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby={`${channel}-quota`} data-quota={status.state}>
      <h2 id={`${channel}-quota`}>{copy.title}</h2>
      {status.state === "near" && (
        <p className="summary-banner" role="status">
          <strong>Kuota balasan otomatis hampir habis.</strong> Terpakai {number(status.used)} dari {number(status.quota)} bulan ini. Kembali penuh tanggal 1.
        </p>
      )}
      {status.state === "out" && (
        <p className="summary-banner" role="status">
          <strong>Kuota balasan otomatis habis.</strong> {copy.out} Kuota kembali penuh tanggal 1.
        </p>
      )}
      <p>
        <strong>{number(status.remaining)}</strong> dari {number(status.quota)} tersisa bulan ini ({status.percent}% terpakai).
      </p>
      <p className="admin-muted">
        {copy.note} Kuota kembali penuh tiap awal bulan ({again}). Penambahan lewat tim Servana.
      </p>
    </section>
  );
}
