import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";
import type { PrinterState } from "@/server/counter/heartbeat";

/*
 * The pieces of Studio's «Station cetak» page (KSR-02, ADR-110). They take plain data and the bound
 * server actions, so the page stays a thin loader and a test can render them without a database.
 */

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export const ASSIGNMENT_NOTE = "Perubahan berlaku untuk pesanan berikutnya. Pesanan yang sudah dibuat dan cetak ulang tetap memakai station saat dibuat.";

export interface StationView {
  id: string;
  name: string;
  isCashier: boolean;
  categoryIds: string[];
  dishIds: string[];
  /** Codes of the active devices that print for this station. */
  deviceCodes: string[];
}

export interface MenuCategoryView {
  id: string;
  name: string;
  dishes: { id: string; name: string }[];
}

/** Whether any category or dish is assigned to a station. Until then nothing is «Tanpa station» (owner, 8 Nov 2026). */
/** The other stations that print this category, as "Kasir, Dapur 2"; empty when none does. */
export function alsoAt(stations: readonly Pick<StationView, "id" | "name" | "categoryIds">[], stationId: string, categoryId: string): string {
  return stations
    .filter((s) => s.id !== stationId && s.categoryIds.includes(categoryId))
    .map((s) => s.name)
    .join(", ");
}

export function hasAssignments(stations: readonly Pick<StationView, "categoryIds" | "dishIds">[]): boolean {
  return stations.some((s) => s.categoryIds.length > 0 || s.dishIds.length > 0);
}

const plural = (n: number, one: string) => `${n.toLocaleString("id-ID")} ${one}`;

function Chip({ tone, children }: { tone?: "success" | "warning" | "primary"; children: ReactNode }) {
  return (
    <span className="studio-chip" data-tone={tone}>
      {children}
    </span>
  );
}

