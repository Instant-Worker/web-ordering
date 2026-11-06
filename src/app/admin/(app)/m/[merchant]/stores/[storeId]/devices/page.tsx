import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AlertTriangle, ChefHat, Gauge, Plus, Printer, Monitor, Receipt, Tag, Tablet } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { CopyText } from "@/components/admin/CopyText";
import { PrinterForm } from "@/components/admin/PrinterForm";
import { QueueScreenForm } from "@/components/admin/QueueScreenForm";
import { StoreTabs } from "@/components/admin/StoreTabs";
import { printsKitchen } from "@/lib/printing/roles";
import { DRIVER_CONNECTIONS, PRINTER_DRIVERS, type PrinterDriver } from "@/lib/printing/bridge";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { printStats, PRINT_TARGET_CASHIER_RATE, PRINT_TARGET_MS, type PrintStats } from "@/server/printing/stats";
import { QUEUE_SCREENS_MAX, listQueueScreens, type QueueScreen } from "@/server/order/queue-screens";
import { getStore } from "@/server/stores/config";
import {
  CONNECTION_NAMES,
  DEVICE_CHANNELS,
  listOpenPrintJobs,
  listRouteChoices,
  listStoreDevices,
  listStorePrinters,
  type RouteCategory,
  type StoreDevice,
  type StorePrinter,
} from "@/server/stores/devices";
import { CHANNEL_NAMES } from "../../labels";
import {
  addDeviceAction,
  createQueueScreenAction,
  deviceChannelsAction,
  deviceEnabledAction,
  printerRoutesAction,
  removePrinterAction,
  repairDeviceAction,
  revokeQueueScreenAction,
  rotateQueueScreenAction,
  savePrinterAction,
} from "./actions";

export const metadata = { title: "Perangkat & printer · Servana Studio" };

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

const DRIVER_NAMES: Record<PrinterDriver, string> = {
  escpos: "ESC/POS umum",
  epson: "Epson",
  star: "Star Micronics",
  sunmi: "Sunmi (printer bawaan)",
  imin: "iMin (printer bawaan)",
};

const ROLE_NAMES: Record<StorePrinter["role"], string> = {
  receipt: "Struk kasir",
  kitchen: "Dapur",
  receipt_kitchen: "Struk kasir + dapur",
  label: "Label",
};
const ROLE_ICONS = { receipt: Receipt, kitchen: ChefHat, receipt_kitchen: Receipt, label: Tag } as const;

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
  if (device.status === "pending")
    return device.pairingCode ? { label: "Menunggu dipasang", tone: "warning" } : { label: "Kode kedaluwarsa", tone: "danger" };
  if (device.lastSeenAt && now.getTime() - device.lastSeenAt.getTime() < ONLINE_MS) return { label: "Online", tone: "success", live: true };
  return { label: "Offline", tone: "warning" };
}

