/*
 * What a printer is for (ADR-024). A shop sets each printer for the customer receipt, the kitchen
 * tickets, or both at once; label printers are separate. Server routing, Counter and Servana Studio
 * all read roles through these helpers, so "both" behaves the same everywhere.
 */

export const PRINTER_ROLES = ["receipt", "kitchen", "receipt_kitchen", "label"] as const;
export type PrinterRole = (typeof PRINTER_ROLES)[number];

export const PRINTER_ROLE_LABELS: Record<PrinterRole, string> = {
  receipt: "Struk pelanggan",
  kitchen: "Tiket dapur",
  receipt_kitchen: "Struk pelanggan dan tiket dapur",
  label: "Label",
};

export function isPrinterRole(value: unknown): value is PrinterRole {
  return typeof value === "string" && (PRINTER_ROLES as readonly string[]).includes(value);
}

/** Customer receipts, bills, table QR codes and shift reports; the cash drawer hangs off these. */
export function printsReceipts(role: string): boolean {
  return role === "receipt" || role === "receipt_kitchen";
}

/** Kitchen and void tickets; only these printers take print routes. */
export function printsKitchen(role: string): boolean {
  return role === "kitchen" || role === "receipt_kitchen";
}

/** Whether a printer with this role can take a job of this type, e.g. when a cashier moves a job. */
export function canPrintJob(role: string, jobType: string): boolean {
  if (jobType === "kitchen_ticket" || jobType === "void_ticket") return printsKitchen(role);
  return printsReceipts(role);
}
