import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput } = await import("@/server/order/place");
const { paymentChannelOf } = await import("@/server/order/menu");

/*
 * A channel the guest page offers must be one the order route accepts (#1501): the catalog offered CARD while the route
 * answered 400 "Metode pembayaran tidak dikenal". This needs no database.
 */
const order = (paymentChannel: unknown) => ({
  idempotencyKey: randomUUID(),
  channel: "takeaway",
  items: [{ dishId: randomUUID(), qty: 1 }],
  customerName: "Sari",
  expectedGrandTotal: 25_000,
  paymentChannel,
});

describe("payment channel of a guest order", () => {
  it("accepts every channel the guest catalog can offer, and Bayar di kasir", () => {
    for (const channel of new Set([...Object.values(paymentChannelOf), "CASHAC"])) {
      expect(parseGuestOrderInput(order(channel)).paymentChannel, channel).toBe(channel);
    }
  });

  it("still refuses a channel nobody offers", () => {
    expect(() => parseGuestOrderInput(order("BITCOIN"))).toThrow("Metode pembayaran tidak dikenal.");
  });
});
