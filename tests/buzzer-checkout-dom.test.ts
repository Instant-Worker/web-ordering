// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderQuote } from "@/types/ordering";

/*
 * The "Nomor buzzer" field at checkout (ADR-098): shown for a store that asks, validated before sending,
 * and a refusal from a store that switched it on after the page loaded says to reload.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/components/ordering/OrderItems", () => ({ OrderItems: () => null }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "closed" }));

const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");
const base = getTenantBySlug("nostro-cafe")!;
const tenant = { ...base, serviceModes: ["TAKEAWAY"], guestPayment: { TAKEAWAY: "counter" }, onlinePayment: undefined };

const line: CartLine = {
  id: "line-1",
  tenantId: base.id,
  menuSnapshotId: "menu",
  menuItemId: "nasi-goreng",
  menuItemName: "Nasi Goreng Kampung",
  basePriceRupiah: 22_000,
  quantity: 1,
  selectedModifierOptions: [],
  note: "",
};
const quoteAt = (price: number): OrderQuote => ({
  subtotal: price,
  discounts: [],
  discountTotal: 0,
  memberPromotions: [],
  discount: null,
  voucherError: null,
  charges: [],
  roundingAmount: 0,
  grandTotal: price,
  payment: "counter",
  minOrderAmount: 0,
  preorder: null,
  lineTotals: [price],
});

const placeOrder = vi.fn();
let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));

beforeEach(() => {
  placeOrder.mockReset();
  // The page's quote, from before the owner raised the price.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ quote: quoteAt(22_000) }), { status: 200 })));
  order.value = {
    tenant,
    cart: { tenantId: base.id, serviceMode: "TAKEAWAY", lines: [line] },
    copy,
    locale: "id",
    entry: { storeId: "4e0d0000-0000-4000-8000-000000000101", storeCode: "TBT", table: null },
    orderingBlock: null,
    loyalty: null,
    voucherCode: null,
    setVoucherCode: () => undefined,
    setLoyaltyOpen: () => undefined,
    showToast: () => undefined,
    placeOrder,
  };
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


const open = async (buzzer?: { mode: "optional" | "required"; max: number }) => {
  (order.value as { tenant: unknown }).tenant = { ...tenant, ...(buzzer ? { buzzer } : {}) };
  await act(async () => root!.render(createElement(CheckoutExperience)));
  await settle();
  await settle();
};
const send = () => host.querySelector<HTMLButtonElement>(".payment-dock button")!;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("Nomor buzzer at checkout", () => {
  it("shows an accessible numeric field only when the store asks", async () => {
    await open();
    expect(host.querySelector("#checkout-buzzer")).toBeNull();
    await act(async () => root!.unmount());
    root = createRoot(host);
    await open({ mode: "required", max: 99 });
    const input = host.querySelector<HTMLInputElement>("#checkout-buzzer")!;
    expect(input.getAttribute("inputmode")).toBe("numeric");
    expect(input.required).toBe(true);
    expect(host.querySelector("label:has(#checkout-buzzer)")!.textContent).toContain("Nomor buzzer");
    expect(input.getAttribute("aria-describedby")).toBe("checkout-buzzer-hint");
  });

  it("refuses a blank or out of range number before anything is sent, and sends the typed number", async () => {
    await open({ mode: "required", max: 99 });
    await act(async () => send().click());
    expect(host.querySelector("#checkout-buzzer-error")!.textContent).toBe("Masukkan nomor yang tertera di buzzer.");
    await type(host.querySelector<HTMLInputElement>("#checkout-buzzer")!, "100");
    await act(async () => send().click());
    expect(host.querySelector("#checkout-buzzer-error")!.textContent).toBe("Nomor harus antara 1 dan 99.");
    expect(placeOrder).not.toHaveBeenCalled();
    await type(host.querySelector<HTMLInputElement>("#checkout-buzzer")!, "27");
    placeOrder.mockResolvedValue({ ok: false, error: { code: "buzzer_taken", message: "" } });
    await act(async () => send().click());
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ buzzerNumber: "27" }));
    expect(host.querySelector("#checkout-buzzer-error")!.textContent).toBe("Nomor ini sedang dipakai. Cek lagi nomor di buzzer Anda.");
  });

  it("says to reload when the store started asking after the page loaded and there is no field to fix", async () => {
    await open();
    placeOrder.mockResolvedValue({ ok: false, error: { code: "invalid_input", message: "", details: { field: "buzzerNumber" } } });
    await act(async () => send().click());
    await settle();
    expect(host.textContent).toContain("Muat ulang halaman ini");
  });
});
