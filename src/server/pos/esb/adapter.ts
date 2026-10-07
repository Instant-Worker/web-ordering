import { redact } from "../redact";
import {
  PosError,
  type PosAdapter,
  type PosExchange,
  type PosCapabilities,
  type PosMenuPush,
  type PosMenuReceipt,
  type PosOrderReceipt,
  type PosOrderStatus,
  type PosOrderSubmission,
} from "../types";

/*
 * ESB POS adapter (ADR-007, docs/INTEGRATIONS.md).
 *
 * ASSUMPTION: ESB's OMS contract (base URL, auth, paths, field names, status values, error codes)
 * has not been supplied yet. Every path and field below is a placeholder chosen to keep the rest
 * of the platform testable. Replace them in `toEsbOrder`, `toEsbMenu` and the status map once the
 * OMS documentation and sandbox arrive; nothing outside this folder should need to change.
 */

export interface EsbRequest {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  /** Sent as an idempotency header so ESB can reject a repeated order. ASSUMPTION: header name. */
  idempotencyKey?: string;
}

export interface EsbResponse {
  status: number;
  body: unknown;
}

/** How requests reach ESB: `HttpEsbTransport` in a live integration, `FixtureEsbTransport` otherwise. */
export interface EsbTransport {
  send(request: EsbRequest): Promise<EsbResponse>;
  /** What the request looks like on the wire (URL, headers) with credentials left out, for the job row. */
  describe?(request: EsbRequest): Record<string, unknown>;
  /** How long `send` can take at most before it aborts itself; absent when it answers at once. */
  readonly timeoutMs?: number;
  /** Cuts the credential this transport holds out of every string in a value. */
  scrub?<T>(value: T): T;
}

// ASSUMPTION: placeholder status names until ESB lists its order states.
const statusMap: Record<string, PosOrderStatus> = {
  ACCEPTED: "accepted",
  IN_PROGRESS: "preparing",
  READY: "ready",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

/**
 * The order note as ESB gets it: the order mode and the guest's form answers first, then the guest's
 * own note. ASSUMPTION: ESB's OMS order has no field for a custom mode or its form (ESB's own "Custom
 * Mode" and "Form Template" live in ESB's web ordering, not in a documented OMS field), so they are
 * folded into the note the cashier and kitchen already read. Move them to their own fields once the OMS
 * documentation names some. The note's length limit is unknown too, so nothing is cut here.
 */
export function esbOrderNote(order: Pick<PosOrderSubmission, "orderMode" | "formAnswers" | "note">): string | null {
  const parts = [
    order.orderMode,
    ...(order.formAnswers ?? []).map((answer) => `${answer.label}: ${answer.value}`),
    order.note,
  ].filter((part): part is string => Boolean(part?.trim()));
  return parts.length ? parts.join(" | ") : null;
}

export function toEsbOrder(order: PosOrderSubmission) {
  return {
    externalOrderId: order.orderId,
    orderNo: order.orderNo,
    queueNo: order.queueNumber,
    branchCode: order.storeCode,
    visitPurpose: order.channel,
    tableNo: order.tableCode,
    // Only the name, to call the order out. The phone a guest gives for points stays in Servana.
    customer: { name: order.customerName },
    notes: esbOrderNote(order),
    items: order.lines.map((line) => ({
      menuCode: line.code,
      qty: line.qty,
      price: line.unitPrice,
      notes: line.note,
      extras: line.modifiers.map((m) => ({ menuCode: m.code, qty: m.qty, price: m.unitPrice })),
    })),
    subtotal: order.subtotal,
    discount: order.discountTotal,
    otherCharges: order.chargeTotal,
    rounding: order.roundingAmount,
    grandTotal: order.grandTotal,
    paymentStatus: order.paymentStatus,
    orderTime: order.placedAt,
  };
}

export function toEsbMenu(menu: PosMenuPush) {
  return {
    branchCode: menu.storeCode,
    menus: menu.items.map((item) => ({
      menuCode: item.code,
      name: item.name,
      // ASSUMPTION: ESB's field for an open-price menu (#124) is not known, and this payload has no
      // free-text field to carry it in, so an open-price dish goes as any other with its base price.
      // The typed price reaches ESB on each order line (`toEsbOrder`), which is what ESB is charged.
      price: item.price,
      extraGroups: item.groups.map((group) => ({
        name: group.name,
        min: group.minSelect,
        max: group.maxSelect,
        extras: group.options.map((option) => ({ menuCode: option.code, name: option.name, price: option.price })),
      })),
    })),
  };
}

const stringField = (body: unknown, key: string): string | null => {
  const value = (body as Record<string, unknown> | null)?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

export class EsbPosAdapter implements PosAdapter {
  readonly provider = "esb";
  private exchanges: PosExchange[] = [];

  constructor(
    private readonly transport: EsbTransport,
    private readonly capabilities: PosCapabilities = { maxModifierDepth: 1, supportsValidation: false },
  ) {}

  getCapabilities(): PosCapabilities {
    return this.capabilities;
  }

  async pushMenu(input: PosMenuPush): Promise<PosMenuReceipt> {
    const response = await this.call({ method: "POST", path: "/oms/menu", body: toEsbMenu(input) });
    return { itemCount: input.items.length, externalRef: stringField(response.body, "syncId") };
  }

  async submitOrder(input: PosOrderSubmission): Promise<PosOrderReceipt> {
    const request: EsbRequest = { method: "POST", path: "/oms/orders", body: toEsbOrder(input), idempotencyKey: input.orderId };
    const response = await this.call(request, { duplicateStatus: 409 });
    const posOrderId = stringField(response.body, "orderId");
    if (!posOrderId) throw new PosError("ESB accepted the order but returned no order id", false, response.body);
    return { posOrderId, duplicate: response.status === 409 };
  }

  async getOrderStatus(posOrderId: string): Promise<PosOrderStatus> {
    const response = await this.call({ method: "GET", path: `/oms/orders/${encodeURIComponent(posOrderId)}` });
    const status = (response.body as { status?: unknown } | null)?.status;
    return (typeof status === "string" && statusMap[status]) || "unknown";
  }

  get sendTimeoutMs(): number | undefined {
    return this.transport.timeoutMs;
  }

  scrub<T>(value: T): T {
    return this.transport.scrub ? this.transport.scrub(value) : value;
  }

  takeExchanges(): PosExchange[] {
    const taken = this.exchanges;
    this.exchanges = [];
    return taken;
  }

  /** 2xx (and a duplicate reply when allowed) succeed; 408, 429 and 5xx retry; other 4xx do not. */
  private async call(request: EsbRequest, options: { duplicateStatus?: number } = {}): Promise<EsbResponse> {
    const sent = redact({ ...request, ...this.transport.describe?.(request) });
    let response: EsbResponse;
    try {
      response = await this.transport.send(request);
    } catch (error) {
      const message = this.scrub((error as Error).message);
      this.exchanges.push({ request: this.scrub(sent), response: { error: message } });
      throw new PosError(`ESB unreachable: ${message}`, true);
    }
    this.exchanges.push({ request: this.scrub(sent), response: this.scrub(redact(response)) });
    if ((response.status >= 200 && response.status < 300) || response.status === options.duplicateStatus) return response;
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new PosError(`ESB replied ${response.status} to ${request.method} ${request.path}`, retryable, this.scrub(response.body));
  }
}
