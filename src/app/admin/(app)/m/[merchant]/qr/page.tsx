import Link from "next/link";
import QRCode from "qrcode";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { orderModeUrl, tableOrderUrl, takeawayOrderUrl } from "@/server/stores/qr";
import { listOrderModes } from "@/server/stores/forms";
import { orderBaseUrl } from "../order-base-url";
import { listStoreQr } from "@/server/stores/tables";
import { addTablesAction, rotateTableQrAction } from "./actions";
import { PrintButton } from "./PrintButton";

export const metadata = { title: "QR · Servana Studio" };

async function QrCard({ url, title, subtitle }: { url: string; title: string; subtitle: string }) {
  const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return (
    <figure className="admin-qr-card">
      <figcaption>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </figcaption>
      {/* The SVG comes from the qrcode library for our own URL. */}
      <div className="admin-qr-image" role="img" aria-label={`QR ${title}`} dangerouslySetInnerHTML={{ __html: svg }} />
      <p>Pindai untuk lihat menu dan pesan</p>
    </figure>
  );
}

export default async function QrPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  const canWrite = hasPermission(access, "store.write");
  const db = getDb();
  const [stores, baseUrl] = await Promise.all([listStoreQr(db, access.merchantId, access.membershipId), orderBaseUrl()]);
  // Order modes such as room service get their own QR, for the rooms they serve (ADR-038).
  const modes = new Map(await Promise.all(stores.map(async (store) => [store.id, await listOrderModes(db, access.merchantId, store.id)] as const)));
  if (!baseUrl) {
    return (
      <p className="admin-error">
        Alamat Servana Order belum diatur di server (ORDER_BASE_URL), jadi QR belum bisa dicetak. Hubungi admin Servana.
      </p>
    );
  }

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb admin-no-print">
        <Link href="/admin">Beranda</Link> / <span>{access.merchantName}</span>
      </nav>
      <h1 className="admin-no-print">QR meja dan bawa pulang</h1>
      <p className="admin-muted admin-no-print">
        Tempel QR meja di tiap meja dan QR bawa pulang di kasir. Kalau QR sebuah meja disalin atau hilang, ganti QR-nya;
        QR lama langsung tidak berlaku.
      </p>
      <div className="admin-no-print">
        <PrintButton />
      </div>

      {stores.map((store) => (
        <section key={store.id} aria-labelledby={`store-${store.id}`} className="admin-qr-store">
          <h2 id={`store-${store.id}`} className="admin-no-print">
            {store.name}
          </h2>

          {store.dineIn && canWrite && (
            <ActionForm
              action={addTablesAction.bind(null, slug)}
              resetOnSave
              className="admin-form admin-form-row admin-no-print"
            >
              <input type="hidden" name="storeId" value={store.id} />
              <label htmlFor={`count-${store.id}`}>
                {store.tables.length === 0 ? "Jumlah meja" : "Tambah meja"}
              </label>
              <input id={`count-${store.id}`} name="count" inputMode="numeric" required placeholder="10" />
              <SubmitButton variant="quiet">{store.tables.length === 0 ? "Buat QR meja" : "Tambah"}</SubmitButton>
            </ActionForm>
          )}
          {store.dineIn && store.tables.length === 0 && (
            <p className="admin-muted admin-no-print">Belum ada meja. Isi jumlah meja untuk membuat QR-nya.</p>
          )}

          <div className="admin-qr-grid">
            {store.takeaway && (
              <QrCard
                url={takeawayOrderUrl(baseUrl, slug, store.code)}
                title="Bawa pulang"
                subtitle={store.name}
              />
            )}
            {(modes.get(store.id) ?? [])
              .filter((mode) => mode.isEnabled)
              .map((mode) => (
                <QrCard key={mode.id} url={orderModeUrl(baseUrl, slug, store.code, mode.id)} title={mode.name} subtitle={store.name} />
              ))}
            {store.dineIn &&
              store.tables.filter((table) => table.isActive).map((table) => (
                <div key={table.id} className="admin-qr-cell">
                  <QrCard url={tableOrderUrl(baseUrl, slug, table.qrToken)} title={`Meja ${table.code}`} subtitle={store.name} />
                  {canWrite && (
                    <ActionForm
                      action={rotateTableQrAction.bind(null, slug)}
                      confirm={`Ganti QR meja ${table.code}? QR yang sudah tertempel tidak berlaku lagi.`}
                      className="admin-no-print"
                    >
                      <input type="hidden" name="tableId" value={table.id} />
                      <SubmitButton variant="quiet" aria-label={`Ganti QR meja ${table.code}`}>
                        Ganti QR
                      </SubmitButton>
                    </ActionForm>
                  )}
                </div>
              ))}
          </div>
        </section>
      ))}
    </>
  );
}
