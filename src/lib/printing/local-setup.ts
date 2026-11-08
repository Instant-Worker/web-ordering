import {
  DRIVER_CONNECTIONS,
  isDriverConnection,
  PRINTER_DRIVERS,
  type PrinterConnection,
  type PrinterDriver,
} from "./bridge";

/*
 * What this device prints with (ADR-110, KSR-03). The server knows stations ("Kasir", "Dapur", "Bar") and
 * which devices hold them; it does not know printers. Which physical printer prints a station's job, the
 * paper, the copies, the drawer and whether it prints customer documents, kitchen tickets or both are the
 * device's own setting, kept here on the device (never sent to the server).
 *
 * A device may drive more than one printer: the built-in one and a LAN printer in the kitchen, say. A job
 * goes to the first printer that serves its station and its kind.
 */

/** Customer documents (receipt, bill, table QR, shift report) or kitchen paper (tickets, void, checker, sold-out note). */
export const PRINT_KINDS = ["customer", "kitchen"] as const;
export type PrintKind = (typeof PRINT_KINDS)[number];

export const PRINT_KIND_LABEL: Record<PrintKind, string> = {
  customer: "Struk dan dokumen pelanggan",
  kitchen: "Tiket dapur",
};

const CUSTOMER_JOBS = new Set(["receipt", "bill", "table_qr", "shift_report"]);

/** Which kind of paper a print job is, by the type the server gave it. */
export function printKindOf(jobType: string): PrintKind {
  return CUSTOMER_JOBS.has(jobType) ? "customer" : "kitchen";
}

/** What the shell needs to print on one printer. */
export interface LocalPrinter {
  driver: PrinterDriver;
  connection: PrinterConnection;
  /** MAC for Bluetooth, host:port for LAN, the USB device name; null for built-in printers. */
  address: string | null;
  paperWidthMm: 58 | 80;
  copies: number;
  /** The cash drawer hangs off this printer: it opens for a cash receipt from the Kasir station. */
  opensDrawer: boolean;
  /** Count a job whose bytes were all written as printed; plain ESC/POS printers cannot confirm. */
  acceptUnconfirmed: boolean;
}

export interface LocalPrinterConfig extends LocalPrinter {
  id: string;
  /** A name the cashier knows, e.g. "Bawaan" or "Printer dapur". */
  name: string;
  /** The stations this printer serves; null serves every station this device holds. */
  stationIds: string[] | null;
  kinds: PrintKind[];
}

export interface LocalPrintSetup {
  version: 1;
  printers: LocalPrinterConfig[];
}

export const SETUP_KEY = "servana.counter.print-setup";
export const MAX_PRINTERS = 6;

export const CONNECTION_NAME: Record<PrinterConnection, string> = {
  bluetooth: "Bluetooth",
  lan: "LAN/Wi-Fi",
  usb: "USB",
  sunmi_builtin: "Bawaan Sunmi",
  imin_builtin: "Bawaan iMin",
};

/**
 * The paper a Sunmi device most likely has, from its screen: the V2 is a phone-sized handheld with a 58 mm
 * printer, the T-series a 1280x800 terminal with 80 mm [A: from the models' data sheets, confirm on a real
 * T2]. Only a starting value; the person sets it when adding the printer.
 */
export function suggestPaperWidth(viewport: { width: number; height: number }): 58 | 80 {
  return Math.max(viewport.width, viewport.height) >= 1000 ? 80 : 58;
}

/** The built-in printer of a Sunmi or iMin device. */
export function builtinPrinter(paperWidthMm: 58 | 80 = 58, driver: "sunmi" | "imin" = "sunmi"): LocalPrinterConfig {
  return {
    id: "bawaan",
    name: "Bawaan",
    driver,
    connection: driver === "sunmi" ? "sunmi_builtin" : "imin_builtin",
    address: null,
    paperWidthMm,
    copies: 1,
    opensDrawer: true,
    acceptUnconfirmed: false,
    stationIds: null,
    kinds: [...PRINT_KINDS],
  };
}

/** What a device with nothing saved prints with: the Sunmi built-in printer for everything it holds. */
export function defaultSetup(paperWidthMm: 58 | 80 = 58): LocalPrintSetup {
  return { version: 1, printers: [builtinPrinter(paperWidthMm)] };
}

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const HOST_PORT = /^([^:]+)(?::([0-9]{1,5}))?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isHost(host: string): boolean {
  if (/^[\d.]+$/.test(host)) return IPV4.test(host) && host.split(".").every((part) => Number(part) <= 255);
  return host.length <= 253 && host.split(".").every((label) => LABEL.test(label));
}

/**
 * The same rules as `TcpTransport.parse` in the Android shell (tests/fixtures/lan-printer-addresses.json
 * is read by both): an IPv4 address with every part 0-255 or a host name of proper labels, and a port 1-65535.
 */
export function parseLanAddress(address: string): { host: string; port: number } | null {
  const trimmed = address.trim();
  if (!trimmed || trimmed.length > 100) return null;
  const parts = HOST_PORT.exec(trimmed);
  if (!parts || !isHost(parts[1])) return null;
  const port = parts[2] === undefined ? 9100 : Number(parts[2]);
  return port >= 1 && port <= 65535 ? { host: parts[1], port } : null;
}

export interface PrinterProblem {
  field: "name" | "connection" | "address" | "paperWidthMm" | "copies" | "kinds";
  message: string;
}

