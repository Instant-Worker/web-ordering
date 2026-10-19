import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { CalendarClock, ChevronRight } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PrintAllButton, QrActions } from "@/components/admin/QrActions";
import { StoreTabs } from "@/components/admin/StoreTabs";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { getStore } from "@/server/stores/config";
import { listOrderModes } from "@/server/stores/forms";
import { orderModeUrl, tableOrderUrl, takeawayOrderUrl } from "@/server/stores/qr";
import { dineInQrNote, listStoreQr, modesWithQr, type StoreQr } from "@/server/stores/tables";
import { orderBaseUrl } from "../../../order-base-url";
import { updateTableAction } from "../../actions";
import { addTablesAction, rotateTableQrAction, undoTableQrAction } from "./actions";
import "@/app/admin/cabang.css";

export const metadata = { title: "Meja & QR · Servana Studio" };

/** One printable QR card. The SVG comes from the qrcode library for our own URL. */
async function QrCard({ url, title, subtitle }: { url: string; title: string; subtitle: string }) {
  const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return (
    <figure className="admin-qr-card cabang-qr">
      <div className="admin-qr-image" role="img" aria-label={`QR ${title}`} dangerouslySetInnerHTML={{ __html: svg }} />
      <figcaption>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </figcaption>
      <p>Pindai untuk lihat menu dan pesan</p>
    </figure>
  );
}

type Table = StoreQr["tables"][number];

/** Tables by area in the order staff numbered them; tables without an area come first. */
function byArea(tables: readonly Table[]): [string | null, Table[]][] {
  const areas = new Map<string | null, Table[]>();
  for (const table of tables) areas.set(table.area, [...(areas.get(table.area) ?? []), table]);
  return [...areas].sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b, "id")));
}

