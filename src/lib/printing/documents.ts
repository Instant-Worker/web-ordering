/*
 * The documents the Counter API stores in print_jobs.document (src/server/counter/printing.ts builds
 * them). They cross the network as JSON, so dates are ISO strings and money is integer rupiah.
 */

export interface StoreHeader {
  merchantName: string;
  storeName: string;
  address: string | null;
  phone: string | null;
  footer: string | null;
  /** From the merchant's brand (ADR-023): lines under the name, such as a tax number. */
  headerText?: string | null;
  /** Instagram handle without the @, printed above the footer. */
  instagram?: string | null;
  /** One-colour receipt logo, already sized for 58 mm paper. Receipts print it through their template. */
  logoUrl?: string | null;
  tagline?: string | null;
  tiktok?: string | null;
  /** As people dial it, e.g. 0812-3456-7890. */
  whatsapp?: string | null;
  website?: string | null;
}

export interface ReceiptItem {
  qty: number;
  name: string;
  unitPrice: number;
  lineTotal: number;
  note: string | null;
  options: ReceiptItem[];
}

export interface KitchenItem {
  /** For an option, per unit of the line above it. */
  qty: number;
  name: string;
  note: string | null;
  options: KitchenItem[];
}

export interface DocumentPayment {
  method: string;
  amount: number;
  tendered: number | null;
  change: number | null;
  referenceNo: string | null;
}

export interface DocumentCharge {
  name: string;
  amount: number;
  isInclusive: boolean;
}

export interface NamedAmount {
  name: string;
  amount: number;
}

/** A guest's answer to the order form (ADR-038), as saved on the order. */
export interface DocumentAnswer {
  label: string;
  value: string;
}

export interface ReceiptDocument extends StoreHeader {
  kind: "receipt";
  reprint: boolean;
  orderNo: string;
  queueNumber: string | null;
  /** The pager number (ADR-098); absent on receipts queued before it was printed. */
  buzzerNumber?: number | null;
  /** The print station's name, once stations exist (ADR-110); absent before. */
  stationName?: string | null;
  channel: string;
  tableCode: string | null;
  customerName: string | null;
  /** The store's order mode, such as "Room Service"; absent on receipts printed before modes existed. */
  modeName?: string | null;
  formAnswers?: DocumentAnswer[];
  cashier: string | null;
  placedAt: string | null;
  items: ReceiptItem[];
  subtotal: number;
  discounts: NamedAmount[];
  charges: DocumentCharge[];
  roundingAmount: number;
  grandTotal: number;
  payments: DocumentPayment[];
  paidTotal: number;
  outstanding: number;
  /** A cancelled order: its totals are what it was sold for, it now comes to Rp0. Absent otherwise and on older jobs. */
  cancelled?: boolean;
  /** Money given back on a cancelled order; `pending` still waits in Studio. */
  refunds?: { method: string; amount: number; pending: boolean }[];
  /**
   * The merchant's receipt template with its images (template.ts, ADR-026). Absent on receipts printed
   * before templates existed; those print with the default template.
   */
  template?: unknown;
}

export interface KitchenTicketDocument {
  kind: "kitchen_ticket";
  station: string;
  reprint: boolean;
  orderNo: string;
  queueNumber: string | null;
  /** The pager number to call the guest by (ADR-098); absent on tickets queued before it existed. */
  buzzerNumber?: number | null;
  channel: string;
  tableCode: string | null;
  customerName: string | null;
  /** Absent on tickets queued before order modes and forms existed (ADR-038). */
  modeName?: string | null;
  formAnswers?: DocumentAnswer[];
  placedAt: string | null;
  orderNote: string | null;
  items: KitchenItem[];
}

export interface VoidTicketDocument {
  kind: "void_ticket";
  /** Missing on void tickets queued before reprints were marked. */
  reprint?: boolean;
  orderNo: string;
  tableCode: string | null;
  reason: string;
  voidedBy: string;
  items: KitchenItem[];
}

/** The lines of a table order without prices, for runners to check what reached the table (#122). */
export interface TableCheckerDocument {
  kind: "table_checker";
  reprint: boolean;
  orderNo: string;
  queueNumber: string | null;
  tableCode: string;
  customerName: string | null;
  placedAt: string | null;
  orderNote: string | null;
  items: KitchenItem[];
}

/** A dish marked sold out, or available again, at one store (#122). */
export interface AvailabilityNoticeDocument {
  kind: "availability_notice";
  available: boolean;
  dishName: string;
  storeName: string;
  /** Channel names when the change covers only some of the store's channels; null for all of them. */
  channels: string[] | null;
  changedAt: string;
  changedBy: string | null;
  via: "counter" | "studio";
}

export interface BillDocument extends StoreHeader {
  kind: "bill";
  reprint: boolean;
  tableCode: string;
  guestCount: number | null;
  openedAt: string | null;
  orders: { orderNo: string; items: ReceiptItem[]; discounts: NamedAmount[]; charges: DocumentCharge[]; grandTotal: number }[];
  subtotal: number;
  discountTotal: number;
  chargeTotal: number;
  grandTotal: number;
  payments: DocumentPayment[];
  paidTotal: number;
  outstanding: number;
}

export interface TableQrDocument extends StoreHeader {
  kind: "table_qr";
  tableCode: string;
  area: string | null;
  url: string;
}

export interface ShiftReportDocument extends StoreHeader {
  kind: "shift_report";
  reprint: boolean;
  /** False when the store prints the cash count only (Studio, #122). Missing on older jobs: printed. */
  salesInfo?: boolean;
  shift: {
    businessDate: string | null;
    openedBy: { name: string | null };
    openedAt: string | null;
    closedAt: string | null;
    status: string;
    openingCash: number;
    cashSales: number;
    cashIn: number;
    cashOut: number;
    /** Cash given back from this drawer (#158); absent on jobs from before it. */
    cashRefunds?: number;
    expectedCash: number;
    countedCash: number | null;
    cashDifference: number | null;
    orderCount: number;
    cancelledOrderCount: number;
    salesTotal: number;
    discountTotal: number;
    /** Kotor, charges and rounding, so the paper adds up to bersih (#451); absent on jobs from before it. */
    grossSales?: number;
    chargeTotal?: number;
    roundingTotal?: number;
    /** `amount` is what the payments took; `refunded` what went back and `refundPending` what still waits (absent on older jobs). */
    payments: { name: string; count: number; amount: number; refunded?: number; refundPending?: number }[];
    /** Card payments per EDC machine (ADR-055). Missing on older jobs. */
    edcTerminals?: { bank: string | null; name: string | null; count: number; amount: number }[];
  };
}

export type PrintDocument =
  | ReceiptDocument
  | KitchenTicketDocument
  | VoidTicketDocument
  | BillDocument
  | TableQrDocument
  | ShiftReportDocument
  | TableCheckerDocument
  | AvailabilityNoticeDocument;

export const PRINT_DOCUMENT_KINDS: readonly PrintDocument["kind"][] = [
  "receipt",
  "kitchen_ticket",
  "void_ticket",
  "bill",
  "table_qr",
  "shift_report",
  "table_checker",
  "availability_notice",
];

export function isPrintDocument(value: unknown): value is PrintDocument {
  return (
    typeof value === "object" &&
    value !== null &&
    PRINT_DOCUMENT_KINDS.includes((value as { kind?: unknown }).kind as PrintDocument["kind"])
  );
}
