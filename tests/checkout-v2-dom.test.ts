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
const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/telemetry/browser", () => ({ track }));
// The order's lines are tested on their own (cart-v2-dom, guest-item-note-dom); here only what the checkout adds.
vi.mock("@/components/ordering/OrderItems", async () => {
  const { createElement } = await import("react");
  return { OrderItems: () => createElement("h2", { id: "my-order-heading", tabIndex: -1 }, "Pesanan saya") };
});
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

function mount(failureCode?: string, channels?: PaymentChannel[]) {
  placeOrder.mockReset();
  placeOrder.mockResolvedValue({ ok: false, error: { code: failureCode ?? "network", message: "" } });
  order.value = {
    tenant: channels ? { ...tenant, paymentChannels: channels } : tenant,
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
  track.mockReset();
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
  window.localStorage.clear();
});

describe("the v2 payment picker", () => {
  it("draws one card per channel that is on, with no group names and no switched-off card", async () => {
    await mount();
    await settle();
    expect(host.querySelectorAll(".pay-v2__group, .pay-v2__row[data-off]")).toHaveLength(0);
    expect([...host.querySelectorAll(".pay-v2__row strong")].map((el) => el.textContent)).toEqual(["QRIS", "Virtual account"]);
    // The step guide lives on the payment page only, never on the picker.
    expect(host.querySelector(".pay-v2__guide, details")).toBeNull();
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

  it("remembers the channel sent, per brand, and preselects it next time only while it is shown", async () => {
    await mount();
    await settle();
    await act(async () => host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")[1].click());
    expect(window.localStorage.getItem(`servana:pay-channel:${tenant.slug}`)).toBe("VIRTUAL_ACCOUNT");
    await act(async () => root!.unmount());
    root = createRoot(host);
    await mount();
    await settle();
    expect(host.querySelector<HTMLInputElement>(".pay-v2__row input:checked")!.closest("label")!.textContent).toContain("Virtual account");
    // Not among the shown channels any more: the card on top, and nothing breaks when storage throws.
    await mount(undefined, ["QRIS"]);
    await settle();
    expect(host.querySelector(".pay-v2__only")!.getAttribute("data-channel")).toBe("QRIS");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await mount();
    await settle();
    await act(async () => host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")[1].click());
    vi.restoreAllMocks();
  });

  it("never remembers Nanti di kasir", async () => {
    await mount(undefined, ["QRIS", "CASHAC"]);
    await settle();
    await act(async () => host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")[1].click());
    expect(window.localStorage.getItem(`servana:pay-channel:${tenant.slug}`)).toBeNull();
  });

  it("draws Bayar sekarang before Nanti di kasir and sends CASHAC when it is chosen", async () => {
    await mount();
    (order.value as { tenant: typeof tenant }).tenant = { ...tenant, paymentChannels: ["CASHAC", "QRIS"] };
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await settle();
    expect([...host.querySelectorAll(".pay-v2__row strong")].map((el) => el.textContent)).toEqual(["QRIS", "Bayar di kasir"]);
    await act(async () => host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")[1].click());
    await send();
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentChannel: "CASHAC" }));
  });

  it("counts checkout as started at the first thing done toward paying, once (ORD2-22)", async () => {
    await mount();
    await settle();
    expect(track).not.toHaveBeenCalledWith("order.checkout_started", expect.anything());
    await act(async () => host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")[1].click());
    await send();
    const started = track.mock.calls.filter(([name]) => name === "order.checkout_started");
    expect(started).toEqual([["order.checkout_started", { line_count: 1, item_count: 1, subtotal_rupiah: expect.any(Number) }]]);
  });

  it("ticks the card on top, not the first one Studio set, so Bayar di kasir is never chosen out of sight (ORD2-22)", async () => {
    await mount(undefined, ["CASHAC", "QRIS", "VIRTUAL_ACCOUNT"]);
    await settle();
    expect([...host.querySelectorAll(".pay-v2__row strong")].map((el) => el.textContent)).toEqual(["QRIS", "Virtual account", "Bayar di kasir"]);
    expect([...host.querySelectorAll<HTMLInputElement>(".pay-v2__row input")].map((r) => r.checked)).toEqual([true, false, false]);
    await send();
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentChannel: "QRIS" }));
  });
});

describe("remember my name and number (P4)", () => {
  const stored = () => window.localStorage.getItem(`servana.guest-contact.${base.id}`);
  const box = () => host.querySelector<HTMLInputElement>('.checkbox-field input[type="checkbox"]')!;
  const type = async (id: string, value: string) =>
    act(async () => {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const unfold = async () => {
    const fold = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === copy.addContact);
    if (fold) await act(async () => fold.click());
  };
  beforeEach(() => window.localStorage.clear());

  it("folds the optional name and phone until asked, and opens by itself once one holds a value", async () => {
    await mount();
    await settle();
    expect(host.querySelector("#customer-name")).toBeNull();
    const fold = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === copy.addContact)!;
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    await unfold();
    expect(host.querySelector("#customer-name")).not.toBeNull();
    await type("customer-name", "Dewi");
    expect(host.querySelector("#customer-name")).not.toBeNull();
  });

  it("is unticked by default and keeps nothing when the order is sent without it", async () => {
    await mount();
    await settle();
    await unfold();
    expect(box().checked).toBe(false);
    expect(host.querySelector(".checkbox-field")!.textContent).toContain(copy.rememberContactHint);
    await type("customer-name", "Dewi");
    await send();
    expect(placeOrder).toHaveBeenCalled();
    expect(stored()).toBeNull();
  });

  it("stores name and phone on send once ticked, fills them next visit, and clears on untick", async () => {
    await mount();
    await settle();
    await unfold();
    await type("customer-name", "Dewi");
    await type("customer-phone", "0812345678");
    await act(async () => box().click());
    expect(stored()).toBeNull();
    await send();
    expect(JSON.parse(stored()!)).toEqual({ name: "Dewi", phone: "0812345678" });

    await act(async () => root!.unmount());
    root = createRoot(host);
    await mount();
    await settle();
    expect(box().checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#customer-name")!.value).toBe("Dewi");
    expect(host.querySelector<HTMLInputElement>("#customer-phone")!.value).toBe("0812345678");

    await act(async () => box().click());
    expect(stored()).toBeNull();
  });

  it("never stores or fills a field Studio hides, and survives blocked storage", async () => {
    window.localStorage.setItem(`servana.guest-contact.${base.id}`, JSON.stringify({ name: "Dewi", phone: "0812345678" }));
    await mount();
    (order.value as { tenant: unknown }).tenant = { ...tenant, contact: { nameShown: true, phoneShown: false, nameRequired: false, phoneRequired: false } };
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await settle();
    expect(host.querySelector("#customer-phone")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("#customer-name")!.value).toBe("Dewi");
    await send();
    expect(JSON.parse(stored()!)).toEqual({ name: "Dewi", phone: "" });

    const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await mount();
    await settle();
    expect(host.querySelector(".checkbox-field")).not.toBeNull();
    blocked.mockRestore();
  });
});

describe("a store with one way to pay", () => {
  it("says it in one sentence, with no radio, and sends that channel", async () => {
    await mount(undefined, ["QRIS"]);
    await settle();
    expect(host.querySelector(".pay-v2__row, input[name='payment-channel']")).toBeNull();
    expect(host.querySelector(".pay-v2__only")!.textContent).toBe("Bayar dengan QRIS");
    await send();
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentChannel: "QRIS" }));
  });

  it("keeps the bank button when the only way is a virtual account with several banks", async () => {
    await mount(undefined, ["VIRTUAL_ACCOUNT"]);
    (order.value as { tenant: Record<string, unknown> }).tenant = { ...tenant, paymentChannels: ["VIRTUAL_ACCOUNT"], paymentBanks: ["BCA", "MANDIRI"] };
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await settle();
    expect(host.querySelector(".pay-v2__only")).not.toBeNull();
    expect(host.querySelector(".pay-v2__bank")!.textContent).toContain("BCA");
  });

  it("names Bayar di kasir as it is, and CASHAC stays on when it is the only one", async () => {
    await mount(undefined, ["CASHAC"]);
    await settle();
    expect(host.querySelector(".pay-v2__only")!.textContent).toBe("Bayar di kasir");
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

  it("takes the guest to the order's lines when a dish sold out, without sending again", async () => {
    await mount("unavailable");
    await settle();
    await send();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".order-error-v2 button")].find((b) => b.textContent === "Cek keranjang")!.click());
    expect(document.activeElement?.id).toBe("my-order-heading");
    expect(push).not.toHaveBeenCalled();
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });
});
