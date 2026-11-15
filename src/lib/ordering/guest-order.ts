import type { CartLine, OrderQuote, PaymentChannel, PlacedOrder, ServiceMode } from "@/types/ordering";
import { acceptedOffers, armAssignmentId, clearKakServiChat, usedKakServi } from "./offer-memory";
import { optionTree } from "./customization";
import type { ReorderLine } from "./reorder";

/*
 * The guest page's side of placing an order: the cart as the server takes it, and the two requests.
 * The server re-checks and re-prices everything; this only carries what the guest picked.
 */

/**
 * The most of one cart line a guest order may carry, whatever the store sets. Studio's "Jumlah maksimal
 * per dish" cannot go above it, so the store's own limit is the one guests meet (#216).
 */
export const GUEST_MAX_QTY = 50;

/**
 * The most levels of customization a guest order may carry: the schema's default `max_modifier_depth`.
 * The guest menu shows no deeper than this or the merchant's own setting, whichever is lower (#364).
 */
export const GUEST_MAX_DEPTH = 5;

/**
 * The longest note a guest may write on one dish, in characters. The dish sheet and the cart cap their
 * note field at it and the server refuses more, so the guest never meets the limit only at checkout (#367).
 */
export const GUEST_ITEM_NOTE_MAX = 140;

/**
 * The most times a guest order may take one option. Studio lets staff set up to 99 ("Boleh diambil berapa
 * kali"); the guest menu offers no more than this, so the server never refuses what the sheet allowed (#447).
 */
export const GUEST_OPTION_QTY_MAX = 10;

export const channelOf: Record<ServiceMode, "dine_in" | "takeaway"> = { DINE_IN: "dine_in", TAKEAWAY: "takeaway" };

export function cartItems(lines: readonly CartLine[]) {
  return lines.map((line) => ({
    dishId: line.menuItemId,
    qty: line.quantity,
    note: line.note.trim() || undefined,
    options: optionTree(line.selectedModifierOptions),
  }));
}

/**
 * A stable description of the cart, so a new idempotency key is made only when the cart itself changes.
 * The name and phone travel as payload, not identity: a guest who edits them after a send whose answer
 * was lost gets the order already placed back, never a second kitchen ticket for the same cart.
 */
export function cartSignature(serviceMode: ServiceMode | null, lines: readonly CartLine[]): string {
  return JSON.stringify([serviceMode, cartItems(lines)]);
}

export interface OrderFailure {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export type OrderResult<T> = { ok: true; value: T } | { ok: false; error: OrderFailure };

async function post<T>(url: string, body: unknown, pick: (json: Record<string, unknown>) => T): Promise<OrderResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, error: { code: "network", message: "" } };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    const error = (json?.error as OrderFailure | undefined) ?? { code: response.status >= 500 ? "other" : "network", message: "" };
    return { ok: false, error };
  }
  return { ok: true, value: pick(json) };
}

/**
 * The server's price for the cart. With the guest's phone, member and per-guest promos are priced too
 * (ADR-044); with a voucher code, the member's voucher takes the bill promo's place (ADR-035).
 */
export function requestQuote(
  merchantSlug: string,
  serviceMode: ServiceMode,
  lines: readonly CartLine[],
  options: { customerPhone?: string | null; voucherCode?: string | null; storeId?: string; tableId?: string | null; modeId?: string | null } = {},
) {
  return post<OrderQuote>(
    `/order/${encodeURIComponent(merchantSlug)}/orders/quote`,
    {
      channel: channelOf[serviceMode],
      items: cartItems(lines),
      storeId: options.storeId,
      tableId: options.tableId,
      modeId: options.modeId,
      ...(options.customerPhone ? { customerPhone: options.customerPhone } : {}),
      voucherCode: options.voucherCode ?? undefined,
    },
    (json) => json.quote as OrderQuote,
  );
}

