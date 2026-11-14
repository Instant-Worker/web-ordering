// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { rememberOrder } from "@/lib/ordering/order-history";

/* Checkout warns about an order of this phone still waiting for payment; Cancel goes through the server and never cancels a paid one. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const push = vi.hoisted(() => vi.fn());
const fetchOrder = vi.hoisted(() => vi.fn());
const cancelPayment = vi.hoisted(() => vi.fn());
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push }) }));
vi.mock("@/lib/ordering/guest-order", () => ({ fetchOrder, cancelPayment }));

const { PendingPayNotice } = await import("@/components/ordering/PendingPayNotice");
const id = "00000000-0000-4000-8000-000000000001";
const restartCheckout = vi.fn();
let root: Root | null = null;
let host: HTMLElement;

const placed = (status: string, paymentStatus: string) => ({ id, orderNo: "A024", status, payment: { status: paymentStatus } });
const remember = (ageMs = 60_000) => rememberOrder(localStorage, { id, slug: "nostro", brand: "Nostro Cafe", orderNo: "A024", at: Date.now() - ageMs }, Date.now());
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(PendingPayNotice)));
  await act(async () => undefined);
};
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;

beforeEach(() => {
  localStorage.clear();
  fetchOrder.mockReset();
  cancelPayment.mockReset();
  push.mockReset();
  restartCheckout.mockReset();
  order.value = { tenant: { slug: "nostro", name: "Nostro Cafe" }, copy: getOrderingCopy("id"), restartCheckout };
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

describe("the pending payment warning on checkout", () => {
  it("shows nothing when this phone has no order", async () => {
    await mount();
    expect(host.textContent).toBe("");
    expect(fetchOrder).not.toHaveBeenCalled();
  });

  it("shows nothing for an order that is not waiting for payment, or is too old to be", async () => {
    remember();
    fetchOrder.mockResolvedValue(placed("placed", "paid"));
    await mount();
    expect(host.textContent).toBe("");
    await act(async () => root?.unmount());
    host.remove();
    localStorage.clear();
    remember(25 * 60_000);
    fetchOrder.mockClear();
    await mount();
    expect(fetchOrder).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
  });

  it("names the order and lets the guest continue to its payment page", async () => {
    remember();
    fetchOrder.mockResolvedValue(placed("pending_payment", "pending"));
    await mount();
    expect(host.textContent).toContain("Pesanan A024 masih menunggu bayar");
    expect(host.querySelector("a")?.getAttribute("href")).toBe(`/order/nostro/status/${id}`);
  });

  it("cancels through the server, restarts checkout and hides the warning", async () => {
    remember();
    fetchOrder.mockResolvedValue(placed("pending_payment", "pending"));
    cancelPayment.mockResolvedValue({ ok: true, value: { outcome: "cancelled", order: placed("cancelled", "cancelled") } });
    await mount();
    await act(async () => button("Batalkan").click());
    expect(cancelPayment).toHaveBeenCalledWith("nostro", id);
    expect(restartCheckout).toHaveBeenCalled();
    expect(host.textContent).toBe("");
  });

  it("does not cancel an order that was paid first and opens it instead", async () => {
    remember();
    fetchOrder.mockResolvedValue(placed("pending_payment", "pending"));
    cancelPayment.mockResolvedValue({ ok: true, value: { outcome: "paid", order: placed("placed", "paid") } });
    await mount();
    await act(async () => button("Batalkan").click());
    expect(push).toHaveBeenCalledWith(`/order/nostro/status/${id}`);
    expect(restartCheckout).not.toHaveBeenCalled();
  });

  it("keeps the warning and says so when the cancel fails", async () => {
    remember();
    fetchOrder.mockResolvedValue(placed("pending_payment", "pending"));
    cancelPayment.mockResolvedValue({ ok: false });
    await mount();
    await act(async () => button("Batalkan").click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("belum bisa dibatalkan");
    expect(host.textContent).toContain("masih menunggu bayar");
  });
});
