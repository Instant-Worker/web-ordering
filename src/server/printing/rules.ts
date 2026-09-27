import { DRIVER_CONNECTIONS, isDriverConnection, type PrinterConnection, type PrinterDriver } from "@/lib/printing/bridge";
import { printsKitchen, printsReceipts, type PrinterRole } from "@/lib/printing/roles";

/**
 * The rules for a printer row, shared by Servana Studio and Servana Counter so both store identical rows.
 * Pure: callers turn a PrinterRuleError into their own error shape, keeping the message and the field.
 */

export class PrinterRuleError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "PrinterRuleError";
  }
}

export type { PrinterRole };

export const CONNECTION_NAMES: Record<PrinterConnection, string> = {
  bluetooth: "Bluetooth",
  lan: "LAN/Wi-Fi",
  usb: "USB",
  sunmi_builtin: "printer bawaan Sunmi",
  imin_builtin: "printer bawaan iMin",
};

export interface PrinterRuleInput {
  role: PrinterRole;
  driver: PrinterDriver;
  connection: string;
  address: string | null | undefined;
  paperWidthMm: number;
  copies: number;
  opensDrawer: boolean;
  /** Whether the printer is tied to one device of the store. */
  onDevice: boolean;
}

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const HOST_PORT = /^([^:]+)(?::([0-9]{1,5}))?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** An IPv4 address with every part 0-255, or a host name made of proper labels (no empty or dashed ends). */
function isHost(host: string): boolean {
  if (/^[\d.]+$/.test(host)) return IPV4.test(host) && host.split(".").every((part) => Number(part) <= 255);
  return host.length <= 253 && host.split(".").every((label) => LABEL.test(label));
}

/** Checks a printer and returns its connection and address as they are stored. */
export function checkPrinter(input: PrinterRuleInput): { connection: PrinterConnection; address: string | null } {
  const { driver, connection } = input;
  if (!isDriverConnection(driver, connection)) {
    throw new PrinterRuleError(`Printer ini tersambung lewat ${DRIVER_CONNECTIONS[driver].map((c) => CONNECTION_NAMES[c]).join(" atau ")}.`, "connection");
  }
  let address = input.address?.trim() || null;
  if (connection === "bluetooth") {
    address = address?.toUpperCase().replace(/-/g, ":") ?? null;
    if (!address || !MAC.test(address)) throw new PrinterRuleError("Alamat Bluetooth seperti 00:11:22:AA:BB:CC.", "address");
  } else if (connection === "lan") {
    const parts = address ? HOST_PORT.exec(address) : null;
    if (!parts || !isHost(parts[1])) throw new PrinterRuleError("Alamat printer LAN seperti 192.168.1.50:9100.", "address");
    const port = Number(parts[2] ?? 9100);
    if (port < 1 || port > 65535) throw new PrinterRuleError("Port printer harus antara 1 dan 65535.", "address");
  } else if (connection !== "usb") {
    address = null;
  }
  if (address && address.length > 100) throw new PrinterRuleError("Alamat printer terlalu panjang.", "address");
  if (input.paperWidthMm !== 58 && input.paperWidthMm !== 80) throw new PrinterRuleError("Lebar kertas 58 atau 80 mm.", "paperWidthMm");
  if (!Number.isInteger(input.copies) || input.copies < 1 || input.copies > 5) throw new PrinterRuleError("Jumlah salinan 1 sampai 5.", "copies");
  if (input.opensDrawer && !printsReceipts(input.role)) throw new PrinterRuleError("Laci kas hanya tersambung ke printer struk.", "opensDrawer");
  if (connection !== "lan" && !input.onDevice) {
    throw new PrinterRuleError("Printer Bluetooth, USB dan bawaan dipakai lewat satu perangkat kasir. Pilih perangkatnya.", "deviceId");
  }
  return { connection, address };
}

/** Only printers that print kitchen tickets have routes; a printer that stops printing them loses them. */
export function keepsRoutes(role: string): boolean {
  return printsKitchen(role);
}

/** Routes are set on printers that print kitchen tickets only. */
export function requireRoutable(role: string): void {
  if (!keepsRoutes(role)) throw new PrinterRuleError("Rute hanya untuk printer dapur.", "printerId");
}

/** Checks a kitchen printer's routes and returns them without duplicates. */
export function checkRoutes(categoryIds: string[], dishIds: string[]): { categoryIds: string[]; dishIds: string[] } {
  const categories = [...new Set(categoryIds)];
  const dishes = [...new Set(dishIds)];
  if (categories.length > 200 || dishes.length > 500) throw new PrinterRuleError("Terlalu banyak rute untuk satu printer.", "categoryIds");
  return { categoryIds: categories, dishIds: dishes };
}
