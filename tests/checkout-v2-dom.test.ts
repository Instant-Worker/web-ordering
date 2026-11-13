// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderQuote, PaymentChannel } from "@/types/ordering";

/*
 * The v2 checkout (ORD2-12 part d, ORD2-14): the grouped payment picker behind its flag, switched-off methods with
 * their reason, and the order error with the one step that fits.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const push = vi.hoisted(() => vi.fn());
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "closed" }));

const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");
const base = getTenantBySlug("nostro-cafe")!;
const tenant = {
  ...base,
  serviceModes: ["TAKEAWAY"],
  guestPayment: { TAKEAWAY: "online" },
  paymentChannels: ["QRIS", "VIRTUAL_ACCOUNT"] as PaymentChannel[],
  paymentLimits: undefined,
  onlinePayment: { provider: "midtrans", clientKey: "client-key", scriptUrl: "https://snap.example/snap.js" },
};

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
  payment: "online",
  minOrderAmount: 0,
  preorder: null,
  lineTotals: [22_000],
};

let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
const placeOrder = vi.fn();

function mount(failureCode?: string) {
  placeOrder.mockReset();
  placeOrder.mockResolvedValue({ ok: false, error: { code: failureCode ?? "network", message: "" } });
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
  return act(async () => root!.render(createElement(CheckoutExperience)));
}

const send = async () => {
  await act(async () => host.querySelector<HTMLButtonElement>(".payment-dock button")!.click());
  await settle();
};

beforeEach(() => {
  push.mockReset();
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

describe("the v2 payment picker", () => {
  it("draws one card per channel that is on, with no group names and no switched-off card", async () => {
    await mount();
    await settle();
    expect(host.querySelectorAll(".pay-v2__group, .pay-v2__row[data-off]")).toHaveLength(0);
    expect([...host.querySelectorAll(".pay-v2__row strong")].map((el) => el.textContent)).toEqual(["QRIS", "Virtual account"]);
    // Every card carries its own "Cara bayar" guide, closed until the guest opens it.
    const guides = [...host.querySelectorAll<HTMLDetailsElement>(".pay-v2__guide")];
    expect(guides).toHaveLength(2);
    expect(guides.every((g) => !g.open && g.querySelector("summary")!.textContent === "Cara bayar")).toBe(true);
    expect(guides[0]!.querySelectorAll("li")).toHaveLength(copy.checkoutV2.howToPay.steps.QRIS.length);
  });

  it("picks the first method on, and a tap on another only changes which channel is sent", async () => {
    await mount();
    await settle();
    const radios = [...host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    await act(async () => radios[1].click());
    expect(host.querySelector<HTMLInputElement>(".pay-v2__row input:checked")!.closest("label")!.textContent).toContain("Virtual account");
    // Nothing was placed or paid by choosing.
    expect(placeOrder).not.toHaveBeenCalled();
    await send();
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentChannel: "VIRTUAL_ACCOUNT" }));
  });

  it("draws Bayar di kasir where Studio put it and sends CASHAC when it is chosen", async () => {
    await mount();
    (order.value as { tenant: typeof tenant }).tenant = { ...tenant, paymentChannels: ["CASHAC", "QRIS"] };
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await settle();
    expect([...host.querySelectorAll(".pay-v2__row strong")].map((el) => el.textContent)).toEqual(["Bayar di kasir", "QRIS"]);
    await act(async () => host.querySelector<HTMLInputElement>(".pay-v2__row input")!.click());
    await send();
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentChannel: "CASHAC" }));
  });
});

describe("the v2 order error", () => {
  it("takes focus, says what happened and sends the same order again from \"Coba lagi\"", async () => {
    await mount("network");
    await settle();
    await send();
    const error = host.querySelector<HTMLElement>(".order-error-v2")!;
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.querySelector("h2")!.textContent).toBe("Pesanan belum terkirim");
    expect(error.textContent).toContain(copy.orderError.network);
    expect(document.activeElement).toBe(error);
    await act(async () => [...error.querySelectorAll("button")].find((b) => b.textContent === "Coba lagi")!.click());
    await settle();
    expect(placeOrder).toHaveBeenCalledTimes(2);
  });

  it("sends the guest to the cart when a dish sold out, without sending again", async () => {
    await mount("unavailable");
    await settle();
    await send();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".order-error-v2 button")].find((b) => b.textContent === "Cek keranjang")!.click());
    expect(push).toHaveBeenCalledWith(`/order/${tenant.slug}/cart`);
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });
});
