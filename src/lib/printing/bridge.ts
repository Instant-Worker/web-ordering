import type { PrintDocument } from "./documents";
import { isPrinterErrorCode, type PrinterErrorCode } from "./errors";
import { encodeEscPos, toBase64 } from "./escpos";
import { layoutDocument, type Block } from "./layout";

/*
 * The contract between the Counter web app and the Android shell that hosts it (ADR-022). The shell
 * injects `window.ServanaCounterNative`; the web app never talks to a printer SDK itself. Each driver
 * maps to one SDK in the shell:
 *
 *   escpos  raw ESC/POS over Bluetooth (SPP), LAN (TCP 9100) or USB: Xprinter, Rongta, Gprinter, Panda…
 *   sunmi   Sunmi built-in printer (com.sunmi:printerx), cash drawer on models that have one
 *   epson   Epson ePOS SDK for Android (Epos2) over LAN, Bluetooth or USB
 *   star    Star Micronics StarXpand SDK (stario10) over LAN, Bluetooth or USB
 *   imin    iMin built-in printer (IminPrinterLibrary)
 *
 * Every driver gets the ESC/POS bytes and the layout blocks. Drivers whose SDK takes raw ESC/POS send
 * the bytes; Star in StarPRNT mode builds its own commands from the blocks.
 */

export const PRINTER_DRIVERS = ["escpos", "sunmi", "epson", "star", "imin"] as const;
export type PrinterDriver = (typeof PRINTER_DRIVERS)[number];

export const PRINTER_CONNECTIONS = ["bluetooth", "lan", "usb", "sunmi_builtin", "imin_builtin"] as const;
export type PrinterConnection = (typeof PRINTER_CONNECTIONS)[number];

/** Which connections each driver can use; built-in connections belong to their own driver. */
export const DRIVER_CONNECTIONS: Record<PrinterDriver, readonly PrinterConnection[]> = {
  escpos: ["bluetooth", "lan", "usb"],
  sunmi: ["sunmi_builtin"],
  epson: ["lan", "bluetooth", "usb"],
  star: ["lan", "bluetooth", "usb"],
  imin: ["imin_builtin"],
};

export function isDriverConnection(driver: PrinterDriver, connection: string): connection is PrinterConnection {
  return (DRIVER_CONNECTIONS[driver] as readonly string[]).includes(connection);
}

export interface PrinterTarget {
  driver: PrinterDriver;
  connection: PrinterConnection;
  /** MAC for Bluetooth, host:port for LAN, the USB device name; null for built-in printers. */
  address: string | null;
  paperWidthMm: 58 | 80;
}

export interface NativePrintRequest extends PrinterTarget {
  copies: number;
  /** Base64 ESC/POS bytes for the whole job (one copy). */
  escpos: string;
  blocks: Block[];
  openDrawer: boolean;
  /**
   * The store counts a job whose bytes were all written and flushed as printed (ADR-027). Only sent as
   * true for plain ESC/POS printers without a completion signal; see COUNTER_PRINTING.md.
   */
  acceptUnconfirmed: boolean;
}

/**
 * What happened to one print, as the shell knows it. The shell reports `failed` only when it is sure
 * nothing reached the paper (it could not connect, or the printer refused the job before printing);
 * when data may have reached the printer without a confirmation it reports `uncertain`, and the job
 * waits for the cashier instead of printing again.
 */
export type NativePrintOutcome =
  | { outcome: "printed"; warnings: PrinterErrorCode[] }
  | { outcome: "failed"; code: PrinterErrorCode; detail: string }
  | { outcome: "uncertain"; code: PrinterErrorCode; detail: string };

export interface NativePrinterStatus {
  /** Ready to print now. */
  ready: boolean;
  /** Everything wrong or worth a warning, e.g. ["paper_near_end"] while still ready. */
  problems: PrinterErrorCode[];
  /** Why, in words the cashier can act on, e.g. the bad address and an example. Absent from older shells. */
  detail?: string;
}

export interface DiscoveredPrinter {
  driver: PrinterDriver;
  connection: PrinterConnection;
  address: string | null;
  name: string;
}

export interface NativeCapabilities {
  shellVersion: string;
  drivers: PrinterDriver[];
  connections: PrinterConnection[];
  /** A built-in printer was found on this device (Sunmi, iMin). */
  builtin: PrinterDriver | null;
}

