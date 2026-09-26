import Link from "next/link";
import { MapPin, Plus, Store } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { createStoreAction } from "./actions";
import { CHANNEL_NAMES } from "./labels";

export const metadata = { title: "Toko · Servana Studio" };

export default async function StoresPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  const db = getDb();
  const [stores, restricted] = await Promise.all([
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const canAdd = hasPermission(access, "store.write") && !restricted;

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Toko</p>
        <h1>Toko {access.merchantName}</h1>
        <p>Setiap toko punya channel, jam buka, meja dan pengaturannya sendiri. Menu dipakai bersama.</p>
      </header>

      {stores.length === 0 ? (
        <p className="studio-empty">Belum ada toko yang bisa Anda kelola.</p>
      ) : (
        <ul className="studio-grid" aria-label="Daftar toko">
          {stores.map((store) => (
            <li key={store.id} className="studio-card" data-inactive={!store.isActive}>
              <Link href={`/admin/m/${slug}/stores/${store.id}`} className="studio-card-link">
                <div className="studio-card-top">
                  <span className="studio-icon-tile" aria-hidden="true">
                    <Store size={20} />
                  </span>
                  {!store.isActive ? (
                    <span className="studio-chip">Nonaktif</span>
                  ) : store.isPaused ? (
                    <span className="studio-chip" data-tone="warning">
                      <span className="studio-dot" aria-hidden="true" /> Dijeda
                    </span>
                  ) : (
                    <span className="studio-chip" data-tone="success">
                      <span className="studio-dot" data-live="true" aria-hidden="true" /> Menerima pesanan
                    </span>
                  )}
                </div>
                <h3>{store.name}</h3>
                <p className="studio-card-meta">
                  <span>Kode {store.code}</span>
                  {store.address && (
                    <span>
                      <MapPin size={14} aria-hidden="true" /> {store.address}
                    </span>
                  )}
                </p>
                <p className="studio-card-meta">
                  {store.channels.length
                    ? store.channels.map((channel) => (
                        <span key={channel} className="studio-chip" data-tone="primary">
                          {CHANNEL_NAMES[channel] ?? channel}
                        </span>
                      ))
                    : "Belum ada channel aktif"}
                  <span>{store.tableCount} meja</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {canAdd && (
        <section className="studio-section" aria-labelledby="tambah-toko">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <Plus size={20} />
            </span>
            <div>
              <h2 id="tambah-toko">Tambah toko</h2>
              <p>Toko baru langsung punya channel makan di tempat (QR meja) dan bawa pulang. Detail lain bisa diatur setelahnya.</p>
            </div>
          </header>
          <ActionForm action={createStoreAction.bind(null, slug)} className="admin-form studio-form-grid">
            <label>
              Nama toko
              <input name="name" required maxLength={120} placeholder="Nostro Kemang" />
            </label>
            <label>
              Kode toko
              <input name="code" required maxLength={32} pattern="[A-Za-z0-9_\-]{1,32}" placeholder="KMG" style={{ textTransform: "uppercase" }} />
              <small className="admin-muted">Dipakai di link bawa pulang dan laporan.</small>
            </label>
            <label>
              Alamat
              <input name="address" maxLength={300} />
            </label>
            <label>
              Telepon
              <input name="phone" type="tel" inputMode="tel" maxLength={20} />
            </label>
            <input type="hidden" name="timezone" value="Asia/Jakarta" />
            <div className="studio-form-actions">
              <SubmitButton>Tambah toko</SubmitButton>
            </div>
          </ActionForm>
        </section>
      )}
    </>
  );
}
