import { describe, expect, it } from "vitest";
import { EsbPosAdapter, esbOrderNote, toEsbOrder } from "@/server/pos/esb/adapter";
import { FixtureEsbTransport } from "@/server/pos/esb/fixture-transport";
import { PosError, type PosOrderSubmission } from "@/server/pos/types";

const order: PosOrderSubmission = {
  orderId: "0a2c5e9e-5b1d-4b8e-9a53-4f6c0c1f2a01",
  orderNo: "W-0001",
  queueNumber: "A12",
  storeCode: "NOSTRO-TEBET",
  channel: "dine_in",
  tableCode: "T05",
  customerName: "Rina",
  note: null,
  orderMode: null,
  formAnswers: [],
  lines: [
    {
      ref: "i1",
      code: "P01",
      name: "Pizza Bundle",
      qty: 1,
      unitPrice: 120000,
      lineTotal: 120000,
      note: "Coca Cola > Big > Less ice",
      modifiers: [{ ref: "i2", code: "C01", name: "Coca Cola", qty: 1, unitPrice: 5000, lineTotal: 5000 }],
    },
  ],
  subtotal: 125000,
  discountTotal: 0,
  chargeTotal: 13750,
  roundingAmount: 0,
  grandTotal: 138750,
  paymentStatus: "paid",
  placedAt: "2026-09-26T05:00:00.000Z",
};

describe("ESB adapter (fixture transport)", () => {
  it("sends the order once, keyed by our order id, and returns ESB's id on a repeat", async () => {
    const transport = new FixtureEsbTransport();
    const adapter = new EsbPosAdapter(transport);

    const first = await adapter.submitOrder(order);
    const again = await adapter.submitOrder(order);

    expect(first).toEqual({ posOrderId: "ESB-00001", duplicate: false });
    expect(again).toEqual({ posOrderId: "ESB-00001", duplicate: true });
    expect(transport.requests[0]).toMatchObject({ idempotencyKey: order.orderId, path: "/oms/orders" });
    expect(transport.requests[0].body).toMatchObject({
      branchCode: "NOSTRO-TEBET",
      grandTotal: 138750,
      items: [{ menuCode: "P01", extras: [{ menuCode: "C01", qty: 1, price: 5000 }] }],
    });
  });

  it("retries on a network error or 5xx and not on a 4xx", async () => {
    const transport = new FixtureEsbTransport().failNext({ status: 0, body: null }, { status: 503, body: null }, { status: 422, body: { error: "bad code" } });
    const adapter = new EsbPosAdapter(transport);

    for (const retryable of [true, true, false]) {
      const error = await adapter.submitOrder(order).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PosError);
      expect((error as PosError).retryable).toBe(retryable);
    }
    await expect(adapter.submitOrder(order)).resolves.toMatchObject({ duplicate: false });
  });

  it("maps ESB order states to ours", async () => {
    const transport = new FixtureEsbTransport();
    const adapter = new EsbPosAdapter(transport);
    const { posOrderId } = await adapter.submitOrder(order);

    await expect(adapter.getOrderStatus(posOrderId)).resolves.toBe("accepted");
    transport.setStatus(posOrderId, "READY");
    await expect(adapter.getOrderStatus(posOrderId)).resolves.toBe("ready");
    transport.setStatus(posOrderId, "SOMETHING_NEW");
    await expect(adapter.getOrderStatus(posOrderId)).resolves.toBe("unknown");
  });

  it("folds the order mode and the guest's form answers into the note, before the guest's own note", () => {
    const roomService = {
      ...order,
      channel: "takeaway",
      tableCode: null,
      orderMode: "Room Service",
      formAnswers: [
        { label: "Nomor kamar", value: "1205" },
        { label: "Nomor bed", value: "B" },
      ],
      note: "Tanpa sedotan",
    };
    expect(toEsbOrder(roomService)).toMatchObject({
      visitPurpose: "takeaway",
      notes: "Room Service | Nomor kamar: 1205 | Nomor bed: B | Tanpa sedotan",
    });
    expect(esbOrderNote({ orderMode: null, formAnswers: [{ label: "Nomor kamar", value: "7" }], note: null })).toBe("Nomor kamar: 7");
    // An order without a mode or form sends its note as it was.
    expect(toEsbOrder(order).notes).toBeNull();
    expect(esbOrderNote({ orderMode: null, formAnswers: [], note: "Pedas" })).toBe("Pedas");
    // A submission built before order forms existed (an older queued job) has no answers at all.
    const older = { orderMode: null, note: "Pedas" } as unknown as Parameters<typeof esbOrderNote>[0];
    expect(esbOrderNote(older)).toBe("Pedas");
    expect(esbOrderNote({ ...older, note: null })).toBeNull();
  });

  it("reports one level of customization", () => {
    expect(new EsbPosAdapter(new FixtureEsbTransport()).getCapabilities().maxModifierDepth).toBe(1);
  });
});
