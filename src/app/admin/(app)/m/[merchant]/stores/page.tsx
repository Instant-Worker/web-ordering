import Link from "next/link";
import { AlertTriangle, MapPin, Plus, Search, Store } from "lucide-react";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores, type StoreSummary } from "@/server/stores/config";
import { storeFacts, type StoreFacts } from "@/server/stores/overview";
import "@/app/admin/cabang.css";

export const metadata = { title: "Cabang · Servana Studio" };

/** More stores than this open as a table with search (design rule 6). */
const CARD_LIMIT = 5;

type Row = StoreSummary & StoreFacts;

function status(store: Row): { label: string; tone?: "success" | "warning" } {
  if (!store.isActive) return { label: "Nonaktif" };
  if (store.isPaused) return { label: "Dijeda", tone: "warning" };
  if (!store.channels.length) return { label: "Belum buka", tone: "warning" };
  return { label: "Buka", tone: "success" };
}

/** "Scan QR meja · Bawa pulang · 14 meja", as the store's guests can order. */
function ways(store: Row): string {
  const parts: string[] = [];
  if (store.tableQr) parts.push("Scan QR meja");
  else if (store.channels.includes("dine_in")) parts.push("QR di kasir");
  if (store.channels.includes("takeaway")) parts.push("Bawa pulang");
  if (store.tableQr) parts.push(store.tableCount ? `${store.tableCount} meja` : "belum ada meja");
  return parts.join(" · ") || "Belum ada cara pesan aktif";
}

function warning(store: Row): string | null {
  if (!store.isActive) return null;
  if (!store.channels.length) return "Belum ada cara pesan aktif. Tamu belum bisa memesan.";
  if (!store.hasHours) return "Jam buka belum diisi, jadi cabang dianggap selalu buka.";
  return null;
}

const counters = (store: Row) => (store.counters ? `Kasir: ${store.counters} tablet tersambung` : "Kasir: belum ada tablet");

export default async function StoresPage({ params, searchParams }: { params: Promise<{ merchant: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  const { merchant: slug } = await params;
  const rawQuery = (await searchParams).q;
  const query = (typeof rawQuery === "string" ? rawQuery : "").trim().slice(0, 80);
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat cabang {access.merchantName}.</p>;
  }
  const db = getDb();
  const [stores, restricted] = await Promise.all([
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const facts = await storeFacts(db, access.merchantId, stores.map((s) => s.id));
  const rows: Row[] = stores.map((s) => ({ ...s, ...facts.get(s.id)! }));
  const needle = query.toLowerCase();
  const shown = needle
    ? rows.filter((s) => [s.name, s.code, s.address ?? ""].some((text) => text.toLowerCase().includes(needle)))
    : rows;
  const canAdd = hasPermission(access, "store.write") && !restricted;
  const asTable = rows.length > CARD_LIMIT;
  const base = `/admin/m/${slug}/stores`;

  return (
    <>
      <header className="studio-page-head cabang-list-head">
        <div>
          <p className="studio-eyebrow">Cabang</p>
          <h1>Cabang {access.merchantName}</h1>
        </div>
        {canAdd && (
          <Link href={`${base}/baru`} className="admin-button">
            <Plus size={18} aria-hidden="true" /> Tambah cabang
          </Link>
        )}
      </header>
      {!canAdd && hasPermission(access, "store.write") && (
        <p className="admin-muted">Akun Anda mengelola cabang tertentu saja, jadi cabang baru ditambah oleh pemilik atau staf semua cabang.</p>
      )}

      {asTable && (
        <form role="search" className="cabang-search" action={base}>
          <label className="admin-visually-hidden" htmlFor="cari-cabang">Cari cabang</label>
          <Search size={18} aria-hidden="true" />
          <input id="cari-cabang" name="q" type="search" defaultValue={query} placeholder="Cari nama, kode atau alamat" />
          <button type="submit" className="admin-button admin-button-quiet">Cari</button>
        </form>
      )}

      {rows.length === 0 ? (
        <p className="studio-empty">Belum ada cabang yang bisa Anda kelola.</p>
      ) : shown.length === 0 ? (
        <p className="studio-empty">
          Tidak ada cabang yang cocok dengan “{query}”. <Link href={base}>Hapus pencarian</Link>
        </p>
      ) : asTable ? (
        <div className="cabang-table-wrap">
          <table className="cabang-table">
            <caption className="admin-visually-hidden">Daftar cabang, {shown.length} dari {rows.length}</caption>
            <thead>
              <tr>
                <th scope="col">Cabang</th>
                <th scope="col">Status</th>
                <th scope="col">Cara pesan</th>
                <th scope="col">Kasir</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((store) => {
                const s = status(store);
                const note = warning(store);
                return (
                  <tr key={store.id}>
                    <th scope="row">
                      <Link href={`${base}/${store.id}`}>{store.name}</Link>
                      <small>Kode {store.code}</small>
                    </th>
                    <td>
                      <span className="studio-chip" data-tone={s.tone}>{s.label}</span>
                    </td>
                    <td>
                      {ways(store)}
                      {note && <small className="cabang-warning">{note}</small>}
                    </td>
                    <td>{store.counters ? `${store.counters} tablet` : "Belum ada"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="cabang-cards" aria-label="Daftar cabang">
          {shown.map((store) => {
            const s = status(store);
            const note = warning(store);
            return (
              <li key={store.id} className="studio-card" data-inactive={!store.isActive}>
                <Link href={`${base}/${store.id}`} className="studio-card-link">
                  <div className="studio-card-top">
                    <span className="studio-icon-tile" aria-hidden="true">
                      <Store size={20} />
                    </span>
                    <span className="studio-chip" data-tone={s.tone}>
                      {s.tone === "success" && <span className="studio-dot" aria-hidden="true" />} {s.label}
                    </span>
                  </div>
                  <h2 className="cabang-card-name">{store.name}</h2>
                  <p className="studio-card-meta">{ways(store)}</p>
                  <p className="studio-card-meta">{counters(store)}</p>
                  {store.address && (
                    <p className="studio-card-meta">
                      <MapPin size={14} aria-hidden="true" /> {store.address}
                    </p>
                  )}
                  {note && (
                    <p className="cabang-warning">
                      <AlertTriangle size={16} aria-hidden="true" /> {note}
                    </p>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <p className="admin-muted cabang-note">
        Menu dipakai semua cabang. Harga dan ketersediaan per cabang diatur di halaman <Link href={`/admin/m/${slug}/menu`}>Menu</Link>.
      </p>
    </>
  );
}
