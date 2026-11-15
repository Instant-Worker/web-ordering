// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderQuote } from "@/types/ordering";

/*
 * Checkout says where the struk goes (PM ordering on #592, #595 item 5): under the phone field, only
 * when the store sends receipts by WhatsApp and WhatsApp is connected (`entry.whatsAppReceipt`), and
 * not for a test order. An order on a table's bill is told about the bill's one struk instead (#598).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "closed" }));

const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
const base = getTenantBySlug("nostro-cafe")!;
const ID = "Struk dikirim ke WhatsApp nomor ini setelah pesanan dibayar.";
const EN = "We'll send the receipt to this WhatsApp number once the order is paid.";

const line: CartLine = {
  id: "line-1",
  tenantId: base.id,
  menuItemId: "nasi-goreng",
  menuSnapshotId: "menu",
  menuItemName: "Nasi Goreng Kampung",
  basePriceRupiah: 22_000,
  quantity: 1,
  selectedModifierOptions: [],
  note: "",
};
const quote: OrderQuote = {
  subtotal: 22_000,
  discounts: [],
  discountTotal: 0,
  memberPromotions: [],
  discount: null,
  voucherError: null,
  charges: [],
  roundingAmount: 0,
  grandTotal: 22_000,
  payment: "counter",
  minOrderAmount: 0,
  preorder: null,
  lineTotals: [22_000],
};

let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ quote }), { status: 200 })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

/** `whatsAppReceipt` goes on the entry, where the server puts it (checkout-wa-receipt-page.test.ts). */
async function render({ whatsAppReceipt, ...tenant }: Record<string, unknown>, locale: "id" | "en" = "id") {
  order.value = {
    tenant: { ...base, serviceModes: ["TAKEAWAY"], guestPayment: { TAKEAWAY: "counter" }, onlinePayment: undefined, ...tenant },
    cart: { tenantId: base.id, serviceMode: "TAKEAWAY", lines: [line] },
    copy: getOrderingCopy(locale),
    menu: nostroFixtureMenu,
    locale,
    entry: { storeId: "4e0d0000-0000-4000-8000-000000000101", storeCode: "TBT", table: null, ...(whatsAppReceipt ? { whatsAppReceipt } : {}) },
    orderingBlock: null,
    loyalty: null,
    voucherCode: null,
    setVoucherCode: () => undefined,
    setLoyaltyOpen: () => undefined,
    showToast: () => undefined,
    placeOrder: vi.fn(),
  };
  await act(async () => root!.render(createElement(CheckoutExperience)));
  await settle();
  const fold = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-controls") === "checkout-data-fields");
  if (fold) await act(async () => fold.click());
}

describe("checkout's line about the WhatsApp struk", () => {
  it("shows under the phone field when the store sends receipts by WhatsApp and WhatsApp is connected", async () => {
    await render({ whatsAppReceipt: true });
    const hint = host.querySelector("#customer-phone-receipt");
    expect(hint?.textContent).toBe(ID);
    expect(host.querySelector("#customer-phone")?.getAttribute("aria-describedby")).toContain("customer-phone-receipt");
  });

  it("reads in English with the English toggle", async () => {
    await render({ whatsAppReceipt: true }, "en");
    expect(host.querySelector("#customer-phone-receipt")?.textContent).toBe(EN);
  });

  it("is absent when the setting is not WhatsApp or WhatsApp is not connected", async () => {
    await render({});
    expect(host.textContent).not.toContain(ID);
    expect(host.querySelector("#customer-phone-receipt")).toBeNull();
  });

  it("is absent for a test order", async () => {
    await render({ whatsAppReceipt: true, testMode: "on" });
    expect(host.textContent).not.toContain(ID);
    expect(host.querySelector("#customer-phone-receipt")).toBeNull();
  });

  it("tells an order on a table's bill about the bill's one struk, not its own (#598)", async () => {
    await render({ whatsAppReceipt: true, guestPayment: { TAKEAWAY: "bill" } });
    expect(host.querySelector("#customer-phone-receipt")?.textContent).toBe("Struk bill meja dikirim ke WhatsApp setelah bill lunas, ke nomor pertama yang diisi di meja ini.");
    expect(host.textContent).not.toContain(ID);
    await render({ whatsAppReceipt: true, guestPayment: { TAKEAWAY: "bill" } }, "en");
    expect(host.querySelector("#customer-phone-receipt")?.textContent).toBe("The table bill receipt goes to WhatsApp once the bill is paid, to the first number given at this table.");
    // Still nothing for a test order, or where the store does not send by WhatsApp.
    await render({ guestPayment: { TAKEAWAY: "bill" } });
    expect(host.querySelector("#customer-phone-receipt")).toBeNull();
  });
});
