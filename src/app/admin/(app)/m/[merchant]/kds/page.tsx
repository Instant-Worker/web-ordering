import Link from "next/link";
import { headers } from "next/headers";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { CopyText } from "@/components/admin/CopyText";
import { KdsBoard } from "@/components/kds/KdsBoard";
import { brandCssVars } from "@/lib/brand/palette";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getStoreBrand } from "@/server/brand/read";
import { getDb } from "@/server/db/client";
import { canUseKds, loadBoardData, loadThresholds } from "@/server/kds/board";
import { listScreens, type KdsScreenRow } from "@/server/kds/screens";
import { listStores } from "@/server/stores/config";
import { storeReach } from "@/server/stores/reach";
import { advanceStaffTicket, createScreenAction, loadStaffBoard, repairScreenAction, saveThresholdsAction, screenEnabledAction } from "./actions";

export const metadata = { title: "Dapur · Servana Studio" };
export const dynamic = "force-dynamic";

const ONLINE_MS = 5 * 60 * 1000;

function ago(date: Date, now: Date): string {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} jam lalu` : `${Math.round(hours / 24)} hari lalu`;
}

function screenState(screen: KdsScreenRow, now: Date): string {
  if (screen.status === "disabled") return "Nonaktif";
  if (screen.status === "pending") return screen.pairingCode ? "Menunggu dipasang" : "Kode kedaluwarsa";
  if (screen.lastSeenAt && now.getTime() - screen.lastSeenAt.getTime() < ONLINE_MS) return "Menyala";
  return screen.lastSeenAt ? `Terakhir aktif ${ago(screen.lastSeenAt, now)}` : "Belum pernah aktif";
}

async function screenAddress(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}/kds`;
}