/** What the Android shell exposes on window.ServanaCounterNative. All methods resolve; none throw. */
export interface ServanaCounterNative {
  capabilities(): Promise<NativeCapabilities>;
  discoverPrinters(input: { driver: PrinterDriver; connection: PrinterConnection; timeoutMs: number }): Promise<DiscoveredPrinter[]>;
  /** Prints every copy of one job and resolves once the printer confirmed it, or with why not. */
  print(request: NativePrintRequest): Promise<NativePrintOutcome>;
  /** Asks the printer for its state without printing. */
  status(target: PrinterTarget): Promise<NativePrinterStatus>;
  openDrawer(target: PrinterTarget): Promise<NativePrintOutcome>;
  /** Encrypted key-value storage (Android Keystore) for the device token and the offline queue key. */
  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string | null): Promise<void>;
  /**
   * Optional, from shell builds with native crash reporting: the paired device's id, or null once the
   * app is not paired, so native crashes carry the same device_id as the web app's errors.
   */
  setDeviceId?(id: string | null): Promise<void> | void;
  /**
   * Optional (KSR-08), shells for a T-series till: opens the customer display, `/counter/display`, in a
   * WebView on the second screen. Resolves false when the device has no second screen.
   */
  showCustomerDisplay?(): Promise<boolean>;
  hideCustomerDisplay?(): Promise<void> | void;
  /** Optional: the display state as JSON, for a shell that cannot share BroadcastChannel between its WebViews. */
  updateCustomerDisplay?(json: string): Promise<void> | void;
}

declare global {
  interface Window {
    ServanaCounterNative?: ServanaCounterNative;
  }
}

/** Tells the shell which device it runs as, when the shell supports it. Never throws. */
export async function tagNativeDevice(bridge: ServanaCounterNative | null, id: string | null): Promise<void> {
  if (typeof bridge?.setDeviceId !== "function") return;
  try {
    await bridge.setDeviceId(id);
  } catch {
    // Crash reports only lose the tag; nothing else depends on it.
  }
}

export function nativeBridge(): ServanaCounterNative | null {
  return typeof window === "undefined" ? null : (window.ServanaCounterNative ?? null);
}

/** Builds the request the shell prints: layout for the paper width, then ESC/POS bytes. */
export function buildPrintRequest(
  document: PrintDocument,
  target: PrinterTarget,
  opts: { copies: number; timeZone: string; openDrawer?: boolean; acceptUnconfirmed?: boolean },
): NativePrintRequest {
  return buildBlocksRequest(layoutDocument(document, { paperWidthMm: target.paperWidthMm, timeZone: opts.timeZone }), target, opts);
}

/** The same for blocks laid out already (the printer conformance sheet). */
export function buildBlocksRequest(
  blocks: Block[],
  target: PrinterTarget,
  opts: { copies: number; openDrawer?: boolean; acceptUnconfirmed?: boolean },
): NativePrintRequest {
  const openDrawer = Boolean(opts.openDrawer);
  return {
    ...target,
    copies: Math.min(Math.max(Math.trunc(opts.copies), 1), 5),
    blocks,
    escpos: toBase64(encodeEscPos(blocks, { paperWidthMm: target.paperWidthMm, openDrawer })),
    openDrawer,
    acceptUnconfirmed: Boolean(opts.acceptUnconfirmed),
  };
}

/**
 * The first print of a paid-for document with a cash payment opens the drawer: a receipt, or a table
 * bill printed after its payment (the bill is the table's receipt).
 */
export function opensDrawer(document: PrintDocument, cashMethodNames: readonly string[]): boolean {
  if (document.kind !== "receipt" && document.kind !== "bill") return false;
  if (document.reprint) return false;
  if (document.kind === "bill" && document.outstanding > 0) return false;
  return document.payments.some((p) => cashMethodNames.includes(p.method));
}

/**
 * Prints through the shell. A bridge that throws or answers something unreadable after being handed
 * the job counts as uncertain: the data may have reached the printer.
 */
export async function printThroughShell(bridge: ServanaCounterNative | null, request: NativePrintRequest): Promise<NativePrintOutcome> {
  if (!bridge) return { outcome: "failed", code: "unsupported", detail: "Tidak berjalan di aplikasi Servana Counter." };
  try {
    const result = await bridge.print(request);
    if (result?.outcome === "printed") return { outcome: "printed", warnings: (result.warnings ?? []).filter(isPrinterErrorCode) };
    if (result?.outcome === "failed" || result?.outcome === "uncertain") {
      return { outcome: result.outcome, code: isPrinterErrorCode(result.code) ? result.code : "unknown", detail: String(result.detail ?? "") };
    }
    return { outcome: "uncertain", code: "bad_response", detail: "Jawaban aplikasi tidak dikenali." };
  } catch (error) {
    return { outcome: "uncertain", code: "unknown", detail: error instanceof Error ? error.message : String(error) };
  }
}
