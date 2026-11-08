import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, Gauge, Plus, Monitor, Tablet } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { QueueScreenForm } from "@/components/admin/QueueScreenForm";
import { StoreTabs } from "@/components/admin/StoreTabs";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { printStats, PRINT_TARGET_CASHIER_RATE, PRINT_TARGET_MS, type PrintStats } from "@/server/printing/stats";
import { QUEUE_SCREENS_MAX, listQueueScreens, type QueueScreen } from "@/server/order/queue-screens";
import { getStore } from "@/server/stores/config";
import { DEVICE_CHANNELS, listOpenPrintJobs, listStoreDevices, type StoreDevice } from "@/server/stores/devices";
import { CHANNEL_NAMES } from "../../labels";
import { createQueueScreenAction, deviceChannelsAction, deviceEnabledAction, revokeQueueScreenAction, rotateQueueScreenAction } from "./actions";

export const metadata = { title: "Perangkat · Servana Studio" };

const STATS_DAYS = 7;

const percent = (value: number) => `${(value * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
const seconds = (ms: number) => `${(ms / 1000).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dtk`;

/** Tickets out within 5 seconds and fewer than 3% left to the cashier (ADR-027), for the last week. */
function PrintStatsPanel({ stats }: { stats: PrintStats }) {
  const fastOk = stats.withinTarget !== null && stats.withinTarget >= 1 - PRINT_TARGET_CASHIER_RATE;
  const cashierOk = stats.needCashierRate !== null && stats.needCashierRate < PRINT_TARGET_CASHIER_RATE;
  return (
    <section id="kinerja-cetak" className="studio-section" aria-labelledby="judul-kinerja-cetak">
      <header>
        <span className="studio-icon-tile" aria-hidden="true">
          <Gauge size={20} />
        </span>
        <div>
          <h2 id="judul-kinerja-cetak">Kinerja cetak</h2>
          <p>
            {stats.total.toLocaleString("id-ID")} cetakan otomatis dalam {STATS_DAYS} hari terakhir, tanpa cetak ulang dari kasir. Target: keluar dalam{" "}
            {PRINT_TARGET_MS / 1000} detik, dan kurang dari {percent(PRINT_TARGET_CASHIER_RATE)} perlu kasir.
          </p>
        </div>
      </header>
      <dl className="studio-print-stats">
        <div data-tone={stats.withinTarget === null ? undefined : fastOk ? "success" : "warning"}>
          <dt>Keluar ≤ {PRINT_TARGET_MS / 1000} detik</dt>
          <dd>{stats.withinTarget === null ? "–" : percent(stats.withinTarget)}</dd>
        </div>
        <div>
          <dt>Waktu tengah</dt>
          <dd>{stats.medianMs === null ? "–" : seconds(stats.medianMs)}</dd>
          {stats.p95Ms !== null && <small>95% dalam {seconds(stats.p95Ms)}</small>}
        </div>
        <div data-tone={cashierOk ? "success" : "warning"}>
          <dt>Perlu kasir</dt>
          <dd>{stats.needCashierRate === null ? "–" : percent(stats.needCashierRate)}</dd>
          <small>
            {stats.needCashier.toLocaleString("id-ID")} cetakan · {stats.retried.toLocaleString("id-ID")} berhasil setelah dicoba ulang
          </small>
        </div>
      </dl>
    </section>
  );
}

const JOB_NAMES: Record<string, string> = {
  receipt: "Struk",
  kitchen_ticket: "Tiket dapur",
  bill: "Tagihan",
  table_qr: "QR meja",
  shift_report: "Laporan shift",
  void_ticket: "Tiket batal",
  table_checker: "Table Checker",
  availability_notice: "Info item habis",
};

/** A device counts as online when it synced in the last five minutes. */
const ONLINE_MS = 5 * 60 * 1000;

function ago(date: Date, now: Date): string {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  return `${Math.round(hours / 24)} hari lalu`;
}

function clock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(date);
}

function deviceState(device: StoreDevice, now: Date): { label: string; tone?: string; live?: boolean } {
  if (device.status === "disabled") return { label: "Nonaktif" };
  if (device.status === "pending") return { label: "Belum dipasang", tone: "warning" };
  if (device.lastSeenAt && now.getTime() - device.lastSeenAt.getTime() < ONLINE_MS) return { label: "Online", tone: "success", live: true };
  return { label: "Offline", tone: "warning" };
}

function DeviceCard({
  slug,
  device,
  now,
  canManage,
}: {
  slug: string;
  device: StoreDevice;
  now: Date;
  canManage: boolean;
}) {
  const state = deviceState(device, now);
  const channels = device.allowedChannels ?? DEVICE_CHANNELS;
  return (
    <li className="studio-device" data-status={device.status}>
      <div className="studio-device-head">
        <span className="studio-icon-tile" aria-hidden="true">
          {device.type === "kitchen_display" || device.type === "queue_display" ? <Monitor size={20} /> : <Tablet size={20} />}
        </span>
        <div>
          <strong>{device.name}</strong>
          <span className="studio-device-meta">
            {device.code}
            {device.appVersion ? ` · versi ${device.appVersion}` : ""}
            {device.lastSeenAt ? ` · terakhir aktif ${ago(device.lastSeenAt, now)}` : ""}
          </span>
        </div>
        <span className="studio-chip" data-tone={state.tone}>
          <span className="studio-dot" data-live={state.live ? "true" : undefined} aria-hidden="true" /> {state.label}
        </span>
      </div>

      {canManage && device.status === "active" && (
        <ActionForm
          action={deviceChannelsAction.bind(null, slug)}
          className="admin-form studio-device-channels"
          aria-label={`Cara pesan ${device.name}`}
        >
          <input type="hidden" name="deviceId" value={device.id} />
          <fieldset>
            <legend>Menerima pesanan</legend>
            <div className="studio-chip-row">
              {DEVICE_CHANNELS.map((channel) => (
                <label key={channel} className="studio-check-chip">
                  <input type="checkbox" name="channels" value={channel} defaultChecked={channels.includes(channel)} />
                  <span>{CHANNEL_NAMES[channel]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <SubmitButton variant="quiet">Simpan cara pesan</SubmitButton>
        </ActionForm>
      )}

      {canManage && (
        <div className="studio-device-actions">
          <ActionForm
            action={deviceEnabledAction.bind(null, slug)}
            announceSaved={false}
            confirm={
              device.status === "disabled" ? undefined : `${device.name} langsung keluar dan tidak bisa menerima pesanan. Nonaktifkan?`
            }
            aria-label={`${device.status === "disabled" ? "Aktifkan" : "Nonaktifkan"} ${device.name}`}
          >
            <input type="hidden" name="deviceId" value={device.id} />
            <input type="hidden" name="enabled" value={device.status === "disabled" ? "true" : "false"} />
            <SubmitButton variant={device.status === "disabled" ? "quiet" : "danger"}>
              {device.status === "disabled" ? "Aktifkan lagi" : "Nonaktifkan"}
            </SubmitButton>
          </ActionForm>
        </div>
      )}
    </li>
  );
}

export default async function DevicesPage({ params }: { params: Promise<{ merchant: string; storeId: string }> }) {
  const { merchant: slug, storeId } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const db = getDb();
  const actor = {
    merchantId: access.merchantId,
    membershipId: access.membershipId,
  };
  const store = await getStore(db, actor, storeId);
  if (!store) notFound();
  const canManage = hasPermission(access, "device.manage");
  const now = new Date();
  const [devices, jobs, stats, screens] = await Promise.all([
    listStoreDevices(db, access.merchantId, access.membershipId, storeId),
    listOpenPrintJobs(db, access.merchantId, access.membershipId, storeId),
    // getStore above already checked that the store is this merchant's and visible to this account.
    printStats(db, storeId, new Date(now.getTime() - STATS_DAYS * 24 * 60 * 60 * 1000), now),
    canManage ? listQueueScreens(db, access.merchantId, storeId) : Promise.resolve([] as QueueScreen[]),
  ]);
  const base = `/admin/m/${slug}/stores`;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Cabang</Link> / <Link href={`${base}/${storeId}`}>{store.name}</Link> / <span>Perangkat</span>
      </nav>
      <StoreTabs slug={slug} storeId={storeId} active="kasir" />
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Servana Counter</p>
          <h1>Perangkat</h1>
          <p>Tablet dan mesin kasir di {store.name}. Perubahan sampai ke perangkat saat sinkron berikutnya.</p>
        </div>
      </header>

      {jobs.length > 0 && (
        <section id="bermasalah" className="studio-section" data-tone="warning" aria-labelledby="judul-bermasalah">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <AlertTriangle size={20} />
            </span>
            <div>
              <h2 id="judul-bermasalah">Cetakan bermasalah</h2>
              <p>Cetakan yang gagal atau belum pasti tercetak. Kasir bisa mencetak ulang dari Servana Counter.</p>
            </div>
          </header>
          <ul className="studio-job-list">
            {jobs.map((job) => (
              <li key={job.id} className="studio-job" data-status={job.status}>
                <div>
                  <strong>
                    {JOB_NAMES[job.kind] ?? job.kind} · {job.stationName}
                  </strong>
                  <span className="studio-device-meta">
                    {clock(job.createdAt, store.timezone)} · {job.attempts}× dicoba ·{" "}
                    {job.status === "uncertain" ? "mungkin sudah tercetak" : "gagal"}
                  </span>
                </div>
                {job.error && (
                  <p>
                    <strong>{job.error.title}</strong> {job.error.action}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {stats.total > 0 && <PrintStatsPanel stats={stats} />}

      <section id="perangkat" className="studio-section" aria-labelledby="judul-perangkat">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Tablet size={20} />
          </span>
          <div>
            <h2 id="judul-perangkat">Perangkat kasir</h2>
            <p>Perangkat dipasang di aplikasi oleh akun yang boleh mengelola perangkat. Perangkat yang dinonaktifkan langsung keluar.</p>
          </div>
        </header>
        {devices.length === 0 ? (
          <p className="studio-empty">Belum ada perangkat yang terpasang.</p>
        ) : (
          <ul className="studio-device-list">
            {devices.map((device) => (
              <DeviceCard key={device.id} slug={slug} device={device} now={now} canManage={canManage} />
            ))}
          </ul>
        )}
      </section>

      {canManage && (
        <section id="layar-antrean" className="studio-section" aria-labelledby="judul-layar-antrean">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <Monitor size={20} />
            </span>
            <div>
              <h2 id="judul-layar-antrean">Layar antrean</h2>
              <p>
                Layar di dinding yang menampilkan nomor buzzer atau kode pesanan. Tiap layar punya tautan sendiri yang hanya tampil sekali. Tanpa tautan itu, alamat
                layar tidak menampilkan apa-apa. Paling banyak {QUEUE_SCREENS_MAX} layar per toko.
              </p>
            </div>
          </header>
          {screens.length === 0 ? (
            <p className="studio-empty">Belum ada layar antrean.</p>
          ) : (
            <ul className="studio-device-list">
              {screens.map((screen) => (
                <li key={screen.id} className="studio-device" data-status="active">
                  <div className="studio-device-head">
                    <span className="studio-icon-tile" aria-hidden="true">
                      <Monitor size={20} />
                    </span>
                    <div>
                      <strong>{screen.name}</strong>
                      <span className="studio-device-meta">
                        {screen.lastSeenAt ? `terakhir aktif ${ago(screen.lastSeenAt, now)}` : "belum pernah dibuka"}
                      </span>
                    </div>
                  </div>
                  <div className="studio-device-actions">
                    <QueueScreenForm
                      action={rotateQueueScreenAction.bind(null, slug)}
                      submitLabel="Buat tautan baru"
                      variant="quiet"
                      confirm={`Tautan lama ${screen.name} langsung berhenti bekerja. Layarnya harus dibuka ulang dengan tautan baru. Lanjutkan?`}
                      aria-label={`Tautan baru untuk ${screen.name}`}
                    >
                      <input type="hidden" name="screenId" value={screen.id} />
                    </QueueScreenForm>
                    <QueueScreenForm
                      action={revokeQueueScreenAction.bind(null, slug)}
                      submitLabel="Cabut"
                      variant="quiet"
                      confirm={`${screen.name} langsung berhenti menampilkan antrean. Cabut layar ini?`}
                      aria-label={`Cabut ${screen.name}`}
                    >
                      <input type="hidden" name="screenId" value={screen.id} />
                    </QueueScreenForm>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {screens.length < QUEUE_SCREENS_MAX && (
            <details className="studio-add-sheet studio-add-inline" open={screens.length === 0}>
              <summary className="admin-button admin-button-quiet">
                <Plus size={16} aria-hidden="true" /> Tambah layar antrean
              </summary>
              <div className="admin-panel">
                <QueueScreenForm action={createQueueScreenAction.bind(null, slug)} submitLabel="Buat tautan layar" resetOnSave aria-label="Layar antrean baru">
                  <input type="hidden" name="storeId" value={storeId} />
                  <label>
                    Nama
                    <input name="name" maxLength={60} required placeholder="Layar dinding kasir" />
                  </label>
                </QueueScreenForm>
              </div>
            </details>
          )}
        </section>
      )}
    </>
  );
}
