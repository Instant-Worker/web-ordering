import type { ChargeRuleInput, TotalRounding } from "@/server/pricing/order-pricing";

/*
 * What the Counter app reads from /api/counter/v1 (docs/COUNTER_API.md). Only the fields the screens
 * use are typed; the server sends more.
 */

export type Channel = "dine_in" | "takeaway";

interface SnapshotOption {
  id: string;
  dishId: string;
  name: string;
  isDefault: boolean;
  maxQty: number;
  priceDelta: Partial<Record<Channel, number>>;
}

export interface SnapshotGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number | null;
  options: SnapshotOption[];
}

export interface SnapshotDish {
  id: string;
  name: string;
  kind: string;
  sku: string | null;
  taxCategoryId: string | null;
  imageUrl: string | null;
  trackStock: boolean;
  qtyOnHand: string | number | null;
  soldOut: boolean;
  price: Partial<Record<Channel, number | null>>;
  available: Partial<Record<Channel, boolean>>;
  groups: SnapshotGroup[];
  /** The cashier types the price within this range when adding the dish; null for a fixed price. */
  openPrice?: { min: number; max: number } | null;
  /** Button colour in the menu grid (#rrggbb), or null for the default. */
  buttonColor?: string | null;
}

export interface SnapshotTable {
  id: string;
  code: string;
  area: string | null;
  capacity: number | null;
  session?: TableSessionSummary | null;
  /** Open orders on the table outside a bill (a guest's QR order paid per order or at the counter). */
  openOrders?: { id: string; orderNo: string; grandTotal: number; businessDate?: string; today?: string }[];
}

interface TableSessionSummary {
  id: string;
  status: string;
  guestCount: number | null;
  openedAt: string;
  grandTotal: number;
  orderCount?: number;
}

/** A print station of the store (ADR-110) with the categories and dishes assigned to it. */
interface CounterPrintStation {
  id: string;
  name: string;
  /** Kasir: customer receipts, bills, table QR, shift reports and the "TANPA STATION" slip. */
  isCashier: boolean;
  categoryIds: string[];
  dishIds: string[];
}

export interface PaymentMethod {
  code: string;
  name: string;
  type: "cash" | "card_present";
  needsReference: boolean;
  /** Range set in Studio for one payment; the payment that clears the bill may go below the minimum. */
  minAmount?: number | null;
  maxAmount?: number | null;
}

interface Cashier {
  membershipId: string;
  name: string;
  role: string;
  permissions: string[];
}

export interface ShiftSummary {
  id: string;
  /** On the answer to closing it: orders left open whose member voucher went back to the guest (#607). */
  releasedVoucherHolds?: number;
  status: string;
  openedAt: string;
  openingCash: number;
  expectedCash: number;
  countedCash: number | null;
  cashDifference: number | null;
  orderCount: number;
  cancelledOrderCount?: number;
  salesTotal: number;
  /**
   * What makes up `salesTotal`: kotor − diskon + pajak & biaya + pembulatan = bersih, as on the day
   * close (#451). Absent on older servers.
   */
  grossSales?: number;
  discountTotal?: number;
  chargeTotal?: number;
  roundingTotal?: number;
  cashIn: number;
  cashOut: number;
  /** Cash given back from this drawer for a void or cancel after payment (#158). */
  cashRefunds?: number;
  cashSales: number;
  /**
   * `type` (cash, card_present, qris, …) is absent on older servers. `amount` is what the payments took;
   * `refunded` what went back on them since and `refundPending` what still waits in Studio (absent from
   * older servers).
   */
  payments: { method: string; name: string; type?: string; count: number; amount: number; refunded?: number; refundPending?: number }[];
  /** Card payments per EDC machine (ADR-055); `terminalId` null is card payments without one. Absent on older servers. */
  edcTerminals?: EdcTerminalTotal[];
  /** Payments this shift took for orders that count in another shift (#154). Absent on older servers. */
  otherShiftPayments?: { count: number; amount: number };
}

interface EdcTerminalTotal {
  terminalId: string | null;
  bank: string | null;
  name: string | null;
  count: number;
  amount: number;
}

/** A store's EDC machine the cashier picks for a card payment (ADR-055). */
interface EdcTerminal {
  id: string;
  bank: string;
  name: string;
}

