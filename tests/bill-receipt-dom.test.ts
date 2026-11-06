// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { GuestTableBill, PlacedOrder } from "@/types/ordering";

/*
 * The digital receipt pages behind a WhatsApp link: a table bill's (#598), in the look of an order's, and
 * the masked number on both, which stays on one line at 390 px (#595 item 3).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));

const { BillReceiptView, CounterReceiptView } = await import("@/components/ordering/OrderSuccessExperience");

let root: Root | null = null;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

async function render(element: ReturnType<typeof createElement>, locale: "id" | "en" = "id") {
  order.value = { tenant: { slug: "nostro-cafe" }, copy: getOrderingCopy(locale), locale };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

const MASKED = "+62 812-****-7811";
const bill: GuestTableBill = {
  status: "paid",
  rounds: [
    { id: "o1", label: "A-012", placedAt: "2026-10-21T05:10:00.000Z", items: [{ name: "Kopi Struk", qty: 2, options: ["Es", "Gula aren"], lineTotal: 40_000 }] },
    { id: "o2", label: "A-015", placedAt: "2026-10-21T05:40:00.000Z", items: [{ name: "Roti Bakar", qty: 1, options: [], lineTotal: 18_000 }] },
  ],
  charges: [{ name: "Servis", amount: 2_900 }],
  includedCharges: [{ name: "PB1", amount: 5_272 }],
  roundingAmount: 100,
  subtotal: 58_000,
  discountTotal: 5_000,
  chargeTotal: 2_900,
  grandTotal: 56_000,
  paidTotal: 56_000,
  outstanding: 0,
};
const view = (extra: Partial<Parameters<typeof BillReceiptView>[0]> = {}) =>
  createElement(BillReceiptView, {
    bill,
    tableCode: "T-04",
    payments: [
      { method: "Tunai", amount: 30_000 },
      { method: "QRIS", amount: 26_000 },
    ],
    paidAt: "2026-10-21T06:05:00.000Z",
    storeName: "Nostro Cafe Tebet",
    timeZone: "Asia/Jakarta",
    phoneMasked: MASKED,
    ...extra,
  });

describe("a table bill's receipt page (#598)", () => {
  it("lists every order on the bill, the total, what was paid and how, in the store's time", async () => {
    const page = await render(view());
    expect(page.querySelector("h1")?.textContent).toBe("Meja T-04");
    expect(page.querySelector(".eyebrow")?.textContent).toBe("Struk bill meja");
    const text = page.textContent ?? "";
    expect(text).toContain("Nostro Cafe Tebet");
    // 05:10 UTC is 12.10 in Jakarta.
    expect(text).toMatch(/Pesanan A-012 · 12\.10/);
    expect(text).toMatch(/Pesanan A-015 · 12\.40/);
    expect(text).toContain("2× Kopi Struk");
    expect(text).toContain("Es, Gula aren");
    expect(text).toContain("Roti Bakar");
    for (const amount of ["Rp40.000", "Rp18.000", "Rp58.000", "Rp2.900", "Rp56.000", "Rp30.000", "Rp26.000"]) expect(text).toContain(amount);
    expect(text).toContain("Dibayar dengan Tunai");
    expect(text).toContain("Dibayar dengan QRIS");
    // Charges already inside the prices are listed apart; the rows above still add up to the total.
    expect(text).toContain("PB1");
  });

  it("reads in English with the English toggle", async () => {
    const page = await render(view(), "en");
    expect(page.querySelector(".eyebrow")?.textContent).toBe("Table bill receipt");
    expect(page.textContent).toContain("Paid by Tunai");
    expect(page.textContent).toContain("This receipt was sent to WhatsApp");
  });

  it("shows only the masked number, and keeps it on one line", async () => {
    const page = await render(view());
    const sentence = [...page.querySelectorAll("p.success-screen__lead")].map((p) => p.textContent ?? "").find((t) => t.includes("WhatsApp")) ?? "";
    const number = sentence.replace(/^.*WhatsApp /, "").replace(/\.$/, "");
    expect(number).toBe("+62 812‑****‑7811");
    expect(number).not.toMatch(/[ -]/);
    expect(page.textContent).not.toMatch(/6281\d{6,}|poin|staf|Budi/i);
  });

  it("has no payment row for a bill nothing was owed on", async () => {
    const page = await render(view({ payments: [] }));
    expect(page.textContent).not.toContain("Dibayar dengan");
    expect(page.querySelector("h1")?.textContent).toBe("Meja T-04");
  });
});

describe("an order's receipt page", () => {
  it("keeps the masked number on one line (#595)", async () => {
    const placed = {
      id: "o1",
      orderNo: "A-012",
      queueNumber: null,
      channel: "takeaway",
      tableCode: null,
      status: "completed",
      paymentStatus: "paid",
      subtotal: 40_000,
      discountTotal: 0,
      discounts: [],
      chargeTotal: 0,
      roundingAmount: 0,
      grandTotal: 40_000,
      charges: [],
      items: [{ name: "Kopi Struk", qty: 2, lineTotal: 40_000, options: [], note: null }],
      placedAt: "2026-10-21T05:10:00.000Z",
      pickup: null,
      payment: null,
    } satisfies PlacedOrder;
    const page = await render(createElement(CounterReceiptView, { order: placed, storeName: "Nostro Cafe Tebet", timeZone: "Asia/Jakarta", phoneMasked: MASKED }));
    expect(page.textContent).toContain("Struk ini dikirim ke WhatsApp +62 812‑****‑7811.");
  });
});