export default async function KitchenPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ store?: string }>;
}) {
  const [{ merchant: slug }, query] = await Promise.all([params, searchParams]);
  const { access } = await requireMerchant(slug);
  const db = getDb();
  const canManage = hasPermission(access, "device.manage");
  const canTune = hasPermission(access, "store.write");
  if (!hasPermission(access, "order.kitchen") && !hasPermission(access, "payment.take") && !canManage) {
    return <p className="admin-error">Akun Anda tidak punya izin membuka layar dapur. Minta pemilik menambahkan izin Dapur.</p>;
  }

  const reach = await storeReach(access.merchantId, access.membershipId);
  const stores = (await listStores(db, access.merchantId, access.membershipId)).filter((store) => store.isActive);
  const store = stores.find((candidate) => candidate.id === query.store) ?? stores[0];
  const base = `/admin/m/${slug}/kds`;

  if (!store) {
    return (
      <>
        <header className="studio-page-head">
          <p className="studio-eyebrow">Hari ini</p>
          <h1>Dapur</h1>
        </header>
        <p>Belum ada cabang aktif yang bisa Anda buka. Tambahkan cabang di menu Cabang, atau minta pemilik memberi akses ke cabangnya.</p>
      </>
    );
  }

  const canView = canUseKds(access.permissions, store.id, reach, access.viaPlatform);
  const now = new Date();
  const [brand, initial, thresholds, screens, address] = await Promise.all([
    getStoreBrand(db, access.merchantId, store.id),
    canView ? loadBoardData(db, access.merchantId, store.id) : Promise.resolve(null),
    loadThresholds(db, access.merchantId, store.id),
    canManage ? listScreens(db, access.merchantId, store.id, now) : Promise.resolve([]),
    canManage ? screenAddress() : Promise.resolve(""),
  ]);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Hari ini</p>
        <h1>Dapur</h1>
        <p>
          Antrean pesanan untuk dapur, dengan timer sejak pesanan masuk dapur. Satu ketukan memajukan satu langkah dan tidak bisa dibatalkan, jadi layar meminta
          ketukan kedua. Tablet dapur bisa dipasang sekali dengan kode di bawah, lalu membuka layar ini sendiri tanpa masuk akun.
        </p>
      </header>

      {stores.length > 1 && (
        <nav aria-label="Pilih cabang" className="kds-stores">
          {stores.map((candidate) => (
            <Link key={candidate.id} href={`${base}?store=${candidate.id}`} aria-current={candidate.id === store.id ? "page" : undefined}>
              {candidate.name}
            </Link>
          ))}
        </nav>
      )}

      {initial ? (
        <KdsBoard
          key={store.id}
          variant="studio"
          initial={initial}
          storeName={store.name}
          brandVars={brand ? brandCssVars(brand.palette) : undefined}
          load={loadStaffBoard.bind(null, slug, store.id)}
          advance={advanceStaffTicket.bind(null, slug, store.id)}
        />
      ) : (
        <p className="admin-error">Akun Anda tidak punya izin memakai layar dapur di cabang {store.name}.</p>
      )}

      {canTune && (
        <section className="studio-section" aria-labelledby="judul-batas">
          <header>
            <div>
              <h2 id="judul-batas">Batas waktu</h2>
              <p>
                Tiket diberi tanda HAMPIR dan TERLAMBAT menurut menit sejak masuk dapur. Angka 8 dan 15 menit adalah perkiraan awal yang belum diuji di dapur Anda; sesuaikan
                dengan waktu masak yang wajar di cabang ini.
              </p>
            </div>
          </header>
          <ActionForm action={saveThresholdsAction.bind(null, slug)} className="admin-form" key={`${store.id}-${thresholds.warnMin}-${thresholds.lateMin}`}>
            <input type="hidden" name="storeId" value={store.id} />
            <ActionField name="warnMin" label="HAMPIR sesudah (menit)" hint="Misalnya 8. Bilangan bulat 1 sampai 240." type="number" inputMode="numeric" min={1} max={240} defaultValue={thresholds.warnMin} required />
            <ActionField name="lateMin" label="TERLAMBAT sesudah (menit)" hint="Harus lebih besar dari batas HAMPIR." type="number" inputMode="numeric" min={1} max={240} defaultValue={thresholds.lateMin} required />
            <SubmitButton>Simpan batas waktu</SubmitButton>
          </ActionForm>
        </section>
      )}

      {canManage && (
        <section className="studio-section" aria-labelledby="judul-layar">
          <header>
            <div>
              <h2 id="judul-layar">Layar dapur</h2>
              <p>
                Tablet yang dipasang di dapur cabang {store.name}. Layar hanya bisa membuka antrean cabang ini dan memajukan tiket; tidak bisa membuka Studio. Nonaktifkan
                layar bila tablet hilang atau diganti: layar itu langsung ditolak pada permintaan berikutnya.
              </p>
            </div>
          </header>
          {screens.length === 0 ? (
            <p>Belum ada layar dapur di cabang ini. Buat satu di bawah, lalu masukkan kodenya di tablet.</p>
          ) : (
            <ul className="studio-device-list">
              {screens.map((screen) => (
                <li key={screen.id} className="studio-device" data-status={screen.status}>
                  <div className="studio-device-head">
                    <div>
                      <strong>{screen.name}</strong>
                      <span className="studio-device-meta"> {screen.code}</span>
                    </div>
                    <span className="studio-chip">{screenState(screen, now)}</span>
                  </div>
                  {screen.status === "pending" && screen.pairingCode && (
                    <div className="studio-device-code">
                      <p>1. Di tablet dapur, buka alamat ini di peramban:</p>
                      <CopyText value={address} label="Alamat layar dapur" />
                      <p>2. Masukkan kode pasang ini. Kode hanya sekali pakai dan berlaku 24 jam:</p>
                      <CopyText value={screen.pairingCode} label="Kode pasang" />
                    </div>
                  )}
                  <div className="studio-device-actions">
                    <ActionForm action={repairScreenAction.bind(null, slug)} announceSaved={false} confirm="Tablet yang sekarang dipakai akan keluar dan butuh kode baru. Lanjutkan?">
                      <input type="hidden" name="deviceId" value={screen.id} />
                      <SubmitButton variant="quiet">Pasang ulang</SubmitButton>
                    </ActionForm>
                    <ActionForm action={screenEnabledAction.bind(null, slug)} announceSaved={false}>
                      <input type="hidden" name="deviceId" value={screen.id} />
                      <input type="hidden" name="enabled" value={screen.status === "disabled" ? "1" : "0"} />
                      <SubmitButton variant={screen.status === "disabled" ? "quiet" : "danger"}>{screen.status === "disabled" ? "Aktifkan" : "Nonaktifkan"}</SubmitButton>
                    </ActionForm>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={createScreenAction.bind(null, slug)} className="admin-form" resetOnSave>
            <input type="hidden" name="storeId" value={store.id} />
            <ActionField name="name" label="Nama layar baru" hint='Misalnya "Dapur utama". Paling panjang 60 karakter.' maxLength={60} required />
            <SubmitButton>Buat layar dan kode pasang</SubmitButton>
          </ActionForm>
        </section>
      )}
    </>
  );
}