export interface Snapshot {
  unchanged: boolean;
  cursor: string;
  cashier: Cashier;
  shift: ShiftSummary | null;
  tables: SnapshotTable[];
  /** Today is a closure date in Studio: guests cannot order, the till still sells (#368). Absent on older servers. */
  closedToday?: boolean;
  store: { id: string; code: string; name: string; timezone: string; merchant: { id: string; name: string; slug: string } };
  device: { id: string; code: string; name: string };
  channels: Channel[];
  menu: {
    categories: { id: string; name: string; dishIds: string[] }[];
    dishes: SnapshotDish[];
    /** How many of one dish an order may hold, across its lines ("Jumlah maksimal per item" in Studio). Missing from snapshots saved before #272. */
    maxQtyPerItem?: number;
  };
  pricing: Partial<Record<Channel, { rules: ChargeRuleInput[]; rounding: TotalRounding }>>;
  paymentMethods: PaymentMethod[];
  /** Absent on older servers and in snapshots saved before ADR-055. */
  edcTerminals?: EdcTerminal[];
  /** Whether the counter can show a QRIS through the merchant's gateway (#154). Absent on older servers. */
  counterQris?: {
    available: boolean;
    /** The store's range for one QRIS payment (Studio), as for `paymentMethods`. Absent on older servers. */
    minAmount?: number | null;
    maxAmount?: number | null;
  };
  /** Whether "Kirim struk ke WA" can send now (#402): WhatsApp connected and a public link. Absent on older servers. */
  whatsappReceipt?: { available: boolean };
  /** "Pelanggan" on the pay sheet (#403): points programme on; `codeAvailable` when a WhatsApp code can be sent. Absent on older servers. */
  memberLookup?: { available: boolean; codeAvailable: boolean; mode?: "points" | "stamps" };
  /**
   * The stations, what is assigned to them, and the ones this device prints for. A dish with assignments of
   * its own goes to those stations only; otherwise to the stations of its categories; neither: "TANPA STATION".
   */
  printStations: { stations: CounterPrintStation[]; heldStationIds: string[] };
  /** The merchant's brand from Servana Studio, once it sends one; read with readBrand. */
  brand?: unknown;
  /** Store settings from Servana Studio; only the parts the app reads are typed. */
  config?: {
    printing?: { takeawayReceipt: boolean; shiftSalesInfo: boolean; tableChecker: boolean; soldOutNotice: boolean };
    /** The same maximum per dish as `menu.maxQtyPerItem`, from the store's config. Missing from snapshots saved before #320. */
    maxQtyPerItem?: number;
    /** The store takes item notes (the store's own setting over the merchant's, #397). Missing on older servers: shown. */
    allowItemNotes?: boolean;
  };
}

export interface OrderView {
  id: string;
  orderNo: string;
  /** A test order from Studio's "Coba" (ADR-058): shown as UJI, never paid, can be deleted. */
  isTest?: boolean;
  queueNumber: string | null;
  /** The pager number the guest typed at checkout (ADR-098); absent on older servers. */
  buzzerNumber?: number | null;
  channel: Channel;
  /** Where it came from: `console`, `qr_table`, `web`, `kiosk`… */
  source?: string;
  /** Some item went on the "TANPA STATION" slip (ADR-110); the card carries a small mark. Absent on older servers. */
  noStation?: boolean;
  cancelReason?: string | null;
  status: string;
  paymentStatus: string;
  table: { id: string; code: string } | null;
  tableSessionId: string | null;
  /** The order's business day and the store's current one, as YYYY-MM-DD (#227). */
  businessDate?: string;
  today?: string;
  customerName: string | null;
  /** The number on the order, masked (#606); absent on older servers. */
  customerPhoneMasked?: string | null;
  /** The store's order mode the guest used, such as "Room Service" (ADR-038). */
  modeName?: string | null;
  /** The guest's answers to the order form, as saved on the order. */
  formAnswers?: { label: string; value: string }[];
  subtotal: number;
  discountTotal: number;
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  paidTotal: number;
  outstanding: number;
  placedAt: string | null;
  /** Pickup time of a scheduled takeaway order; null = as soon as ready. */
  scheduledAt?: string | null;
  /** When its kitchen ticket and POS push go, while they still wait. */
  kitchenHeldUntil?: string | null;
  /** A guest order paid at the counter, still waiting for its payment before the kitchen gets it (#442). */
  kitchenAwaitsPayment?: boolean;
  /** Rp0 with nothing ever taken: tagged "Tidak perlu bayar" (#534). Absent from older servers. */
  nothingDue?: boolean;
  /** While it waits: dishes the store's stock no longer covers; a warning before payment, never a block (#442). */
  stockShort?: string[];
  items: OrderItemView[];
  /** The server's time when it answered, for counting `pinFree.until` down (#363). */
  serverNow?: string;
  charges: { type: string; name: string; amount: number; isInclusive: boolean }[];
  /** `manual`: typed in at the till, so it can be removed again (#413); promos and vouchers are not. */
  /** `memberVoucher`: a member's voucher used at the till (#403), removable before any payment. */
  discounts: { id: string; name: string; amount: number; reason: string | null; manual?: boolean; memberVoucher?: boolean }[];
  /** The order's payments, and its bill's when it is on one; `kept` is what each holds after refunds. */
  payments: { id: string; method: string; amount: number; tendered: number | null; change: number | null; referenceNo: string | null; status: string; kept?: number; orderId?: string | null }[];
  /** What the payments keep, and what the order (or its bill) owes: a void gives back the difference. */
  keptTotal?: number;
  owedTotal?: number;
  /** Money given back (#158): cash at once ("succeeded"), EDC and QRIS waiting in Studio ("pending"). */
  refunds?: RefundEntry[];
  refundTotal?: number;
}

