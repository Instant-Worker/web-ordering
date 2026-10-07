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
  discounts: [],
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

  it("sends dish promos as net item prices, the rest as the order discount, and names them in the note", async () => {
    const transport = new FixtureEsbTransport();
    const discounted: PosOrderSubmission = {
      ...order,
      note: "Meja dekat jendela",
      // Three pizzas at 40.000 whose 10.000 discount does not divide by 3.
      lines: [order.lines[0], { ...order.lines[0], ref: "i3", code: "P02", qty: 3, unitPrice: 40_000, lineTotal: 120_000, modifiers: [] }],
      subtotal: 245_000,
      discountTotal: 27_000,
      discounts: [
        // A dish promo has one row per line; a bill discount has none; a cashier's discount has no promo id.
        { promotionId: "p1", name: "Pizza 10rb", amount: 12_000, lineRef: "i1" },
        { promotionId: "p1", name: "Pizza 10rb", amount: 10_000, lineRef: "i3" },
        { promotionId: "p2", name: "Hemat 3rb", amount: 3_000, lineRef: null },
        { promotionId: null, name: "Diskon kasir", amount: 2_000, lineRef: null },
      ],
      chargeTotal: 21_800,
      grandTotal: 239_800,
    };
    await new EsbPosAdapter(transport).submitOrder(discounted);
    type Sent = {
      items: { menuCode: string; qty: number; price: number; extras: { qty: number; price: number }[] }[];
      subtotal: number;
      discount: number;
      otherCharges: number;
      rounding: number;
      grandTotal: number;
      notes: string;
    };
    const body = transport.requests[0].body as Sent;
    // No field outside what the adapter sent before promos.
    expect(Object.keys(body).sort()).toEqual(
      ["branchCode", "customer", "discount", "externalOrderId", "grandTotal", "items", "notes", "orderNo", "orderTime", "otherCharges", "paymentStatus", "queueNo", "rounding", "subtotal", "tableNo", "visitPurpose"],
    );
    expect(Object.keys(body.items[0]).sort()).toEqual(["extras", "menuCode", "notes", "price", "qty"]);
    // 120.000 - 12.000 on one pizza; 40.000 - floor(10.000 / 3) = 36.667 on each of three, Rp1 left over.
    expect(body.items.map((i) => [i.menuCode, i.qty, i.price])).toEqual([["P01", 1, 108_000], ["P02", 3, 36_667]]);
    // The Rp1 remainder joins the bill discount (3.000) and the cashier's (2.000) in the order discount.
    expect(body.discount).toBe(5_001);
    // The items as sent add up to the subtotal sent, and the totals still come to what the guest paid.
    const itemsTotal = body.items.reduce((sum, i) => sum + i.price * i.qty + i.extras.reduce((s, e) => s + e.price * e.qty, 0), 0);
    expect(itemsTotal).toBe(body.subtotal);
    expect(body.subtotal - body.discount).toBe(discounted.subtotal - discounted.discountTotal);
    expect(body.subtotal - body.discount + body.otherCharges + body.rounding).toBe(body.grandTotal);
    expect(body.grandTotal).toBe(239_800);
    expect(body.notes).toBe("Meja dekat jendela | Diskon: Pizza 10rb -Rp22.000, Hemat 3rb -Rp3.000, Diskon kasir -Rp2.000");
  });

  it("leaves the note and prices alone on an order without discounts", () => {
    const sent = toEsbOrder(order);
    expect(sent).toMatchObject({ notes: null, subtotal: 125_000, discount: 0, items: [{ price: 120_000 }] });
    expect(esbOrderNote({ note: "Tanpa es", discounts: [] })).toBe("Tanpa es");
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
    // Mode and answers first, then the guest's note, then the discounts.
    expect(
      esbOrderNote({
        orderMode: "Room Service",
        formAnswers: [{ label: "Nomor kamar", value: "1205" }],
        note: "Tanpa sedotan",
        discounts: [{ promotionId: null, name: "Diskon kasir", amount: 2_000, lineRef: null }],
      } as Parameters<typeof esbOrderNote>[0]),
    ).toBe("Room Service | Nomor kamar: 1205 | Tanpa sedotan | Diskon: Diskon kasir -Rp2.000");
  });

  it("reports one level of customization", () => {
    expect(new EsbPosAdapter(new FixtureEsbTransport()).getCapabilities().maxModifierDepth).toBe(1);
  });
});
