// ESB: dihapus permanen nanti
import type { EsbRequest, EsbResponse, EsbTransport } from "./adapter";

/**
 * Stands in for ESB until the sandbox is available. Accepts orders and menus, answers a repeated
 * idempotency key with 409 and the first order id (as we assume ESB will), and can be told to
 * fail the next calls to exercise retries.
 */
export class FixtureEsbTransport implements EsbTransport {
  readonly requests: EsbRequest[] = [];
  private readonly orders = new Map<string, { orderId: string; status: string }>();
  private failures: EsbResponse[] = [];
  private nextId = 1;
  private readonly idPrefix: string;

  /** `idPrefix` starts every order id it hands out ("ESB-00001" by default). */
  constructor(options: { idPrefix?: string } = {}) {
    this.idPrefix = options.idPrefix ?? "ESB-";
  }

  /** Queue responses (or thrown network errors, as status 0) returned before normal handling. */
  failNext(...responses: EsbResponse[]): this {
    this.failures.push(...responses);
    return this;
  }

  setStatus(orderId: string, status: string): void {
    for (const order of this.orders.values()) if (order.orderId === orderId) order.status = status;
  }

  async send(request: EsbRequest): Promise<EsbResponse> {
    this.requests.push(structuredClone(request));
    const failure = this.failures.shift();
    if (failure) {
      if (failure.status === 0) throw new Error("connection reset");
      return failure;
    }

    if (request.method === "POST" && request.path === "/oms/orders") {
      const key = request.idempotencyKey ?? "";
      const existing = this.orders.get(key);
      if (existing) return { status: 409, body: { orderId: existing.orderId } };
      const orderId = `${this.idPrefix}${String(this.nextId++).padStart(5, "0")}`;
      this.orders.set(key, { orderId, status: "ACCEPTED" });
      return { status: 201, body: { orderId } };
    }
    if (request.method === "POST" && request.path === "/oms/menu") {
      return { status: 200, body: { syncId: `SYNC-${this.nextId++}` } };
    }
    if (request.method === "GET" && request.path.startsWith("/oms/orders/")) {
      const id = decodeURIComponent(request.path.slice("/oms/orders/".length));
      const order = [...this.orders.values()].find((o) => o.orderId === id);
      return order ? { status: 200, body: { orderId: id, status: order.status } } : { status: 404, body: null };
    }
    return { status: 404, body: null };
  }
}
