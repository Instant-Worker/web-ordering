// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { rememberOrder } from "@/lib/ordering/order-history";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined }) }));
const fetchOrder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ordering/guest-order", () => ({ fetchOrder }));

const { OrderHistoryExperience, HistoryButton } = await import("@/components/ordering/OrderHistoryExperience");

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  fetchOrder.mockReset();
  order.value = { tenant: { slug: "nostro", name: "Nostro Cafe" }, copy: getOrderingCopy("id"), locale: "id" };
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

async function render(element: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  await act(async () => undefined);
  return host;
}

describe("order history page", () => {
  it("is empty on a phone that never ordered, and the button is absent", async () => {
    const page = await render(createElement(OrderHistoryExperience));
    expect(page.textContent).toContain("Belum ada pesanan di HP ini");
    await act(async () => root?.unmount());
    const button = await render(createElement(HistoryButton));
    expect(button.querySelector("a")).toBeNull();
  });

  it("lists this brand's orders only, links to their status, and reads each from this brand", async () => {
    const now = Date.now();
    rememberOrder(localStorage, { id: uuid(1), slug: "nostro", brand: "Nostro Cafe", orderNo: "A-001", at: now - 1000 }, now);
    rememberOrder(localStorage, { id: uuid(2), slug: "kedai", brand: "Kedai", orderNo: "B-002", at: now - 2000 }, now);
    fetchOrder.mockResolvedValue({ id: uuid(1), orderNo: "A-001", status: "preparing", grandTotal: 66000, tableCode: "12" });
    const page = await render(createElement(OrderHistoryExperience));
    expect(page.textContent).toContain("A-001");
    expect(page.textContent).not.toContain("B-002");
    expect(page.textContent).toContain("Sedang disiapkan");
    expect(page.querySelector("a")?.getAttribute("href")).toBe(`/order/nostro/status/${uuid(1)}`);
    expect(fetchOrder).toHaveBeenCalledTimes(1);
    expect(fetchOrder).toHaveBeenCalledWith("nostro", uuid(1));
  });

  it("keeps a row whose status could not be read", async () => {
    const now = Date.now();
    rememberOrder(localStorage, { id: uuid(1), slug: "nostro", brand: "Nostro Cafe", orderNo: "A-001", at: now }, now);
    fetchOrder.mockResolvedValue(null);
    const page = await render(createElement(OrderHistoryExperience));
    expect(page.textContent).toContain("A-001");
    expect(page.textContent).toContain("Status belum terbaca");
  });

  it("clears this brand's list after a confirmation", async () => {
    const now = Date.now();
    rememberOrder(localStorage, { id: uuid(1), slug: "nostro", brand: "Nostro Cafe", orderNo: "A-001", at: now }, now);
    rememberOrder(localStorage, { id: uuid(2), slug: "kedai", brand: "Kedai", orderNo: "B-002", at: now }, now);
    fetchOrder.mockResolvedValue(null);
    const page = await render(createElement(OrderHistoryExperience));
    const click = async (label: string) => {
      const button = [...page.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
      await act(async () => button!.click());
    };
    await click("Hapus riwayat di HP ini");
    expect(page.textContent).toContain("A-001");
    await click("Hapus");
    expect(page.textContent).toContain("Belum ada pesanan di HP ini");
    expect(localStorage.getItem("servana-order-history")).toContain("B-002");
  });
});
