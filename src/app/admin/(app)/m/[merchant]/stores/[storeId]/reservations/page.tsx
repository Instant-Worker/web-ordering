import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, CalendarClock, Clock, Link2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { HoursEditor } from "@/components/admin/HoursEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { getReservationConfig } from "@/server/reservations/settings";
import { SLOT_MINUTES } from "@/server/reservations/slots";
import { getStore } from "@/server/stores/config";
import { resolveOrderBaseUrl } from "@/server/stores/qr";
import { saveReservationHoursAction, saveReservationSettingsAction } from "./actions";

export const metadata = { title: "Reservasi meja · Servana Studio" };

/** Where guests open Servana Order; null in production until ORDER_BASE_URL is set. */
async function orderBaseUrl(): Promise<string | null> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return resolveOrderBaseUrl(process.env, `${proto}://${host}`);
}

export default async function ReservationsPage({ params }: { params: Promise<{ merchant: string; storeId: string }> }) {
  const { merchant: slug, storeId } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const db = getDb();
  const store = await getStore(db, { merchantId: access.merchantId, membershipId: access.membershipId }, storeId);
  if (!store) notFound();
  const canWrite = hasPermission(access, "store.write");
  const [{ settings, hours, seatedTables }, baseUrl] = await Promise.all([getReservationConfig(db, access.merchantId, storeId), orderBaseUrl()]);
  const base = `/admin/m/${slug}/stores`;
  const guestPath = `/order/${encodeURIComponent(slug)}/reservation?store=${encodeURIComponent(store.code)}`;
  const problems = [
    settings.enabled && hours.length === 0 ? "Belum ada jam reservasi, jadi tamu belum bisa memilih jam. Isi jam di bawah." : null,
    settings.enabled && settings.capacityMode === "per_table" && seatedTables === 0
      ? "Belum ada meja aktif dengan jumlah kursi, jadi tidak ada meja yang bisa dipesan. Isi kursi tiap meja di bagian Meja halaman toko."
      : null,
    settings.enabled && !store.is_active ? "Toko ini nonaktif, jadi tamu tidak bisa membuka halaman reservasinya." : null,
  ].filter((text): text is string => text !== null);

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Toko</Link> / <Link href={`${base}/${storeId}`}>{store.name}</Link> / <span>Reservasi meja</span>
      </nav>
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Servana Order · Servana Counter</p>
          <h1>Reservasi meja</h1>
          <p>
            Tamu memesan jam dari link reservasi, kasir melihatnya di Servana Counter. Perubahan berlaku untuk reservasi baru; reservasi yang sudah
            masuk tetap dengan jam, meja dan batas pembatalannya.
          </p>
        </div>
        <span className="studio-chip" data-tone={settings.enabled ? "success" : undefined}>
          <span className="studio-dot" data-live={settings.enabled ? "true" : undefined} aria-hidden="true" />{" "}
          {settings.enabled ? "Menerima reservasi" : "Belum aktif"}
        </span>
      </header>

      {problems.map((text) => (
        <p key={text} className="studio-notice" data-tone="warning" role="status">
          <AlertTriangle size={18} aria-hidden="true" /> {text}
        </p>
      ))}

      <section id="aturan" className="studio-section" aria-labelledby="judul-aturan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <CalendarClock size={20} />
          </span>
          <div>
            <h2 id="judul-aturan">Aturan reservasi</h2>
            <p>Jam yang ditawarkan ke tamu mengikuti interval, durasi dan kapasitas ini. Zona waktu {store.timezone}.</p>
          </div>
        </header>
        <ActionForm action={saveReservationSettingsAction.bind(null, slug)} className="admin-form studio-form-grid studio-reservation-form" aria-label="Aturan reservasi">
          <input type="hidden" name="storeId" value={storeId} />
          <label className="studio-switch studio-switch-row">
            <input type="checkbox" name="enabled" defaultChecked={settings.enabled} disabled={!canWrite} />
            <span className="studio-switch-track" aria-hidden="true" />
            Terima reservasi online
          </label>
          <label>
            Interval slot
            <select name="slotMinutes" defaultValue={String(settings.slotMinutes)} disabled={!canWrite}>
              {SLOT_MINUTES.map((minutes) => (
                <option key={minutes} value={minutes}>
                  Setiap {minutes} menit
                </option>
              ))}
            </select>
            <small className="admin-muted">Jarak antar jam mulai yang bisa dipilih tamu.</small>
          </label>
          <label>
            Durasi reservasi (menit)
            <input name="durationMinutes" type="number" inputMode="numeric" min={15} max={480} required defaultValue={settings.durationMinutes} disabled={!canWrite} />
            <small className="admin-muted">Berapa lama kursi dipegang untuk satu reservasi.</small>
          </label>
          <fieldset className="studio-reservation-capacity">
            <legend>Kapasitas</legend>
            <div className="studio-choice-list">
              <label className="studio-choice">
                <input type="radio" name="capacityMode" value="per_slot" defaultChecked={settings.capacityMode === "per_slot"} disabled={!canWrite} />
                <span>
                  <strong>Per slot</strong>
                  <small>Jumlah tamu reservasi yang duduk bersamaan dibatasi.</small>
                </span>
              </label>
              <label className="studio-choice">
                <input type="radio" name="capacityMode" value="per_table" defaultChecked={settings.capacityMode === "per_table"} disabled={!canWrite} />
                <span>
                  <strong>Per meja</strong>
                  <small>
                    Setiap reservasi mendapat satu meja kosong dengan kursi cukup. {seatedTables} meja aktif punya jumlah kursi.
                  </small>
                </span>
              </label>
            </div>
          </fieldset>
          <label className="studio-reservation-per-slot">
            Tamu per slot (orang)
            <input
              name="guestsPerSlot"
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              defaultValue={settings.guestsPerSlot ?? ""}
              disabled={!canWrite}
            />
            <small className="admin-muted">Untuk kapasitas per slot: paling banyak sekian orang reservasi duduk bersamaan.</small>
          </label>
          <label>
            Rombongan terbesar (orang)
            <input name="maxPartySize" type="number" inputMode="numeric" min={1} max={100} required defaultValue={settings.maxPartySize} disabled={!canWrite} />
          </label>
          <label>
            Bisa dipesan sampai (hari ke depan)
            <input name="maxDaysAhead" type="number" inputMode="numeric" min={0} max={90} required defaultValue={settings.maxDaysAhead} disabled={!canWrite} />
            <small className="admin-muted">0 berarti hanya untuk hari ini.</small>
          </label>
          <label>
            Batas pembatalan (menit sebelum jam reservasi)
            <input
              name="cancelBeforeMinutes"
              type="number"
              inputMode="numeric"
              min={0}
              max={10080}
              required
              defaultValue={settings.cancelBeforeMinutes}
              disabled={!canWrite}
            />
            <small className="admin-muted">Lewat batas ini tamu tidak bisa membatalkan dari link dan perlu menghubungi toko.</small>
          </label>
          {canWrite && (
            <div className="studio-form-actions">
              <SubmitButton>Simpan aturan</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>

      <section id="jam-reservasi" className="studio-section" aria-labelledby="judul-jam-reservasi">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Clock size={20} />
          </span>
          <div>
            <h2 id="judul-jam-reservasi">Jam reservasi</h2>
            <p>Jam mulai reservasi yang bisa dipilih tamu. Tanggal tutup toko juga menutup reservasi di hari itu.</p>
          </div>
        </header>
        <HoursEditor
          action={saveReservationHoursAction.bind(null, slug)}
          fields={{ storeId }}
          initial={hours}
          disabled={!canWrite}
          label="Jam reservasi"
          emptyText="Belum ada jam reservasi, jadi tamu belum bisa memilih jam. Tambahkan jam di hari mana saja."
          saveLabel="Simpan jam reservasi"
        />
      </section>

      <section id="link-reservasi" className="studio-section" aria-labelledby="judul-link-reservasi">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Link2 size={20} />
          </span>
          <div>
            <h2 id="judul-link-reservasi">Link untuk tamu</h2>
            <p>Bagikan di Instagram, WhatsApp atau Google Maps. Menu toko ini juga menampilkan tombol reservasi saat reservasi aktif.</p>
          </div>
        </header>
        {baseUrl ? (
          <p className="studio-reservation-link">
            <a href={`${baseUrl}${guestPath}`} target="_blank" rel="noreferrer">
              {`${baseUrl}${guestPath}`}
            </a>
          </p>
        ) : (
          <p className="studio-notice" data-tone="warning">
            Alamat Servana Order belum diatur di server (ORDER_BASE_URL). Link: {guestPath}
          </p>
        )}
      </section>
    </>
  );
}