export function sendOrder(
  merchantSlug: string,
  input: {
    idempotencyKey: string;
    /** The store the cart was filled at; the server refuses the order when its link now points elsewhere (#417). */
    storeId: string;
    /** The table the cart was filled at, null away from a table; the server refuses the order when its link now points elsewhere (#473). */
    tableId: string | null;
    /** The order mode the cart was filled under, null without one; refused when the link now points at another (#487). */
    modeId: string | null;
    serviceMode: ServiceMode;
    lines: readonly CartLine[];
    customerName: string;
    customerPhone: string;
    expectedGrandTotal: number;
    /** Only for an order paid online first. */
    paymentChannel?: PaymentChannel;
    /** The bank or wallet the guest picked inside the channel; the server checks the store offers it. */
    paymentMethod?: string;
    /** A pickup slot's instant for a scheduled takeaway order; the server checks it is still a slot. */
    scheduledFor?: string;
    /** What the guest typed in "Nomor buzzer"; the server judges it against the store's setting (ADR-098). */
    buzzerNumber?: string;
    voucherCode?: string | null;
    /** Answers to the channel's or order mode's form, by field id (ADR-038); the server checks them. */
    formAnswers?: Record<string, string>;
  },
) {
  return post<PlacedOrder>(
    `/order/${encodeURIComponent(merchantSlug)}/orders`,
    {
      idempotencyKey: input.idempotencyKey,
      storeId: input.storeId,
      tableId: input.tableId,
      modeId: input.modeId,
      channel: channelOf[input.serviceMode],
      items: cartItems(input.lines),
      customerName: input.customerName.trim() || undefined,
      customerPhone: input.customerPhone.trim() || undefined,
      expectedGrandTotal: input.expectedGrandTotal,
      voucherCode: input.voucherCode ?? undefined,
      paymentChannel: input.paymentChannel,
      paymentMethod: input.paymentMethod,
      scheduledFor: input.scheduledFor,
      buzzerNumber: input.buzzerNumber?.trim() || undefined,
      formAnswers: input.formAnswers,
      offerImpressionIds: acceptedOffers(merchantSlug),
      robotArmAssignmentId: armAssignmentId(merchantSlug),
      viaRobot: usedKakServi(merchantSlug) || undefined,
    },
    (json) => {
      // The label belongs to this order; a later order from the menu alone starts unlabelled.
      clearKakServiChat(merchantSlug);
      return json.order as PlacedOrder;
    },
  );
}

/** Asks the server to check the order's online payment with the gateway, and returns the order as it stands. */
export function checkPayment(merchantSlug: string, orderId: string) {
  return post<PlacedOrder>(
    `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/payment`,
    {},
    (json) => json.order as PlacedOrder,
  );
}

/**
 * "Saya sudah bayar": the server asks the gateway now. `paid` and `ended` come with the order as it now stands;
 * `pending` means the gateway has not seen the payment yet. A failure (`unavailable`, `rate_limited`, network) changes nothing.
 */
export type ManualCheckResult = { outcome: "paid" | "pending" | "ended" | "nothing_pending"; order: PlacedOrder };
export function refreshPayment(merchantSlug: string, orderId: string) {
  return post<ManualCheckResult>(
    `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/payment/refresh`,
    {},
    (json) => json as unknown as ManualCheckResult,
  );
}

/**
 * The guest confirmed leaving the page of an open payment: the server cancels it at the gateway and answers with the
 * order. `cancelled` and `paid` are final; a failure (`unavailable`, network) means the payment is still open.
 */
export function cancelPayment(merchantSlug: string, orderId: string) {
  return post<{ outcome: "cancelled" | "paid" | "nothing_pending"; order: PlacedOrder }>(
    `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/payment/cancel`,
    {},
    (json) => json as { outcome: "cancelled" | "paid" | "nothing_pending"; order: PlacedOrder },
  );
}

/** "Ubah" on the status page: the server checks the range, the holder of the number, the status and the three changes. */
export function changeBuzzer(merchantSlug: string, orderId: string, buzzerNumber: string) {
  return post<PlacedOrder>(
    `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/buzzer`,
    { buzzerNumber },
    (json) => json.order as PlacedOrder,
  );
}

export async function fetchOrder(merchantSlug: string, orderId: string): Promise<PlacedOrder | null> {
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}`, { cache: "no-store" });
    if (!response.ok) return null;
    return ((await response.json()) as { order: PlacedOrder }).order;
  } catch {
    return null;
  }
}

/** What an old order held, for "Pesan lagi": by id, with the store it was placed at; null when it cannot be read now. */
export async function fetchReorder(merchantSlug: string, orderId: string): Promise<{ storeId: string; lines: ReorderLine[] } | null> {
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/reorder`, { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as { storeId: string; lines: ReorderLine[] };
  } catch {
    return null;
  }
}

/** The feedback part of the status page, as the server decides it (ADR-041). */
export interface GuestFeedback {
  canSubmit: boolean;
  submitted: boolean;
  rating: number | null;
  reviewUrl: string | null;
}

export type FeedbackContact = { channel: "whatsapp" | "email"; value: string };

const feedbackUrl = (merchantSlug: string, orderId: string) =>
  `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/feedback`;

export async function fetchFeedback(merchantSlug: string, orderId: string): Promise<GuestFeedback | null> {
  try {
    const response = await fetch(feedbackUrl(merchantSlug, orderId), { cache: "no-store" });
    if (!response.ok) return null;
    return ((await response.json()) as { feedback: GuestFeedback }).feedback;
  } catch {
    return null;
  }
}

export function sendFeedback(merchantSlug: string, orderId: string, input: { rating: number; comment: string; contact: FeedbackContact | null }) {
  return post<GuestFeedback>(
    feedbackUrl(merchantSlug, orderId),
    { rating: input.rating, comment: input.comment.trim() || undefined, contact: input.contact ?? undefined },
    (json) => json.feedback as GuestFeedback,
  );
}