export interface RefundEntry {
  id: string;
  paymentId: string;
  method: string;
  amount: number;
  status: "succeeded" | "pending";
  reason: string;
}

export interface OrderItemView {
  id: string;
  name: string;
  qty: number;
  lineTotal: number;
  voided: boolean;
  voidReason?: string | null;
  kitchenStatus: string | null;
  /** The kitchen ticket went out: a void or cancel must say whether the food was made (#158). */
  sentToKitchen?: boolean;
  note: string | null;
  unitPrice: number;
  /** An open-price line's range when sold; `outsideOpenPrice` marks a synced offline price outside it. */
  openPrice: { min: number; max: number } | null;
  outsideOpenPrice: boolean;
  /** Until when this line can be taken off without a PIN, on the server's clock (#363); `until` null while a scheduled order is held. */
  pinFree?: { until: string | null } | null;
  options: OrderItemView[];
}

export interface TableSessionView {
  id: string;
  status: string;
  table: { id: string; code: string };
  guestCount: number | null;
  openedAt: string;
  subtotal: number;
  discountTotal: number;
  chargeTotal: number;
  grandTotal: number;
  paidTotal: number;
  outstanding: number;
  orders: OrderView[];
  payments: { id: string; method: string; amount: number; tendered: number | null; change: number | null; referenceNo: string | null }[];
}

/** A refund waiting for the cashier to hand the money back (GET refunds/pending). */
export interface ManualRefundView {
  id: string;
  orderNo: string;
  amount: number;
  reason: string;
  method: string;
  createdAt: string;
}

/** A guest's request from the table (GET service-requests): call a waiter or bring the bill. */
export interface ServiceRequestView {
  id: string;
  type: "call_waiter" | "request_bill";
  status: "open" | "done";
  table: { id: string; code: string; area: string | null };
  requestCount: number;
  guestNote: string | null;
  requestedAt: string;
  lastRequestedAt: string;
  resolvedAt: string | null;
}

/** A way of ordering at the store that Servana Kasir can switch (KSR-07): `PUT store-config/channels/:channel`. */
export type StoreChannel = "dine_in" | "takeaway" | "delivery";

/** The parts of `GET store-config` the Kelola screen reads (and every answer of the two writes below it). */
export interface StoreConfigView {
  isPaused: boolean;
  pausedUntil: string | null;
  channels: { channel: StoreChannel; isEnabled: boolean; paymentTiming: string }[];
}

/** One dish that tracks stock, from `GET stock` (KSR-06). Quantities are numbers here, decimal strings when written. */
export interface StockItem {
  dishId: string;
  name: string;
  qtyOnHand: number;
  lowStockAt: number | null;
  autoSoldOut: boolean;
  isLow: boolean;
  isSoldOut: boolean;
  updatedAt: string | null;
}