/** Servana Counter runs at /counter on this same server; the tablet opens it in its browser or the Android app. */
async function counterAddress(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}/counter`;
}

function DeviceCard({
  slug,
  device,
  now,
  timeZone,
  canManage,
  counterUrl,
}: {
  slug: string;
  device: StoreDevice;
  now: Date;
  timeZone: string;
  canManage: boolean;
  counterUrl: string;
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

      {device.status === "pending" &&
        canManage &&
        (device.pairingCode ? (
          <div className="studio-device-code">
            <p>1. Di tablet kasir, buka aplikasi Servana Counter, atau buka alamat ini di browser tablet:</p>
            <CopyText value={counterUrl} label="Alamat Servana Counter" />
            <p>2. Masukkan kode pasang ini:</p>
            <output aria-label={`Kode pasang ${device.name}`}>{device.pairingCode}</output>
            {device.pairingExpiresAt && <small>Berlaku sekali, sampai {clock(device.pairingExpiresAt, timeZone)}.</small>}
            <p>
              3. Kasir lalu masuk dengan email dan password akunnya sendiri, supaya penjualan tercatat atas namanya. Belum punya akun?{" "}
              <Link href={`/admin/m/${slug}/staff`}>Undang kasir di Staf</Link> dengan peran Kasir, lalu kirim link undangannya.
            </p>
          </div>
        ) : (
          <p className="studio-notice" data-tone="warning">
            Kode pasang sudah kedaluwarsa. Buat kode baru untuk memasang perangkat ini.
          </p>
        ))}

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
          {device.status !== "disabled" && (
            <ActionForm
              action={repairDeviceAction.bind(null, slug)}
              announceSaved={false}
              confirm={
                device.status === "active" ? `${device.name} akan keluar dan harus dipasang ulang dengan kode baru. Lanjutkan?` : undefined
              }
              aria-label={`Kode baru untuk ${device.name}`}
            >
              <input type="hidden" name="deviceId" value={device.id} />
              <SubmitButton variant="quiet">{device.status === "active" ? "Ganti perangkat" : "Buat kode baru"}</SubmitButton>
            </ActionForm>
          )}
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

function RoutesForm({
  slug,
  storeId,
  printer,
  choices,
  canWrite,
}: {
  slug: string;
  storeId: string;
  printer: StorePrinter;
  choices: RouteCategory[];
  canWrite: boolean;
}) {
  const categories = new Set(printer.routes.categoryIds);
  const dishes = new Set(printer.routes.dishIds);
  const count = categories.size + dishes.size;
  return (
    <ActionForm
      action={printerRoutesAction.bind(null, slug)}
      className="admin-form studio-routes"
      aria-label={`Yang dicetak ${printer.name}`}
    >
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="printerId" value={printer.id} />
      <h4>Yang dicetak di sini</h4>
      <p className="studio-muted">
        {count === 0
          ? "Belum dipilih, jadi printer ini mencetak semua menu yang tidak punya printer dapur lain."
          : "Pilih kategori untuk semua menunya, atau buka kategori untuk memilih menu tertentu."}
      </p>
      {choices.length === 0 ? (
        <p className="studio-empty">Belum ada kategori menu.</p>
      ) : (
        <ul className="studio-route-list">
          {choices.map((category) => {
            const picked = category.dishes.filter((d) => dishes.has(d.id)).length;
            return (
              <li key={category.id}>
                <label className="studio-check-chip">
                  <input
                    type="checkbox"
                    name="categoryIds"
                    value={category.id}
                    defaultChecked={categories.has(category.id)}
                    disabled={!canWrite}
                  />
                  <span>{category.name}</span>
                </label>
                {category.dishes.length > 0 && (
                  <details className="studio-route-dishes" open={picked > 0}>
                    <summary>{picked > 0 ? `${picked} menu dipilih` : `Pilih menu (${category.dishes.length})`}</summary>
                    <div className="studio-chip-row">
                      {category.dishes.map((dish) => (
                        <label key={dish.id} className="studio-check-chip">
                          <input type="checkbox" name="dishIds" value={dish.id} defaultChecked={dishes.has(dish.id)} disabled={!canWrite} />
                          <span>{dish.name}</span>
                        </label>
                      ))}
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canWrite && <SubmitButton variant="quiet">Simpan rute</SubmitButton>}
    </ActionForm>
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
  const canWrite = hasPermission(access, "store.write");
  const canManage = hasPermission(access, "device.manage");
  const now = new Date();
  const [devices, printers, jobs, choices, stats, counterUrl, screens] = await Promise.all([
    listStoreDevices(db, access.merchantId, access.membershipId, storeId, now, { withPairingCodes: canManage }),
    listStorePrinters(db, access.merchantId, access.membershipId, storeId),
    listOpenPrintJobs(db, access.merchantId, access.membershipId, storeId),
    listRouteChoices(db, access.merchantId),
    // getStore above already checked that the store is this merchant's and visible to this account.
    printStats(db, storeId, new Date(now.getTime() - STATS_DAYS * 24 * 60 * 60 * 1000), now),
    counterAddress(),
    canManage ? listQueueScreens(db, access.merchantId, storeId) : Promise.resolve([] as QueueScreen[]),
  ]);
  const drivers = PRINTER_DRIVERS.map((driver) => ({
    value: driver,
    label: DRIVER_NAMES[driver],
    connections: DRIVER_CONNECTIONS[driver].map((c) => ({
      value: c,
      label: CONNECTION_NAMES[c],
    })),
  }));
  const deviceOptions = devices.map((d) => ({
    id: d.id,
    name: `${d.name} (${d.code})`,
    disabled: d.status === "disabled",
  }));
  const deviceName = new Map(devices.map((d) => [d.id, d.name]));
  const base = `/admin/m/${slug}/stores`;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Cabang</Link> / <Link href={`${base}/${storeId}`}>{store.name}</Link> / <span>Perangkat & printer</span>
      </nav>
      <StoreTabs slug={slug} storeId={storeId} active="kasir" />
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Servana Counter</p>
          <h1>Perangkat & printer</h1>
          <p>Tablet kasir, printer struk dan printer dapur di {store.name}. Perubahan sampai ke perangkat saat sinkron berikutnya.</p>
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
                    {JOB_NAMES[job.kind] ?? job.kind} · {job.printerName}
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
            <p>Setiap tablet atau mesin kasir dipasang sekali dengan kode. Perangkat yang dinonaktifkan langsung keluar.</p>
          </div>
        </header>
        {devices.length === 0 ? (
          <p className="studio-empty">Belum ada perangkat. Tambahkan tablet kasir pertama di bawah.</p>
        ) : (
          <ul className="studio-device-list">
            {devices.map((device) => (
              <DeviceCard key={device.id} slug={slug} device={device} now={now} timeZone={store.timezone} canManage={canManage} counterUrl={counterUrl} />
            ))}
          </ul>
        )}
        {canManage && (
          <details className="studio-add-sheet studio-add-inline" open={devices.length === 0}>
            <summary className="admin-button admin-button-quiet">
              <Plus size={16} aria-hidden="true" /> Tambah perangkat
            </summary>
            <div className="admin-panel">
              <ActionForm
                action={addDeviceAction.bind(null, slug)}
                className="admin-form studio-form-grid"
                resetOnSave
                aria-label="Perangkat baru"
              >
                <input type="hidden" name="storeId" value={storeId} />
                <label>
                  Nama
                  <input name="name" maxLength={60} required placeholder="Kasir depan" />
                </label>
                <label>
                  Kode
                  <input name="code" maxLength={20} required placeholder="KASIR-1" autoCapitalize="characters" spellCheck={false} />
                  <small>Nama singkat perangkat ini di laporan, misalnya KASIR-1. Huruf, angka atau tanda minus.</small>
                </label>
                <div className="studio-form-actions">
                  <SubmitButton>Buat kode pasang</SubmitButton>
                </div>
              </ActionForm>
            </div>
          </details>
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

      <section id="printer" className="studio-section" aria-labelledby="judul-printer">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Printer size={20} />
          </span>
          <div>
            <h2 id="judul-printer">Printer</h2>
            <p>Struk kasir, tiket dapur dan label. Printer dapur tanpa rute mencetak semua menu yang tidak punya printer lain.</p>
          </div>
        </header>
        {printers.length === 0 ? (
          <p className="studio-empty">Belum ada printer. Tanpa printer, pesanan tetap masuk ke layar kasir.</p>
        ) : (
          <ul className="studio-printer-list">
            {printers.map((printer) => {
              const Icon = ROLE_ICONS[printer.role];
              return (
                <li key={printer.id}>
                  <details className="studio-printer" data-active={printer.isActive}>
                    <summary>
                      <span className="studio-icon-tile" aria-hidden="true">
                        <Icon size={18} />
                      </span>
                      <span className="studio-printer-title">
                        <strong>{printer.name}</strong>
                        <span className="studio-device-meta">
                          {ROLE_NAMES[printer.role]} · {DRIVER_NAMES[printer.driver]} · {CONNECTION_NAMES[printer.connection]}
                          {printer.address ? ` ${printer.address}` : ""}
                          {printer.deviceId ? ` · lewat ${deviceName.get(printer.deviceId) ?? "perangkat lain"}` : ""}
                        </span>
                      </span>
                      {!printer.isActive && <span className="studio-chip">Nonaktif</span>}
                      {printsKitchen(printer.role) && printer.isActive && (
                        <span className="studio-chip">
                          {printer.routes.categoryIds.length + printer.routes.dishIds.length === 0
                            ? "Semua menu"
                            : `${printer.routes.categoryIds.length + printer.routes.dishIds.length} rute`}
                        </span>
                      )}
                    </summary>
                    <div className="studio-printer-body">
                      <PrinterForm
                        action={savePrinterAction.bind(null, slug)}
                        storeId={storeId}
                        printer={printer}
                        drivers={drivers}
                        devices={deviceOptions}
                        canWrite={canWrite}
                      />
                      {printsKitchen(printer.role) && (
                        <RoutesForm slug={slug} storeId={storeId} printer={printer} choices={choices} canWrite={canWrite} />
                      )}
                      {canWrite && (
                        <ActionForm
                          action={removePrinterAction.bind(null, slug)}
                          announceSaved={false}
                          confirm={`Hapus ${printer.name}? Printer yang pernah mencetak hanya dinonaktifkan agar riwayatnya tetap ada.`}
                          aria-label={`Hapus ${printer.name}`}
                        >
                          <input type="hidden" name="storeId" value={storeId} />
                          <input type="hidden" name="printerId" value={printer.id} />
                          <SubmitButton variant="danger">Hapus printer</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
        {canWrite && (
          <details className="studio-add-sheet studio-add-inline" open={printers.length === 0 && devices.length > 0}>
            <summary className="admin-button admin-button-quiet">
              <Plus size={16} aria-hidden="true" /> Tambah printer
            </summary>
            <div className="admin-panel">
              <PrinterForm
                action={savePrinterAction.bind(null, slug)}
                storeId={storeId}
                printer={null}
                drivers={drivers}
                devices={deviceOptions}
                canWrite
              />
            </div>
          </details>
        )}
      </section>
    </>
  );
}
