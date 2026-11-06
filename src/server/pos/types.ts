// ESB: dihapus permanen nanti
/**
 * Provider-neutral POS contract (docs/ARCHITECTURE.md, "POS integration contract").
 * Order and menu code talks to this; only a provider's adapter knows its endpoint shapes.
 * All money is integer rupiah.
 */

export interface PosCapabilities {
  /** Customization levels the POS can hold. ESB: 1. Deeper levels are flattened before sending. */
  maxModifierDepth: number;
  /** The POS can check an order before it is paid. */
  supportsValidation: boolean;
}

/** How a customization below the POS's depth is sent (`external_mappings.send_as`). */
export type SendAs = "item" | "extra" | "note";

export interface PosMapping {
  /** The POS's code for the dish or option. Required for anything sent as an item or extra. */
  code: string | null;
  sendAs: SendAs | null;
}

/** Mappings for one integration, keyed by our ids. */
export interface PosMappings {
  dishes: Map<string, PosMapping>;
  options: Map<string, PosMapping>;
  stores: Map<string, PosMapping>;
}

export const emptyMappings = (): PosMappings => ({ dishes: new Map(), options: new Map(), stores: new Map() });

// ---------------------------------------------------------------- Menu

export interface PosMenuOption {
  /** Our customization option id. */
  ref: string;
  code: string;
  name: string;
  price: number;
}

export interface PosMenuGroup {
  /** Our customization group id. */
  ref: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: PosMenuOption[];
}

export interface PosMenuItem {
  /** Our dish id. */
  ref: string;
  code: string;
  name: string;
  price: number;
  groups: PosMenuGroup[];
}

export interface PosMenuPush {
  storeId: string;
  storeCode: string;
  items: PosMenuItem[];
}

export interface PosMenuReceipt {
  itemCount: number;
  externalRef: string | null;
}

// ---------------------------------------------------------------- Orders

export interface PosOrderModifier {
  /** Our order item id. */
  ref: string;
  code: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface PosOrderLine {
  /** Our order item id. */
  ref: string;
  code: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  note: string | null;
  modifiers: PosOrderModifier[];
}

export interface PosOrderDiscount {
  promotionId: string | null;
  name: string;
  amount: number;
  lineRef: string | null;
}

export interface PosOrderSubmission {
  /** Our order id; also the idempotency key, so a retry never creates a second POS order. */
  orderId: string;
  orderNo: string;
  queueNumber: string | null;
  storeCode: string;
  channel: string;
  tableCode: string | null;
  customerName: string | null;
  note: string | null;
  /** The store's order mode the guest used, such as "Room Service" (ADR-038); `channel` is its base channel. */
  orderMode: string | null;
  /** The guest's answers to the order form, as saved on the order: where to bring it, for room service. */
  formAnswers: { label: string; value: string }[];
  lines: PosOrderLine[];
  subtotal: number;
  discountTotal: number;
  /**
   * Each discount as recorded on the order: a promo (with its id) or a cashier's discount, and the
   * dish line it belongs to (`lineRef`, our order item id), or null for the whole order.
   */
  discounts: PosOrderDiscount[];
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  paymentStatus: string;
  placedAt: string;
}

export interface PosOrderReceipt {
  posOrderId: string;
  /** True when the POS already had this order (a retry after a lost response). */
  duplicate: boolean;
}

export type PosOrderStatus = "accepted" | "preparing" | "ready" | "completed" | "cancelled" | "unknown";

/** One call to the POS as it went over the wire, for `integration_jobs.request/response`. */
export interface PosExchange {
  request: unknown;
  /** The reply, or `{ error }` when none came back. */
  response: unknown;
}

export interface PosAdapter {
  readonly provider: string;
  getCapabilities(): PosCapabilities;
  pushMenu(input: PosMenuPush): Promise<PosMenuReceipt>;
  submitOrder(input: PosOrderSubmission): Promise<PosOrderReceipt>;
  getOrderStatus?(posOrderId: string): Promise<PosOrderStatus>;
  /** The calls made since the last time this was asked, oldest first. Secrets are already left out. */
  takeExchanges?(): PosExchange[];
  /** The longest one call can take (the transport's own abort); absent for an adapter that answers at once. */
  readonly sendTimeoutMs?: number;
  /** Cuts the adapter's credential out of every string in a value, before it is stored or reported. */
  scrub?<T>(value: T): T;
}

/** A failed POS call. `retryable` false means retrying the same request cannot succeed. */
export class PosError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "PosError";
  }
}

/** Something we would send has no POS code yet. Staff fix it in the mapping, then the job reruns. */
export class PosMappingError extends PosError {
  constructor(readonly missing: string[]) {
    super(`POS code missing for: ${missing.join(", ")}`, false, { missing });
    this.name = "PosMappingError";
  }
}