export function StationList({
  storeId,
  stations,
  categories,
  uncategorized,
  canManage,
  actions,
}: {
  storeId: string;
  stations: StationView[];
  categories: MenuCategoryView[];
  uncategorized: { id: string; name: string }[];
  canManage: boolean;
  actions: { save: Action; remove: Action; routes: Action };
}) {
  const groups: MenuCategoryView[] = [...categories, ...(uncategorized.length ? [{ id: "tanpa-kategori", name: "Tanpa kategori", dishes: uncategorized }] : [])].filter(
    (g) => g.dishes.length > 0,
  );
  return (
    <ul className="studio-station-list">
      {stations.map((station) => (
        <li key={station.id} className="studio-station">
          <div className="studio-device-head">
            <div>
              <strong>{station.name}</strong>
              <span className="studio-device-meta">
                {station.categoryIds.length > 0 || station.dishIds.length > 0
                  ? `${plural(station.categoryIds.length, "kategori")} · ${plural(station.dishIds.length, "item")}`
                  : "Belum ada penugasan"}
              </span>
            </div>
            {station.isCashier && <Chip tone="primary">Struk dan tiket tanpa station</Chip>}
            {station.deviceCodes.length > 0 ? (
              <Chip tone="success">{plural(station.deviceCodes.length, "perangkat")}: {station.deviceCodes.join(", ")}</Chip>
            ) : (
              <Chip tone="warning">Belum ada perangkat</Chip>
            )}
          </div>
          {station.deviceCodes.length === 0 && (
            <p className="studio-muted">
              Tiket station ini menunggu sampai ada perangkat yang memegangnya. Pasang station ke perangkat di aplikasi Servana Kasir.
            </p>
          )}

          {canManage && (
            <>
              <ActionForm action={actions.routes} className="admin-form studio-station-routes" aria-label={`Penugasan ${station.name}`}>
                <input type="hidden" name="storeId" value={storeId} />
                <input type="hidden" name="stationId" value={station.id} />
                <fieldset className="studio-station-picks">
                  <legend>Kategori yang dicetak di {station.name}</legend>
                  {categories.length === 0 ? (
                    <p className="studio-muted">Belum ada kategori menu. Buat kategori di Menu lebih dulu.</p>
                  ) : (
                    <div className="studio-chip-row">
                      {categories.map((c) => (
                        <label key={c.id} className="studio-check-chip">
                          <input type="checkbox" name="categoryIds" value={c.id} defaultChecked={station.categoryIds.includes(c.id)} />
                          <span>{c.name}</span>
                          {/* Two stations may print one category on purpose; the other station is named so it is never a surprise (#1183). */}
                          {alsoAt(stations, station.id, c.id) ? <small className="studio-muted"> · juga di {alsoAt(stations, station.id, c.id)}</small> : null}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
                {groups.length > 0 && (
                  <details className="studio-station-items">
                    <summary>
                      Pengecualian per item{station.dishIds.length > 0 ? ` (${plural(station.dishIds.length, "dipilih")})` : ""}
                    </summary>
                    <p className="studio-muted">
                      Item yang dicentang tercetak di {station.name}, apa pun station kategorinya: penugasan per item menggantikan penugasan kategorinya. Item boleh dicentang di lebih dari satu station.
                    </p>
                    {groups.map((group) => (
                      <fieldset key={group.id} className="studio-station-picks">
                        <legend>{group.name}</legend>
                        <div className="studio-chip-row">
                          {group.dishes.map((d) => (
                            <label key={d.id} className="studio-check-chip">
                              <input type="checkbox" name="dishIds" value={d.id} defaultChecked={station.dishIds.includes(d.id)} />
                              <span>{d.name}</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                  </details>
                )}
                <p className="studio-muted">{ASSIGNMENT_NOTE}</p>
                <div className="studio-form-actions">
                  <SubmitButton>Simpan penugasan</SubmitButton>
                </div>
              </ActionForm>

              <div className="studio-device-actions">
                <ActionForm action={actions.save} className="studio-station-rename" aria-label={`Ganti nama ${station.name}`}>
                  <input type="hidden" name="storeId" value={storeId} />
                  <input type="hidden" name="stationId" value={station.id} />
                  <input name="name" defaultValue={station.name} maxLength={40} required aria-label={`Nama baru untuk ${station.name}`} />
                  <SubmitButton variant="quiet">Ganti nama</SubmitButton>
                </ActionForm>
                {!station.isCashier && (
                  <ActionForm
                    action={actions.remove}
                    announceSaved={false}
                    confirm={`Nonaktifkan ${station.name}? Penugasan dan perangkat yang memegangnya dilepas, dan item-nya tercetak di tiket «TANPA STATION» di station Kasir.`}
                    aria-label={`Nonaktifkan ${station.name}`}
                  >
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="stationId" value={station.id} />
                    <SubmitButton variant="danger">Nonaktifkan</SubmitButton>
                  </ActionForm>
                )}
              </div>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AddStationForm({ storeId, action }: { storeId: string; action: Action }) {
  return (
    <ActionForm action={action} className="admin-form studio-station-add" resetOnSave aria-label="Station baru">
      <input type="hidden" name="storeId" value={storeId} />
      <label>
        Nama station
        <input name="name" maxLength={40} required placeholder="Dapur panas" />
        <small className="admin-muted">Namai menurut fungsinya supaya kasir mengenalinya: Dapur panas, Dapur dingin, Bar, Pengambilan. Bukan «Printer 2».</small>
      </label>
      <SubmitButton>Tambah station</SubmitButton>
    </ActionForm>
  );
}

export interface RoutingResult {
  dishName: string;
  /** Null: the dish was not found. */
  found: boolean;
  unassigned: boolean;
  stations: { name: string; deviceCodes: string[] }[];
  stationsWithoutDevice: string[];
}

/** Where one item prints, as the order would route it now. */
export function RoutingResultView({ result, storeAssigns }: { result: RoutingResult; storeAssigns: boolean }) {
  if (!result.found) return <p className="admin-error">Menu tidak ditemukan. Pilih menu dari daftar.</p>;
  if (!storeAssigns) {
    return (
      <p>
        Cabang ini belum menugaskan apa pun ke station. <strong>{result.dishName}</strong> tercetak di satu tiket biasa bersama seluruh pesanan, di station Kasir.
      </p>
    );
  }
  return (
    <div className="studio-routing-result">
      {result.unassigned ? (
        <p>
          <strong>{result.dishName}</strong> belum masuk station mana pun. Item ini tercetak di tiket terpisah «TANPA STATION» di station Kasir, dan pesanan tidak
          tertahan. <a href="#station">Tugaskan sekarang</a>
        </p>
      ) : (
        <p>
          <strong>{result.dishName}</strong> tercetak di:
        </p>
      )}
      <ul>
        {result.stations.map((s) => (
          <li key={s.name}>
            <strong>{s.name}</strong>: {s.deviceCodes.length > 0 ? `perangkat ${s.deviceCodes.join(", ")}` : "belum ada perangkat"}
          </li>
        ))}
      </ul>
      {result.stationsWithoutDevice.length > 0 && (
        <p className="studio-routing-warning" role="note">
          <strong>Perhatian:</strong> {result.stationsWithoutDevice.join(", ")} belum dipegang perangkat mana pun, jadi tiketnya menunggu. Pasang station itu ke
          perangkat di aplikasi Servana Kasir.
        </p>
      )}
    </div>
  );
}

export interface ConnectedDeviceView {
  id: string;
  code: string;
  name: string;
  connected: boolean;
  /** Ready-made words, such as «aktif 2 menit lalu». */
  seen: string | null;
  appVersion: string | null;
  stationNames: string[];
  printers: { name: string; state: PrinterState; detail: string | null }[];
}

const PRINTER_WORDS: Record<PrinterState, string> = {
  ok: "Siap",
  offline: "Tidak terhubung",
  paper_out: "Kertas habis",
  error: "Error",
  unknown: "Belum diketahui",
};

export function ConnectedDevices({
  devices,
  counts,
}: {
  devices: ConnectedDeviceView[];
  counts: { connectedDevices: number; readyPrinters: number; problemPrinters: number; lateTickets?: number };
}) {
  if (devices.length === 0) {
    return <p className="studio-empty">Belum ada perangkat yang terpasang. Pasang perangkat di aplikasi Servana Kasir, lalu pilih station yang dicetaknya.</p>;
  }
  return (
    <>
      <p className="studio-connected-summary" role="status">
        {plural(counts.connectedDevices, "perangkat")} terhubung dari {plural(devices.length, "perangkat")} · {plural(counts.readyPrinters, "printer")} siap
        {counts.problemPrinters > 0 ? ` · ${plural(counts.problemPrinters, "printer")} bermasalah` : ""}
        {counts.lateTickets ? ` · ${plural(counts.lateTickets, "tiket")} terlambat lebih dari 10 menit` : ""}
      </p>
      <ul className="studio-device-list">
        {devices.map((d) => (
          <li key={d.id} className="studio-device" data-status={d.connected ? "active" : "disabled"}>
            <div className="studio-device-head">
              <div>
                <strong>
                  {d.name} {d.code}
                </strong>
                <span className="studio-device-meta">
                  ID <code>{d.id}</code>
                  {d.appVersion ? ` · versi ${d.appVersion}` : ""}
                  {d.seen ? ` · ${d.seen}` : ""}
                </span>
              </div>
              <Chip tone={d.connected ? "success" : "warning"}>{d.connected ? "Terhubung" : "Tidak terhubung"}</Chip>
            </div>
            <p>
              <strong>Station:</strong> {d.stationNames.length > 0 ? d.stationNames.join(", ") : "belum memegang station"}
            </p>
            {d.printers.length > 0 && (
              <ul className="studio-printer-status">
                {d.printers.map((p) => (
                  <li key={p.name}>
                    {p.name}: <Chip tone={p.state === "ok" ? "success" : "warning"}>{PRINTER_WORDS[p.state]}</Chip>
                    {p.detail ? ` ${p.detail}` : ""}
                    {!d.connected && <span className="studio-device-meta"> (laporan terakhir)</span>}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
