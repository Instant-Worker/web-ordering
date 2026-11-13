import Link from "next/link";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { servanaDashboard, type SalesWindow } from "@/server/platform/dashboard";
import { formatAgo } from "./format";

export const metadata = { title: "Dasbor · Servana Admin" };

function WindowStats({ title, window, showSales }: { title: string; window: SalesWindow; showSales: boolean }) {
  return (
    <section className="studio-section" aria-label={title}>
      <header>
        <div>
          <h2>{title}</h2>
        </div>
      </header>
      <dl className="studio-print-stats platform-stats">
        <div>
          <dt>Pesanan</dt>
          <dd>{window.orders}</dd>
        </div>
        {showSales && (
          <>
            <div>
              <dt>Penjualan, semua pesanan</dt>
              <dd>{formatIdr(window.sales)}</dd>
            </div>
            <div>
              <dt>Penjualan lewat pembayaran online</dt>
              <dd>{formatIdr(window.onlineSales)}</dd>
              <small>{window.onlinePayments} pembayaran berhasil</small>
            </div>
          </>
        )}
      </dl>
    </section>
  );
}

/** Servana Admin home (ADM-01): how the platform is doing at a glance. */
export default async function PlatformDashboardPage() {
  const admin = await requirePlatformPermission("platform.dashboard.read");
  // Support sees order counts, never sales values (ADR-114).
  const showSales = hasPlatformPermission(admin.platformRole, "platform.sales.read");
  const data = await servanaDashboard(getDb());

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Servana Admin</p>
        <h1>Dasbor</h1>
        <p>Keadaan merchant, toko, dan pesanan di seluruh Servana saat ini.</p>
      </header>

      <dl className="studio-print-stats platform-stats">
        <div>
          <dt>Merchant aktif</dt>
          <dd>{data.merchants.active}</dd>
          <small>{data.merchants.suspended} ditangguhkan</small>
        </div>
        <div>
          <dt>Toko aktif</dt>
          <dd>{data.stores.active}</dd>
        </div>
        <div>
          <dt>Pesanan berjalan sekarang</dt>
          <dd>{data.ordersInProgress}</dd>
          <small>masuk, dimasak, atau siap diambil</small>
        </div>
      </dl>

      <WindowStats title="Hari ini" window={data.today} showSales={showSales} />
      <WindowStats title="7 hari terakhir" window={data.week} showSales={showSales} />

      <section className="studio-section" aria-labelledby="top-title">
        <header>
          <div>
            <h2 id="top-title">Merchant dengan pesanan terbanyak</h2>
            <p>Dalam 7 hari terakhir.</p>
          </div>
        </header>
        {data.topMerchants.length === 0 ? (
          <p className="studio-empty">Belum ada pesanan dalam 7 hari terakhir.</p>
        ) : (
          <ol className="platform-people">
            {data.topMerchants.map((m) => (
              <li key={m.id}>
                <span>
                  <strong>
                    <Link href={`/admin/platform/merchants/${m.slug}`}>{m.name}</Link>
                  </strong>
                  <span className="admin-muted">/{m.slug}</span>
                </span>
                <span className="studio-chip">{m.orders7d} pesanan</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="studio-section" aria-labelledby="quiet-title">
        <header>
          <div>
            <h2 id="quiet-title">Merchant aktif tanpa pesanan</h2>
            <p>Tidak ada pesanan dalam 7 hari terakhir. Tanda awal merchant yang belum terpakai.</p>
          </div>
        </header>
        {data.quietMerchants.length === 0 ? (
          <p className="studio-empty">Semua merchant aktif punya pesanan dalam 7 hari terakhir.</p>
        ) : (
          <ul className="platform-people">
            {data.quietMerchants.map((m) => (
              <li key={m.id}>
                <span>
                  <strong>
                    <Link href={`/admin/platform/merchants/${m.slug}`}>{m.name}</Link>
                  </strong>
                  <span className="admin-muted">pesanan terakhir {formatAgo(m.lastOrderAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
