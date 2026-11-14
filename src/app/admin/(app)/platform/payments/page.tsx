import Link from "next/link";
import { CreditCard } from "lucide-react";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { PAYMENT_LIST_LIMIT, PAYMENT_STATUSES, countActivePayments, listOnlinePayments, parsePaymentStatus } from "@/server/platform/payments";
import { formatDateTime } from "../format";

export const metadata = { title: "Pembayaran · Konsol platform" };

const STATUS_LABEL = { pending: "Menunggu", paid: "Berhasil", expired: "Kedaluwarsa", failed: "Gagal", cancelled: "Dibatalkan" } as const;

export default async function PlatformPaymentsPage({ searchParams }: { searchParams: Promise<{ status?: string; merchant?: string }> }) {
  await requirePlatformPermission("platform.payments.read");
  const params = await searchParams;
  const db = getDb();
  const status = parsePaymentStatus(params.status);
  const merchant = params.merchant ? await db.selectFrom("merchants").select(["id", "name", "slug"]).where("slug", "=", params.merchant.slice(0, 60)).executeTakeFirst() : undefined;
  const [rows, active] = await Promise.all([listOnlinePayments(db, { status, merchantId: merchant?.id }), countActivePayments(db, merchant?.id)]);
  const link = (next: { status?: string }) => {
    const query = new URLSearchParams();
    if (next.status) query.set("status", next.status);
    if (merchant) query.set("merchant", merchant.slug);
    return `/admin/platform/payments${query.size ? `?${query}` : ""}`;
  };

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Pembayaran online</h1>
        <p>Pembayaran lewat gateway di semua merchant, hanya untuk dilihat. Tunai dan kasir tidak termasuk. {PAYMENT_LIST_LIMIT} terbaru ditampilkan.</p>
      </header>
      <section className="studio-section" aria-labelledby="payments-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <CreditCard size={20} />
          </span>
          <div>
            <h2 id="payments-title">{active} pembayaran sedang menunggu{merchant ? ` di ${merchant.name}` : " di semua merchant"}</h2>
            <nav aria-label="Saring status" className="platform-inline-form">
              <Link href={link({})} aria-current={status ? undefined : "page"} className="studio-chip">Semua</Link>
              {PAYMENT_STATUSES.map((value) => (
                <Link key={value} href={link({ status: value })} aria-current={status === value ? "page" : undefined} className="studio-chip">
                  {STATUS_LABEL[value]}
                </Link>
              ))}
              {merchant && <Link href={status ? `/admin/platform/payments?status=${status}` : "/admin/platform/payments"} className="platform-link">Semua merchant ({merchant.name})</Link>}
            </nav>
          </div>
        </header>
        {rows.length === 0 ? (
          <p className="admin-muted">Tidak ada pembayaran yang cocok.</p>
        ) : (
          <ul className="platform-people">
            {rows.map((row) => (
              <li key={row.id}>
                <span>
                  <strong>
                    Rp{row.amount.toLocaleString("id-ID")} · {row.method}
                  </strong>
                  <span className="admin-muted">
                    <Link href={`/admin/platform/payments?merchant=${row.merchant_slug}`}>{row.merchant_name}</Link> · {row.store_name} · {row.order_no} · {formatDateTime(row.paid_at ?? row.created_at)}
                  </span>
                </span>
                <span className="studio-chip" data-tone={row.status === "paid" ? undefined : "warning"}>
                  {STATUS_LABEL[row.status as keyof typeof STATUS_LABEL] ?? row.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
