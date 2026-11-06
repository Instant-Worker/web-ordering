// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/*
 * Nomor buzzer on the status page (ADR-098), on top of the page of #387: a refunded order says "Dikembalikan", not the status code; the
 * guest's note shows under its dish; an order paid at the counter after it went to the kitchen says only
 * that the payment arrived.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
const change = vi.hoisted(() => ({ calls: [] as string[], result: { ok: true } as { ok: boolean; value?: unknown; error?: { code: string; message: string } } }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({
  ...(await actual<object>()),
  fetchOrder: async () => null,
  changeBuzzer: async (_slug: string, _id: string, value: string) => {
    change.calls.push(value);
    return change.result;
  },
}));

const { PlacedOrderStatus } = await import("@/components/ordering/OrderSuccessExperience");

const placed = (over: Partial<PlacedOrder>): PlacedOrder => ({
  id: "o1",
  orderNo: "A012",
  queueNumber: "12",
  channel: "takeaway",
  tableCode: null,
  status: "placed",
  paymentStatus: "pay_at_counter",
  subtotal: 50_000,
  discountTotal: 0,
  discounts: [],
  chargeTotal: 0,
  roundingAmount: 0,
  grandTotal: 50_000,
  charges: [],
  items: [{ name: "Kopi Susu Gula Aren", qty: 2, lineTotal: 50_000, options: ["Less sugar"], note: "Es dipisah" }],
  placedAt: "2026-10-19T05:00:00.000Z",
  pickup: null,
  payment: null,
  refundPending: 0,
  ...over,
});


describe("Nomor buzzer on the guest's status page", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    change.calls.length = 0;
    change.result = { ok: true };
    order.value = { tenant: { ...getTenantBySlug("nostro-cafe")!, buzzer: { mode: "required", max: 99 } }, copy: getOrderingCopy("id"), locale: "id", clearPlacedOrder: () => undefined };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const show = (initial: PlacedOrder) => act(() => root!.render(createElement(PlacedOrderStatus, { initial })));
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
  const type = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("shows Buzzer 27 and Ubah while the order is not ready, and no Ubah once it is ready", () => {
    show(placed({ buzzerNumber: 27, status: "preparing" }));
    expect(host.textContent).toContain("Buzzer 27");
    expect(button("Ubah")).toBeDefined();
    // The page keeps the order it was given as state, so a new order is a new page.
    act(() => root!.unmount());
    root = createRoot(host);
    show(placed({ buzzerNumber: 27, status: "ready" }));
    expect(host.textContent).toContain("Buzzer 27");
    expect(button("Ubah")).toBeUndefined();
  });

  it("checks a changed number against the store's own range, also when the switch is off, and offers no Ubah then", async () => {
    order.value = { ...order.value, tenant: { ...getTenantBySlug("nostro-cafe")!, buzzerMax: 150 } };
    show(placed({ buzzerNumber: 27 }));
    expect(button("Ubah")).toBeUndefined();
    order.value = { ...order.value, tenant: { ...getTenantBySlug("nostro-cafe")!, buzzer: { mode: "required", max: 150 }, buzzerMax: 150 } };
    act(() => root!.unmount());
    root = createRoot(host);
    show(placed({ buzzerNumber: 27 }));
    act(() => button("Ubah")!.click());
    type(host.querySelector<HTMLInputElement>("#status-buzzer")!, "151");
    await act(async () => button("Simpan")!.click());
    expect(host.querySelector("#status-buzzer-error")!.textContent).toBe("Nomor harus antara 1 dan 150.");
  });

  it("shows nothing for an order without a number", () => {
    show(placed({ buzzerNumber: null }));
    expect(host.textContent).not.toContain("Buzzer");
  });

  it("refuses a blank or out of range number on the page and sends a valid one to the server", async () => {
    show(placed({ buzzerNumber: 27 }));
    act(() => button("Ubah")!.click());
    const input = host.querySelector<HTMLInputElement>("#status-buzzer")!;
    expect(input.getAttribute("inputmode")).toBe("numeric");
    type(input, "");
    await act(async () => button("Simpan")!.click());
    expect(host.querySelector("#status-buzzer-error")!.textContent).toBe("Masukkan nomor yang tertera di buzzer.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    type(input, "100");
    await act(async () => button("Simpan")!.click());
    expect(host.querySelector("#status-buzzer-error")!.textContent).toBe("Nomor harus antara 1 dan 99.");
    expect(change.calls).toEqual([]);
    type(input, "31");
    change.result = { ok: true, value: placed({ buzzerNumber: 31 }) };
    await act(async () => button("Simpan")!.click());
    expect(change.calls).toEqual(["31"]);
    expect(host.textContent).toContain("Buzzer 31");
  });

  it("shows the server's answer when the number is in use", async () => {
    show(placed({ buzzerNumber: 27 }));
    act(() => button("Ubah")!.click());
    type(host.querySelector<HTMLInputElement>("#status-buzzer")!, "30");
    change.result = { ok: false, error: { code: "taken", message: "" } };
    await act(async () => button("Simpan")!.click());
    expect(host.querySelector("#status-buzzer-error")!.textContent).toBe("Nomor ini sedang dipakai. Cek lagi nomor di buzzer Anda.");
    expect(host.textContent).not.toContain("Buzzer 30");
  });
});
