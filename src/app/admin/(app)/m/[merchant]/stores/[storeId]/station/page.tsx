import Link from "next/link";
import { notFound } from "next/navigation";
import { Eye, PackageX, Printer, Tablet } from "lucide-react";
import { StoreTabs } from "@/components/admin/StoreTabs";
import { AddStationForm, ConnectedDevices, RoutingResultView, StationList, ASSIGNMENT_NOTE, hasAssignments, type ConnectedDeviceView, type RoutingResult } from "@/components/admin/PrintStations";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { lateTickets, listConnectedDevices } from "@/server/counter/heartbeat";
import { getDb } from "@/server/db/client";
import { getMenuOverview } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { getStore } from "@/server/stores/config";
import { listStoreDevices } from "@/server/stores/devices";
import { dishesWithoutStation, listPrintStations, previewRouting } from "@/server/stores/print-stations";
import { removeStationAction, saveStationAction, stationRoutesAction } from "./actions";

export const metadata = { title: "Station cetak · Servana Studio" };

const UNASSIGNED_SHOWN = 50;

function ago(date: Date, now: Date): string {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "aktif baru saja";
  if (minutes < 60) return `aktif ${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `aktif ${hours} jam lalu`;
  return `aktif ${Math.round(hours / 24)} hari lalu`;
}

export default async function PrintStationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string; storeId: string }>;
  searchParams: Promise<{ cek?: string | string[] }>;
}) {
  const { merchant: slug, storeId } = await params;
  const { cek } = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const store = await getStore(db, actor, storeId);
  if (!store) notFound();
  const canManage = hasPermission(access, "device.manage");
  const now = new Date();
  const [stationRows, menu, devices, connected, unassigned, late] = await Promise.all([
    listPrintStations(db, access.merchantId, access.membershipId, storeId),
    getMenuOverview(db, access.merchantId),
    listStoreDevices(db, access.merchantId, access.membershipId, storeId),
    // getStore above already checked that the store is this merchant's and visible to this account.
    listConnectedDevices(db, access.merchantId, storeId, now),
    dishesWithoutStation(db, access.merchantId, access.membershipId, storeId),
    lateTickets(db, storeId, now),
  ]);
  const codeOf = new Map(devices.map((d) => [d.id, d.code]));
  const stationName = new Map(stationRows.map((s) => [s.id, s.name]));
  const stations = stationRows.map((s) => ({
    id: s.id,
    name: s.name,
    isCashier: s.isCashier,
    categoryIds: s.categoryIds,
    dishIds: s.dishIds,
    deviceCodes: s.deviceIds.map((id) => codeOf.get(id) ?? "").filter(Boolean),
  }));
  const storeAssigns = hasAssignments(stations);
  const categories = menu.categories
    .map((c) => ({ id: c.id, name: c.name, dishes: c.dishes.filter((d) => d.kind === "item").map((d) => ({ id: d.id, name: d.name })) }));
  const uncategorized = menu.uncategorized.map((d) => ({ id: d.id, name: d.name }));
  const previewable = [...categories.flatMap((c) => c.dishes.map((d) => ({ ...d, group: c.name }))), ...uncategorized.map((d) => ({ ...d, group: "Tanpa kategori" }))];

  const dishId = typeof cek === "string" ? cek : "";
  let result: RoutingResult | null = null;
  if (dishId) {
    const preview = await previewRouting(db, access.merchantId, access.membershipId, storeId, dishId);
    const dish = previewable.find((d) => d.id === dishId);
    result = preview
      ? {
          found: true,
          dishName: dish?.name ?? "Menu ini",
          unassigned: preview.unassigned,
          stations: preview.stations.map((s) => ({ name: s.name, deviceCodes: s.deviceIds.map((id) => codeOf.get(id) ?? "").filter(Boolean) })),
          stationsWithoutDevice: preview.stationsWithoutDevice,
        }
      : { found: false, dishName: "", unassigned: false, stations: [], stationsWithoutDevice: [] };
  }

  const heldBy = new Map(devices.map((d) => [d.id, d.stationIds.map((id) => stationName.get(id)).filter((n): n is string => Boolean(n))]));
  const connectedViews: ConnectedDeviceView[] = connected.devices.map((d) => ({
    id: d.id,
    code: d.code,
    name: d.name,
    connected: d.connected,
    seen: d.heartbeatAt ? ago(d.heartbeatAt, now) : "belum pernah melapor",
    appVersion: d.appVersion,
    stationNames: heldBy.get(d.id) ?? [],
    printers: d.printers,
  }));
  const base = `/admin/m/${slug}/stores`;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Cabang</Link> / <Link href={`${base}/${storeId}`}>{store.name}</Link> / <span>Station cetak</span>
      </nav>
      <StoreTabs slug={slug} storeId={storeId} active="station" />
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Servana Kasir</p>
          <h1>Station cetak</h1>
          <p>
            Station adalah tempat tiket dicetak di {store.name}, misalnya Kasir, Dapur panas, atau Bar. Tugaskan kategori atau item ke station, lalu pasang station ke
            perangkat di aplikasi Servana Kasir. {ASSIGNMENT_NOTE}
          </p>
        </div>
      </header>

      <section id="station" className="studio-section" aria-labelledby="judul-station">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Printer size={20} />
          </span>
          <div>
            <h2 id="judul-station">Station</h2>
            <p>
              Mulai dari fungsi, bukan printer: beri nama yang dikenal kasir, tugaskan kategorinya, lalu cek di pratinjau di bawah.
              {!storeAssigns ? " Selama belum ada penugasan, seluruh pesanan tercetak sebagai satu tiket biasa di station Kasir." : ""}
            </p>
          </div>
        </header>
        {stations.length === 0 ? (
          <p className="studio-empty">Belum ada station. Tambahkan station pertama di bawah.</p>
        ) : (
          <StationList
            storeId={storeId}
            stations={stations}
            categories={categories}
            uncategorized={uncategorized}
            canManage={canManage}
            actions={{ save: saveStationAction.bind(null, slug), remove: removeStationAction.bind(null, slug), routes: stationRoutesAction.bind(null, slug) }}
          />
        )}
        {canManage ? (
          <AddStationForm storeId={storeId} action={saveStationAction.bind(null, slug)} />
        ) : (
          <p className="studio-muted">Akun Anda hanya bisa melihat station. Mengubahnya butuh izin mengelola perangkat.</p>
        )}
      </section>

      <section id="pratinjau" className="studio-section" aria-labelledby="judul-pratinjau">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Eye size={20} />
          </span>
          <div>
            <h2 id="judul-pratinjau">Pratinjau routing</h2>
            <p>Pilih satu menu untuk melihat station dan perangkat tujuannya. Tidak mengubah apa pun: hanya membaca penugasan dan status perangkat.</p>
          </div>
        </header>
        {previewable.length === 0 ? (
          <p className="studio-empty">Belum ada menu. Tambahkan menu lebih dulu.</p>
        ) : (
          <form method="get" action={`${base}/${storeId}/station`} className="admin-form studio-routing-form" aria-label="Pratinjau routing">
            <label>
              Menu
              <select name="cek" defaultValue={dishId} required>
                <option value="" disabled>
                  Pilih menu
                </option>
                {[...new Set(previewable.map((d) => d.group))].map((group) => (
                  <optgroup key={group} label={group}>
                    {previewable
                      .filter((d) => d.group === group)
                      .map((d) => (
                        <option key={`${group}-${d.id}`} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <button type="submit" className="admin-button">
              Lihat tujuan cetak
            </button>
          </form>
        )}
        {result && (
          <div className="studio-routing-output" role="region" aria-label="Hasil pratinjau routing" aria-live="polite">
            <RoutingResultView result={result} storeAssigns={storeAssigns} />
          </div>
        )}
      </section>

      {unassigned.length > 0 && (
        <section id="tanpa-station" className="studio-section" data-tone="warning" aria-labelledby="judul-tanpa-station">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <PackageX size={20} />
            </span>
            <div>
              <h2 id="judul-tanpa-station">Item tanpa station ({unassigned.length.toLocaleString("id-ID")})</h2>
              <p>
                Item ini tidak hilang: tercetak di tiket terpisah «TANPA STATION» di station Kasir, dan pesanan tidak tertahan. Tugaskan kategorinya ke station supaya
                tercetak di tempat yang benar.
              </p>
            </div>
          </header>
          <ul className="studio-unassigned-list">
            {unassigned.slice(0, UNASSIGNED_SHOWN).map((d) => (
              <li key={d.id}>{d.name}</li>
            ))}
          </ul>
          {unassigned.length > UNASSIGNED_SHOWN && <p className="studio-muted">Dan {(unassigned.length - UNASSIGNED_SHOWN).toLocaleString("id-ID")} item lain.</p>}
        </section>
      )}

      <section id="terhubung" className="studio-section" aria-labelledby="judul-terhubung">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Tablet size={20} />
          </span>
          <div>
            <h2 id="judul-terhubung">Perangkat terhubung</h2>
            <p>
              Perangkat melapor tiap 30 detik; yang diam lebih dari 90 detik dianggap tidak terhubung. Laporan printer ikut dari perangkat. Menonaktifkan perangkat ada di{" "}
              <Link href={`${base}/${storeId}/devices`}>halaman Perangkat</Link>.
            </p>
          </div>
        </header>
        <ConnectedDevices
          devices={connectedViews}
          counts={{ connectedDevices: connected.connectedDevices, readyPrinters: connected.readyPrinters, problemPrinters: connected.problemPrinters, lateTickets: late.count }}
        />
      </section>
    </>
  );
}