/** Everything wrong with a printer a person has set up, in words they can act on. Empty means it can be saved. */
export function checkPrinter(printer: LocalPrinterConfig): PrinterProblem[] {
  const problems: PrinterProblem[] = [];
  if (!printer.name.trim() || printer.name.trim().length > 40) problems.push({ field: "name", message: "Beri nama printer, paling banyak 40 huruf." });
  if (!isDriverConnection(printer.driver, printer.connection)) {
    problems.push({ field: "connection", message: `Printer ini tersambung lewat ${DRIVER_CONNECTIONS[printer.driver].map((c) => CONNECTION_NAME[c]).join(" atau ")}.` });
  } else if (printer.connection === "bluetooth") {
    if (!printer.address || !MAC.test(printer.address.trim().toUpperCase().replace(/-/g, ":"))) {
      problems.push({ field: "address", message: "Alamat Bluetooth seperti 00:11:22:AA:BB:CC. Pilih dari daftar printer yang ditemukan." });
    }
  } else if (printer.connection === "lan") {
    if (!printer.address || !parseLanAddress(printer.address)) problems.push({ field: "address", message: "Alamat printer LAN seperti 192.168.1.50:9100 (port boleh dikosongkan)." });
  } else if (printer.connection === "usb" && !printer.address?.trim()) {
    problems.push({ field: "address", message: "Pilih printer USB dari daftar yang ditemukan." });
  }
  if (printer.paperWidthMm !== 58 && printer.paperWidthMm !== 80) problems.push({ field: "paperWidthMm", message: "Lebar kertas 58 atau 80 mm." });
  if (!Number.isInteger(printer.copies) || printer.copies < 1 || printer.copies > 5) problems.push({ field: "copies", message: "Jumlah salinan 1 sampai 5." });
  if (!printer.kinds.length) problems.push({ field: "kinds", message: "Pilih yang dicetak printer ini: struk, tiket dapur, atau keduanya." });
  return problems;
}

/** The printer as it is stored: the address tidied the way the shell reads it. */
export function normalizePrinter(printer: LocalPrinterConfig): LocalPrinterConfig {
  const address = printer.address?.trim() || null;
  return {
    ...printer,
    name: printer.name.trim(),
    address: printer.connection === "bluetooth" && address ? address.toUpperCase().replace(/-/g, ":") : printer.connection === "sunmi_builtin" || printer.connection === "imin_builtin" ? null : address,
    kinds: PRINT_KINDS.filter((k) => printer.kinds.includes(k)),
    stationIds: printer.stationIds === null ? null : [...new Set(printer.stationIds)],
  };
}

/**
 * The printer for a job: the first one that serves the job's station and its kind. Null when none does;
 * the spooler then tells the cashier, instead of printing on a printer nobody chose or dropping the job.
 */
export function routePrinter(setup: LocalPrintSetup, job: { type: string; station: { id: string } | null }): LocalPrinterConfig | null {
  const kind = printKindOf(job.type);
  return (
    setup.printers.find((p) => p.kinds.includes(kind) && (p.stationIds === null || (job.station !== null && p.stationIds.includes(job.station.id)))) ?? null
  );
}

/** Station jobs this setup leaves without a printer, for a warning before the first ticket is lost on paper. */
export function uncoveredStations(setup: LocalPrintSetup, heldStationIds: readonly string[], kinds: readonly PrintKind[] = PRINT_KINDS): { stationId: string; kind: PrintKind }[] {
  const missing: { stationId: string; kind: PrintKind }[] = [];
  for (const stationId of heldStationIds) {
    for (const kind of kinds) {
      if (!setup.printers.some((p) => p.kinds.includes(kind) && (p.stationIds === null || p.stationIds.includes(stationId)))) missing.push({ stationId, kind });
    }
  }
  return missing;
}

function isPrinterConfig(value: unknown): value is LocalPrinterConfig {
  const p = value as Partial<LocalPrinterConfig> | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    PRINTER_DRIVERS.includes(p.driver as PrinterDriver) &&
    typeof p.connection === "string" &&
    (p.address === null || typeof p.address === "string") &&
    (p.paperWidthMm === 58 || p.paperWidthMm === 80) &&
    typeof p.copies === "number" &&
    typeof p.opensDrawer === "boolean" &&
    typeof p.acceptUnconfirmed === "boolean" &&
    (p.stationIds === null || (Array.isArray(p.stationIds) && p.stationIds.every((s) => typeof s === "string"))) &&
    Array.isArray(p.kinds) &&
    p.kinds.every((k) => PRINT_KINDS.includes(k as PrintKind))
  );
}

type SetupStorage = Pick<Storage, "getItem" | "setItem">;

/** The saved setup, or null when nothing valid is saved (the caller then uses `defaultSetup`). Never throws. */
export function readSetup(storage: SetupStorage | null): LocalPrintSetup | null {
  try {
    const parsed = JSON.parse(storage?.getItem(SETUP_KEY) ?? "null") as Partial<LocalPrintSetup> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.printers)) return null;
    const printers = parsed.printers.filter(isPrinterConfig).slice(0, MAX_PRINTERS);
    return { version: 1, printers };
  } catch {
    return null;
  }
}

/** Saves the setup. Returns false when the device cannot keep it (storage off), so the screen can say so. */
export function writeSetup(storage: SetupStorage | null, setup: LocalPrintSetup): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SETUP_KEY, JSON.stringify(setup));
    return true;
  } catch {
    return false;
  }
}

/** Forgets the setup, when the device is paired again (another store's stations mean nothing here). */
export function clearSetup(storage: Pick<Storage, "removeItem"> | null): void {
  try {
    storage?.removeItem(SETUP_KEY);
  } catch {
    // Nothing to forget.
  }
}

export function newPrinterId(newId: () => string): string {
  return `p-${newId().slice(0, 8)}`;
}
