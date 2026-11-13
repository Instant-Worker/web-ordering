import Link from "next/link";
import { Building2, ExternalLink, Plus, Search, Settings2 } from "lucide-react";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { MERCHANT_STATUSES, listPlatformMerchants, platformOverview, type MerchantStatus } from "@/server/platform/merchants";
import { MERCHANT_STATUS_LABEL, MERCHANT_STATUS_TONE, formatAgo } from "../format";

export default async function PlatformHomePage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const admin = await requirePlatformPermission("platform.merchants.read");
  // Support sees order counts, never sales values (ADR-114).
  const showSales = hasPlatformPermission(admin.platformRole, "platform.sales.read");
  const params = await searchParams;
  const q = (params.q ?? "").slice(0, 100);
  const status = MERCHANT_STATUSES.includes(params.status as MerchantStatus) ? (params.status as MerchantStatus) : "all";
  const db = getDb();
  const [overview, merchants] = await Promise.all([platformOverview(db), listPlatformMerchants(db, { q, status })]);
  const filtered = Boolean(q) || status !== "all";

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Semua merchant dan toko</h1>
        <p>Masuk ke Studio merchant mana pun, tambah merchant untuk klien baru, atau hentikan sementara merchant yang bermasalah.</p>
      </header>

      <dl className="studio-print-stats platform-stats">
        <div>
          <dt>Merchant aktif</dt>
          <dd>{overview.merchants.active}</dd>
          <small>
            {overview.merchants.suspended} ditangguhkan · {overview.merchants.closed} ditutup
          </small>
        </div>
        <div>
          <dt>Toko aktif</dt>
          <dd>{overview.stores.active}</dd>
          <small>dari {overview.stores.total} toko</small>
        </div>
        <div>
          <dt>Pesanan 24 jam terakhir</dt>
          <dd>{overview.ordersToday}</dd>
          {showSales && <small>{formatIdr(overview.salesToday)}</small>}
        </div>
        <div>
          <dt>Akun staf aktif</dt>
          <dd>{overview.staff}</dd>
          <small>{overview.platformAdmins} admin platform</small>
        </div>
      </dl>

      <div className="platform-toolbar">
        <form className="platform-filter" role="search" aria-label="Cari merchant">
          <label className="platform-search">
            <Search size={16} aria-hidden="true" />
            <span className="admin-visually-hidden">Cari merchant atau toko</span>
            <input type="search" name="q" defaultValue={q} placeholder="Nama merchant, link, atau toko" maxLength={100} />
          </label>
          <label>
            <span className="admin-visually-hidden">Status</span>
            <select name="status" defaultValue={status}>
              <option value="all">Semua status</option>
              {MERCHANT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {MERCHANT_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="admin-button admin-button-quiet">
            Cari
          </button>
          {filtered && (
            <Link href="/admin/platform/merchants" className="platform-link">
              Hapus filter
            </Link>
          )}
        </form>
        <Link href="/admin/platform/merchants/new" className="admin-button">
          <Plus size={16} aria-hidden="true" /> Tambah merchant
        </Link>
      </div>

      {merchants.length === 0 ? (
        <p className="studio-empty">{filtered ? "Tidak ada merchant yang cocok dengan pencarian ini." : "Belum ada merchant."}</p>
      ) : (
        <ul className="platform-merchants" aria-label={`${merchants.length} merchant`}>
          {merchants.map((m) => (
            <li key={m.id} className="studio-card platform-merchant" data-status={m.status}>
              <div className="platform-merchant-head">
                <span className="studio-icon-tile" aria-hidden="true">
                  <Building2 size={20} />
                </span>
                <div>
                  <h2>
                    <Link href={`/admin/platform/merchants/${m.slug}`}>{m.name}</Link>
                  </h2>
                  <p className="admin-muted">/{m.slug}</p>
                </div>
                <span className="studio-chip" data-tone={MERCHANT_STATUS_TONE[m.status]}>
                  {MERCHANT_STATUS_LABEL[m.status]}
                </span>
              </div>
              {m.statusReason && <p className="platform-reason">{m.statusReason}</p>}
              <dl className="platform-facts">
                <div>
                  <dt>Toko aktif</dt>
                  <dd>
                    {m.activeStoreCount}/{m.storeCount}
                  </dd>
                </div>
                <div>
                  <dt>Staf</dt>
                  <dd>{m.staffCount}</dd>
                </div>
                <div>
                  <dt>Item</dt>
                  <dd>{m.dishCount}</dd>
                </div>
                <div>
                  <dt>Pesanan 7 hari</dt>
                  <dd>{m.orders7d}</dd>
                </div>
                {showSales && (
                  <div>
                    <dt>Penjualan 7 hari</dt>
                    <dd>{formatIdr(m.sales7d)}</dd>
                  </div>
                )}
                <div>
                  <dt>Pesanan terakhir</dt>
                  <dd>{formatAgo(m.lastOrderAt)}</dd>
                </div>
              </dl>
              <div className="platform-actions">
                <Link href={`/admin/m/${m.slug}`} className="admin-button">
                  <ExternalLink size={16} aria-hidden="true" /> Masuk ke Studio
                </Link>
                <Link href={`/admin/platform/merchants/${m.slug}`} className="admin-button admin-button-quiet">
                  <Settings2 size={16} aria-hidden="true" /> Kelola
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
