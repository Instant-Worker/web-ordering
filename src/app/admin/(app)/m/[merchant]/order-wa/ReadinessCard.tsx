import Link from "next/link";
import type { ReadinessItem } from "@/server/order/wa/readiness";

/** The R-WA-18 checklist: four items, each done or not, with the Studio page that fixes it. */
export function ReadinessCard({ items }: { items: ReadinessItem[] }) {
  const done = items.filter((i) => i.done).length;
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="wa-ready" data-ready={done === items.length ? "all" : "some"}>
      <h2 id="wa-ready">Siap menerima pesanan</h2>
      <p className="admin-muted">
        {done === items.length ? "Semua sudah siap." : `${done} dari ${items.length} selesai. Selesaikan sisanya supaya tamu bisa memesan lewat WhatsApp.`}
      </p>
      <ol className="order-wa-ready">
        {items.map((item) => (
          <li key={item.key} data-done={item.done}>
            <span className={`order-wa-status ${item.done ? "order-wa-status-ok" : "order-wa-status-wait"}`}>{item.done ? "Selesai" : "Belum"}</span>
            <div>
              <strong>{item.label}</strong>
              <p className="admin-muted">{item.detail}</p>
              {!item.done && <Link href={item.href}>Atur: {item.label}</Link>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