function TableEditor({ slug, table, canWrite }: { slug: string; table: Table; canWrite: boolean }) {
  if (!canWrite) return null;
  return (
    <details className="cabang-table-edit admin-no-print">
      <summary>Ubah nomor, area, kursi</summary>
      <ActionForm action={updateTableAction.bind(null, slug)} className="admin-form studio-form-grid" aria-label={`Ubah meja ${table.code}`}>
        <input type="hidden" name="tableId" value={table.id} />
        <label>
          Nomor
          <input name="code" defaultValue={table.code} maxLength={20} required />
        </label>
        <label>
          Area
          <input name="area" defaultValue={table.area ?? ""} maxLength={40} placeholder="mis. Teras" />
        </label>
        <label>
          Kursi
          <input name="capacity" inputMode="numeric" defaultValue={table.capacity ?? ""} maxLength={3} />
        </label>
        <label className="studio-switch studio-switch-row">
          <input type="checkbox" name="isActive" defaultChecked={table.isActive} />
          <span className="studio-switch-track" aria-hidden="true" />
          Meja aktif (QR bisa dipakai)
        </label>
        <div className="studio-form-actions">
          <SubmitButton variant="quiet">Simpan meja</SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}

export default async function StoreTablesPage({ params }: { params: Promise<{ merchant: string; storeId: string }> }) {
  const { merchant: slug, storeId } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat cabang {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const db = getDb();
  const store = await getStore(db, { merchantId: access.merchantId, membershipId: access.membershipId }, storeId);
  if (!store) notFound();
  const canWrite = hasPermission(access, "store.write");
  const [[qr], modes, baseUrl] = await Promise.all([
    listStoreQr(db, access.merchantId, access.membershipId, storeId),
    listOrderModes(db, access.merchantId, storeId),
    orderBaseUrl(),
  ]);
  const base = `/admin/m/${slug}/stores`;

  const head = (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb admin-no-print">
        <Link href={base}>Cabang</Link> / <Link href={`${base}/${storeId}`}>{store.name}</Link> / <span>Meja & QR</span>
      </nav>
      <header className="studio-page-head admin-no-print">
        <p className="studio-eyebrow">Kode {store.code}</p>
        <h1>{store.name}</h1>
      </header>
      <StoreTabs slug={slug} storeId={storeId} active="meja" />
    </>
  );
  if (!baseUrl) {
    return (
      <>
        {head}
        <p className="admin-error">Alamat Servana Order belum diatur di server (ORDER_BASE_URL), jadi QR belum bisa dicetak. Hubungi admin Servana.</p>
      </>
    );
  }
  if (!qr) {
    return (
      <>
        {head}
        <p className="studio-empty">Cabang ini nonaktif, jadi QR-nya tidak bisa dipakai. Aktifkan lagi di tab Info.</p>
      </>
    );
  }
  const active = qr.tables.filter((t) => t.isActive);
  const off = qr.tables.filter((t) => !t.isActive);
  const liveModes = modesWithQr(modes, qr);
  const note = dineInQrNote(qr);
  const cara = <Link href={`${base}/${storeId}?tab=cara-pesan`}>Cara pesan</Link>;

  return (
    <>
      {head}
      <div className="cabang-qr-toolbar admin-no-print">
        <PrintAllButton label="Cetak semua QR cabang ini" />
        {qr.dineIn && canWrite && (
          <ActionForm action={addTablesAction.bind(null, slug)} resetOnSave className="admin-form cabang-add-tables" aria-label="Tambah meja">
            <input type="hidden" name="storeId" value={storeId} />
            <label htmlFor="jumlah-meja">{qr.tables.length === 0 ? "Jumlah meja" : "Tambah meja"}</label>
            <input id="jumlah-meja" name="count" inputMode="numeric" pattern="[0-9]*" maxLength={3} required placeholder="mis. 5" />
            <SubmitButton variant="quiet">{qr.tables.length === 0 ? "Buat QR meja" : "Tambah"}</SubmitButton>
          </ActionForm>
        )}
      </div>

      {qr.takeaway && (
        <section className="studio-section cabang-qr-section" aria-labelledby="judul-qr-bawa">
          <header className="admin-no-print">
            <div>
              <h2 id="judul-qr-bawa">QR bawa pulang</h2>
              <p>Tempel di kasir atau bagikan link.</p>
            </div>
          </header>
          <ul className="cabang-qr-list">
            <li className="cabang-qr-item" data-qr-item>
              <QrCard url={takeawayOrderUrl(baseUrl, slug, store.code)} title="Bawa pulang" subtitle={store.name} />
              <QrActions url={takeawayOrderUrl(baseUrl, slug, store.code)} title="Bawa pulang" storeName={store.name} />
            </li>
          </ul>
        </section>
      )}

      {liveModes.length > 0 && (
        <section className="studio-section cabang-qr-section" aria-labelledby="judul-qr-mode">
          <header className="admin-no-print">
            <div>
              <h2 id="judul-qr-mode">QR mode pesanan</h2>
              <p>Satu QR untuk tiap mode yang aktif, misalnya pesan ke kamar.</p>
            </div>
          </header>
          <ul className="cabang-qr-list">
            {liveModes.map((mode) => (
              <li key={mode.id} className="cabang-qr-item" data-qr-item>
                <QrCard url={orderModeUrl(baseUrl, slug, store.code, mode.id)} title={mode.name} subtitle={store.name} />
                <QrActions url={orderModeUrl(baseUrl, slug, store.code, mode.id)} title={mode.name} storeName={store.name} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {note ? (
        // Each sentence names only the switches that give a table QR (reviews 5566771694, 5566965777).
        <p className="studio-empty admin-no-print">
          {note === "cashier_only" && (
            <>
              Makan di tempat diatur Hanya di kasir: tamu tidak memesan dari QR meja, kasir tetap bisa mencatat pesanan makan di tempat. Matikan
              Hanya di kasir di tab {cara} untuk memakai QR meja.
            </>
          )}
          {note === "counter" && <>Makan di tempat dilayani kasir; tamu memesan lewat QR di kasir. Pilih QR di meja di tab {cara} untuk memberi tamu QR meja.</>}
          {note === "counter_cashier_only" && (
            <>
              Makan di tempat dilayani kasir dan diatur Hanya di kasir, jadi tamu tidak memesan dari QR meja. Pilih QR di meja dan matikan Hanya
              di kasir di tab {cara} untuk memberi tamu QR meja.
            </>
          )}
          {note === "off" && <>Scan QR di meja belum aktif di cabang ini. Nyalakan di tab {cara} untuk membuat QR meja.</>}
        </p>
      ) : active.length === 0 ? (
        <p className="studio-empty admin-no-print">Belum ada meja. Isi jumlah meja di atas untuk membuat QR-nya.</p>
      ) : (
        byArea(active).map(([area, tables]) => (
          <section key={area ?? ""} className="studio-section cabang-qr-section" aria-label={`${area ?? "Meja"}, ${tables.length} meja`}>
            <h2 className="cabang-area admin-no-print">
              {area ?? "Meja"} · {tables.length} meja
            </h2>
            <ul className="cabang-qr-list">
              {tables.map((table) => (
                <li key={table.id} className="cabang-qr-item" data-qr-item>
                  <QrCard url={tableOrderUrl(baseUrl, slug, table.qrToken)} title={`Meja ${table.code}`} subtitle={store.name} />
                  <p className="cabang-qr-meta admin-no-print">{table.capacity ? `${table.capacity} kursi` : "Kursi belum diisi"}</p>
                  <QrActions
                    url={tableOrderUrl(baseUrl, slug, table.qrToken)}
                    title={`Meja ${table.code}`}
                    storeName={store.name}
                    rotate={
                      canWrite
                        ? { rotate: rotateTableQrAction.bind(null, slug, table.id), undo: undoTableQrAction.bind(null, slug, table.id) }
                        : undefined
                    }
                  />
                  <TableEditor slug={slug} table={table} canWrite={canWrite} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {off.length > 0 && (
        <section className="studio-section admin-no-print" aria-labelledby="judul-meja-mati">
          <header>
            <div>
              <h2 id="judul-meja-mati">Meja nonaktif</h2>
              <p>QR meja ini tidak bisa dipakai. Aktifkan lagi untuk memakai QR yang sama.</p>
            </div>
          </header>
          <ul className="cabang-qr-list">
            {off.map((table) => (
              <li key={table.id} className="cabang-qr-item">
                <strong>Meja {table.code}</strong>
                <TableEditor slug={slug} table={table} canWrite={canWrite} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <Link href={`${base}/${storeId}/reservations`} className="studio-store-link admin-no-print">
        <span className="studio-icon-tile" aria-hidden="true">
          <CalendarClock size={20} />
        </span>
        <span>
          <strong>Reservasi meja</strong>
          <span className="studio-device-meta">Atur reservasi online untuk meja cabang ini</span>
        </span>
        <span aria-hidden="true">
          <ChevronRight size={20} />
        </span>
      </Link>
    </>
  );
}
