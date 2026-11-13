"use client";

import { useState, type FormEvent } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { isDriverConnection, type DiscoveredPrinter, type PrinterConnection, type PrinterDriver } from "@/lib/printing/bridge";
import { printerError } from "@/lib/printing/errors";
import {
  CONNECTION_NAME,
  MAX_PRINTERS,
  PRINT_KINDS,
  PRINT_KIND_LABEL,
  checkPrinter,
  newPrinterId,
  suggestPaperWidth,
  uncoveredStations,
  type LocalPrinterConfig,
  type PrintKind,
} from "@/lib/printing/local-setup";
import { testPrint } from "@/lib/printing/test-print";
import { Select } from "@/components/ui/Select";
import { useCounter } from "./CounterProvider";
import { SELECT_CLASSES } from "./select-classes";
import { timeOf } from "./format";

/*
 * Stations and printers of this device (ADR-110, KSR-03). The station list is the server's: a manager
 * picks the stations this device prints for (`PUT device/stations`). The printers are the device's own and
 * stay on it: which printer prints which station, the paper, the copies, the drawer, and whether it prints
 * customer documents, kitchen tickets or both. Cashiers without `device.manage` see them and can print the
 * test sheet; they cannot change them.
 */

type Kind = "builtin" | "lan" | "bluetooth" | "usb";
type Maker = "escpos" | "epson" | "star";

const MAKER_NAME: Record<Maker, string> = { escpos: "ESC/POS umum (Xprinter, Rongta, Gprinter, dan sejenisnya)", epson: "Epson", star: "Star" };

interface Draft {
  id: string;
  name: string;
  kind: Kind;
  maker: Maker;
  address: string;
  paperWidthMm: 58 | 80;
  copies: number;
  opensDrawer: boolean;
  acceptUnconfirmed: boolean;
  allStations: boolean;
  stationIds: string[];
  kinds: PrintKind[];
}

function toDraft(printer: LocalPrinterConfig): Draft {
  const builtin = printer.connection === "sunmi_builtin" || printer.connection === "imin_builtin";
  return {
    id: printer.id,
    name: printer.name,
    kind: builtin ? "builtin" : (printer.connection as Kind),
    maker: printer.driver === "epson" || printer.driver === "star" ? printer.driver : "escpos",
    address: printer.address ?? "",
    paperWidthMm: printer.paperWidthMm,
    copies: printer.copies,
    opensDrawer: printer.opensDrawer,
    acceptUnconfirmed: printer.acceptUnconfirmed,
    allStations: printer.stationIds === null,
    stationIds: printer.stationIds ?? [],
    kinds: printer.kinds,
  };
}

function fromDraft(draft: Draft, builtin: PrinterDriver | null): LocalPrinterConfig {
  const driver: PrinterDriver = draft.kind === "builtin" ? (builtin === "imin" ? "imin" : "sunmi") : draft.maker;
  const connection: PrinterConnection = draft.kind === "builtin" ? (driver === "imin" ? "imin_builtin" : "sunmi_builtin") : draft.kind;
  return {
    id: draft.id,
    name: draft.name,
    driver,
    connection,
    address: draft.kind === "builtin" ? null : draft.address,
    paperWidthMm: draft.paperWidthMm,
    copies: draft.copies,
    opensDrawer: draft.opensDrawer,
    acceptUnconfirmed: draft.acceptUnconfirmed && driver === "escpos",
    stationIds: draft.allStations ? null : draft.stationIds,
    kinds: draft.kinds,
  };
}

function summary(printer: LocalPrinterConfig): string {
  const parts = [CONNECTION_NAME[printer.connection], printer.address ?? "", `${printer.paperWidthMm} mm`, `${printer.copies} salinan`, printer.opensDrawer ? "laci kas" : ""];
  return parts.filter(Boolean).join(" · ");
}

export function PrinterSetup({ onDone }: { onDone?: () => void }) {
  const { snapshot, client, attempt, refresh, notify, printSetup, savePrintSetup, bridge, hasShell } = useCounter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [found, setFound] = useState<DiscoveredPrinter[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [testResult, setTestResult] = useState<{ printer: string; text: string; tone: "success" | "error" } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [stationDraft, setStationDraft] = useState<string[] | null>(null);

  if (!snapshot) return null;
  const canManage = snapshot.cashier.permissions.includes("device.manage");
  const stations = snapshot.printStations.stations;
  const held = snapshot.printStations.heldStationIds;
  const heldStations = stations.filter((s) => held.includes(s.id));
  const stationName = (id: string) => stations.find((s) => s.id === id)?.name ?? "Station";
  const gaps = uncoveredStations(printSetup, held);
  const chosenStations = stationDraft ?? held;
  const tz = snapshot.store.timezone;

  async function saveStations() {
    if (!stationDraft) return;
    setBusy("stations");
    const done = await attempt(async () => {
      await client.send("PUT", "device/stations", { stationIds: stationDraft });
      await refresh();
      return true;
    });
    setBusy(null);
    if (done) {
      setStationDraft(null);
      notify("success", "Station perangkat ini disimpan.");
    }
  }

  function startAdd() {
    const kind: Kind = hasShell ? "builtin" : "lan";
    const next = toDraft({
      id: newPrinterId(client.newId),
      name: printSetup.printers.length ? "Printer baru" : "Printer kasir",
      driver: "sunmi",
      connection: "sunmi_builtin",
      address: null,
      paperWidthMm: suggestPaperWidth({ width: window.innerWidth, height: window.innerHeight }),
      copies: 1,
      opensDrawer: !printSetup.printers.some((p) => p.opensDrawer),
      acceptUnconfirmed: false,
      stationIds: null,
      kinds: [...PRINT_KINDS],
    });
    setDraft({ ...next, kind, address: "" });
    setAdding(true);
    setProblems([]);
    setFound(null);
  }

  function startEdit(printer: LocalPrinterConfig) {
    setDraft(toDraft(printer));
    setAdding(false);
    setProblems([]);
    setFound(null);
  }

  async function discover() {
    if (!draft || !bridge) return;
    setSearching(true);
    setFound(null);
    const driver: PrinterDriver = draft.maker;
    const connection = draft.kind as PrinterConnection;
    const list = isDriverConnection(driver, connection) ? await bridge.discoverPrinters({ driver, connection, timeoutMs: 8000 }).catch(() => []) : [];
    setFound(list);
    setSearching(false);
  }

  function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const printer = fromDraft(draft, null);
    const list = checkPrinter(printer);
    if (list.length) return setProblems(list.map((p) => p.message));
    const printers = adding ? [...printSetup.printers, printer] : printSetup.printers.map((p) => (p.id === printer.id ? printer : p));
    const kept = savePrintSetup({ version: 1, printers });
    notify(kept ? "success" : "info", kept ? "Printer disimpan di perangkat ini." : "Printer dipakai sampai aplikasi ditutup: perangkat ini tidak bisa menyimpannya.");
    setDraft(null);
  }

  function remove(printer: LocalPrinterConfig) {
    const kept = savePrintSetup({ version: 1, printers: printSetup.printers.filter((p) => p.id !== printer.id) });
    notify(kept ? "success" : "info", `${printer.name} dihapus dari perangkat ini.`);
  }

  async function test(printer: LocalPrinterConfig) {
    setBusy(printer.id);
    setTestResult(null);
    const names = printer.stationIds === null ? heldStations.map((s) => s.name) : printer.stationIds.map(stationName);
    const outcome = await testPrint(bridge, printer, { deviceCode: snapshot!.device.code, stations: names, printedAt: timeOf(new Date().toISOString(), tz) });
    setBusy(null);
    if (outcome.outcome === "printed") {
      setTestResult({ printer: printer.name, tone: "success", text: "Lembar uji tercetak. Cocokkan dengan panduan uji kesesuaian printer." });
    } else {
      const info = printerError(outcome.code);
      const unsure = outcome.outcome === "uncertain" ? " Printer mungkin sudah mencetak sebagian; lihat kertasnya." : "";
      setTestResult({ printer: printer.name, tone: "error", text: `${info.title}. ${info.action}${unsure}${outcome.detail ? ` (${outcome.detail})` : ""}` });
    }
  }

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  return (
    <section className="c-card c-stack" aria-labelledby="printer-setup">
      <h2 id="printer-setup">Printer di perangkat ini</h2>
      <p className="c-muted">
        Station dan printer diatur per perangkat. Tiap perangkat memilih sendiri printer untuk station yang dipegangnya; pengaturan printer tersimpan di perangkat ini saja.
      </p>

      <div className="c-stack" role="group" aria-labelledby="station-heading">
        <h3 id="station-heading">Station yang dicetak perangkat ini</h3>
        {stations.length === 0 ? (
          <p className="c-muted">Cabang ini belum punya station cetak. Station dibuat di Servana Studio.</p>
        ) : canManage ? (
          <>
            <ul className="c-checklist">
              {stations.map((st) => (
                <li key={st.id}>
                  <label className="c-switch">
                    <input type="checkbox" checked={chosenStations.includes(st.id)} onChange={() => setStationDraft(toggle(chosenStations, st.id))} />
                    <span>
                      {st.name}
                      <small className="c-muted">{st.isCashier ? "Struk, bill, dan tiket tanpa station" : "Tiket dapur"}</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {stationDraft ? (
              <div className="c-alert-actions">
                <button type="button" className="c-btn c-btn-primary" disabled={busy === "stations"} onClick={() => void saveStations()}>
                  {busy === "stations" ? <ServingSpinner /> : null}
                  Simpan station
                </button>
                <button type="button" className="c-btn c-btn-quiet" onClick={() => setStationDraft(null)}>
                  Batal
                </button>
              </div>
            ) : null}
            {held.length === 0 && !stationDraft ? <p className="c-muted">Perangkat ini belum memegang station, jadi belum ada yang tercetak di sini. Pilih station lalu simpan.</p> : null}
          </>
        ) : heldStations.length === 0 ? (
          <p className="c-muted">Perangkat ini belum memegang station. Minta manajer memasangkannya.</p>
        ) : (
          <ul className="c-rows">
            {heldStations.map((st) => (
              <li key={st.id} className="c-row c-row-flat">
                <span className="c-row-main">
                  <strong>{st.name}</strong>
                  <span>{st.isCashier ? "Struk, bill, dan tiket tanpa station" : "Tiket dapur"}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="c-stack" role="group" aria-labelledby="printer-heading">
        <h3 id="printer-heading">Printer</h3>
        {gaps.length > 0 ? (
          <p className="c-error" role="alert">
            Belum ada printer untuk: {gaps.map((g) => `${stationName(g.stationId)} (${g.kind === "kitchen" ? "tiket dapur" : "struk"})`).join(", ")}. Tiket untuk station itu tidak akan tercetak di perangkat ini.
          </p>
        ) : null}
        {printSetup.printers.length === 0 ? (
          <p className="c-muted">Perangkat ini belum punya printer. {canManage ? "Tambahkan printer di bawah." : "Minta manajer menambahkannya."}</p>
        ) : (
          <ul className="c-rows">
            {printSetup.printers.map((printer) => (
              <li key={printer.id} className="c-row c-row-flat">
                <span className="c-row-main">
                  <strong>{printer.name}</strong>
                  <span>{summary(printer)}</span>
                  <span>
                    {printer.stationIds === null ? "Semua station perangkat ini" : printer.stationIds.map(stationName).join(", ") || "Tanpa station"} · {printer.kinds.map((k) => PRINT_KIND_LABEL[k]).join(" dan ")}
                  </span>
                </span>
                <span className="c-alert-actions">
                  <button type="button" className="c-btn c-btn-ghost" disabled={busy === printer.id} onClick={() => void test(printer)} aria-label={`Cetak uji ${printer.name}`}>
                    {busy === printer.id ? <ServingSpinner /> : null}
                    Cetak uji
                  </button>
                  {canManage ? (
                    <>
                      <button type="button" className="c-btn c-btn-quiet" onClick={() => startEdit(printer)} aria-label={`Ubah ${printer.name}`}>
                        Ubah
                      </button>
                      <button type="button" className="c-btn c-btn-quiet" onClick={() => remove(printer)} aria-label={`Hapus ${printer.name}`}>
                        Hapus
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div aria-live="polite">
          {testResult ? (
            <p className={testResult.tone === "error" ? "c-error" : "c-ok-line"} role={testResult.tone === "error" ? "alert" : "status"}>
              {testResult.printer}: {testResult.text}
            </p>
          ) : null}
        </div>
        {canManage && !draft && printSetup.printers.length < MAX_PRINTERS ? (
          <button type="button" className="c-btn c-btn-ghost" onClick={startAdd}>
            Tambah printer
          </button>
        ) : null}
        {!canManage ? <p className="c-muted">Hanya akun dengan izin kelola perangkat (manajer atau pemilik) yang bisa mengubah printer.</p> : null}
      </div>

      {draft ? (
        <form className="c-stack c-gate-form" onSubmit={saveDraft} noValidate aria-label={adding ? "Tambah printer" : `Ubah ${draft.name}`}>
          <label className="c-field">
            <span>Nama printer</span>
            <input className="c-input" value={draft.name} onChange={(e) => set("name", e.target.value)} maxLength={40} />
          </label>
          <label className="c-field">
            <span>Sambungan</span>
            <Select
              {...SELECT_CLASSES}
              aria-label="Sambungan"
              value={draft.kind}
              onValueChange={(v) => {
                set("kind", v as Kind);
                setFound(null);
              }}
              options={[
                ...(hasShell ? [{ value: "builtin", label: "Printer bawaan (Sunmi atau iMin)" }] : []),
                { value: "lan", label: "LAN/Wi-Fi" },
                { value: "bluetooth", label: "Bluetooth" },
                { value: "usb", label: "USB" },
              ]}
            />
          </label>
          {draft.kind !== "builtin" ? (
            <>
              <label className="c-field">
                <span>Jenis printer</span>
                <Select
                  {...SELECT_CLASSES}
                  aria-label="Jenis printer"
                  value={draft.maker}
                  onValueChange={(v) => {
                    set("maker", v as Maker);
                    setFound(null);
                  }}
                  options={(Object.keys(MAKER_NAME) as Maker[]).map((m) => ({ value: m, label: MAKER_NAME[m] }))}
                />
              </label>
              <label className="c-field">
                <span>{draft.kind === "lan" ? "Alamat printer (IP atau nama, port boleh dikosongkan)" : "Alamat printer"}</span>
                <input
                  className="c-input"
                  value={draft.address}
                  onChange={(e) => set("address", e.target.value)}
                  inputMode={draft.kind === "lan" ? "url" : "text"}
                  placeholder={draft.kind === "lan" ? "192.168.1.50:9100" : draft.kind === "bluetooth" ? "00:11:22:AA:BB:CC" : ""}
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
              {hasShell ? (
                <div className="c-stack">
                  <button type="button" className="c-btn c-btn-ghost" disabled={searching} onClick={() => void discover()}>
                    {searching ? <ServingSpinner /> : null}
                    {searching ? "Mencari printer…" : "Cari printer"}
                  </button>
                  {found ? (
                    found.length ? (
                      <ul className="c-rows" aria-label="Printer yang ditemukan">
                        {found.map((f) => (
                          <li key={`${f.connection}-${f.address}`} className="c-row c-row-flat">
                            <span className="c-row-main">
                              <strong>{f.name}</strong>
                              <span>{f.address}</span>
                            </span>
                            <button type="button" className="c-btn c-btn-quiet" onClick={() => setDraft((d) => (d ? { ...d, address: f.address ?? "", name: d.name === "Printer baru" || d.name === "Printer kasir" ? f.name.slice(0, 40) : d.name } : d))}>
                              Pilih
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="c-muted">Tidak ada printer yang ditemukan. Nyalakan printer, dekatkan, lalu cari lagi, atau ketik alamatnya.</p>
                    )
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
          <fieldset className="c-stack">
            <legend>Lebar kertas</legend>
            {([58, 80] as const).map((w) => (
              <label key={w} className="c-switch">
                <input type="radio" name="paper" checked={draft.paperWidthMm === w} onChange={() => set("paperWidthMm", w)} />
                <span>{w} mm</span>
              </label>
            ))}
          </fieldset>
          <label className="c-field">
            <span>Jumlah salinan</span>
            <Select
              {...SELECT_CLASSES}
              aria-label="Jumlah salinan"
              value={String(draft.copies)}
              onValueChange={(v) => set("copies", Number(v))}
              options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))}
            />
          </label>
          <fieldset className="c-stack">
            <legend>Yang dicetak printer ini</legend>
            {PRINT_KINDS.map((k) => (
              <label key={k} className="c-switch">
                <input type="checkbox" checked={draft.kinds.includes(k)} onChange={() => set("kinds", toggle(draft.kinds, k))} />
                <span>{PRINT_KIND_LABEL[k]}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="c-stack">
            <legend>Station</legend>
            <label className="c-switch">
              <input type="checkbox" checked={draft.allStations} onChange={(e) => set("allStations", e.target.checked)} />
              <span>Semua station yang dipegang perangkat ini</span>
            </label>
            {!draft.allStations
              ? heldStations.map((st) => (
                  <label key={st.id} className="c-switch">
                    <input type="checkbox" checked={draft.stationIds.includes(st.id)} onChange={() => set("stationIds", toggle(draft.stationIds, st.id))} />
                    <span>{st.name}</span>
                  </label>
                ))
              : null}
            {!draft.allStations && heldStations.length === 0 ? <p className="c-muted">Perangkat ini belum memegang station. Pilih station di atas dulu.</p> : null}
          </fieldset>
          <label className="c-switch">
            <input type="checkbox" checked={draft.opensDrawer} onChange={(e) => set("opensDrawer", e.target.checked)} />
            <span>
              Laci kas tersambung ke printer ini
              <small className="c-muted">Laci terbuka untuk struk tunai di station Kasir.</small>
            </span>
          </label>
          {draft.kind !== "builtin" && draft.maker === "escpos" ? (
            <label className="c-switch">
              <input type="checkbox" checked={draft.acceptUnconfirmed} onChange={(e) => set("acceptUnconfirmed", e.target.checked)} />
              <span>
                Anggap tercetak begitu terkirim
                <small className="c-muted">Untuk printer yang tidak bisa memberi tahu cetakan selesai. Tanpa ini aplikasi bertanya apakah kertasnya keluar.</small>
              </span>
            </label>
          ) : null}
          {problems.length ? (
            <ul className="c-error" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          <div className="c-alert-actions">
            <button type="submit" className="c-btn c-btn-primary">
              Simpan printer
            </button>
            <button type="button" className="c-btn c-btn-quiet" onClick={() => setDraft(null)}>
              Batal
            </button>
          </div>
        </form>
      ) : null}

      {onDone ? (
        <button type="button" className="c-btn c-btn-primary c-btn-block c-btn-xl" onClick={onDone}>
          Selesai, mulai pakai
        </button>
      ) : null}
    </section>
  );
}
