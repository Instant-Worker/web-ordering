// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { rememberOrder } from "@/lib/ordering/order-history";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
const push = vi.hoisted(() => vi.fn());
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push }) }));
const fetchOrder = vi.hoisted(() => vi.fn());
const fetchReorder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ordering/guest-order", async (original) => ({ ...(await original<object>()), fetchOrder, fetchReorder }));

const { OrderHistoryExperience, HistoryButton } = await import("@/components/ordering/OrderHistoryExperience");

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  fetchOrder.mockReset();
  fetchReorder.mockReset();
  push.mockReset();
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

  describe("Pesan lagi", () => {
    const dish = (id: string, name: string, available = true) => ({ id, name, available, priceRupiah: 20000, modifierGroups: [] });
    const setup = async (menuItems: ReturnType<typeof dish>[], saved: unknown, storeId = "s1") => {
      const now = Date.now();
      rememberOrder(localStorage, { id: uuid(1), slug: "nostro", brand: "Nostro Cafe", orderNo: "A-001", at: now }, now);
      fetchOrder.mockResolvedValue({ id: uuid(1), orderNo: "A-001", status: "completed", grandTotal: 40000, tableCode: null });
      fetchReorder.mockResolvedValue(saved);
      const added: unknown[][] = [];
      order.value = {
        ...order.value,
        tenant: { slug: "nostro", name: "Nostro Cafe", id: "t1" },
        menu: { id: "m1", menuItems },
        entry: { storeId: "s1" },
        addCartLines: (lines: unknown[]) => {
          added.push(lines);
          return [];
        },
      };
      const page = await render(createElement(OrderHistoryExperience));
      const tap = async () => {
        await act(async () => (page.querySelector("button.history-again") as HTMLButtonElement).click());
        await act(async () => undefined);
      };
      return { page, tap, added, storeId };
    };
    const line = (dishId: string, name: string) => ({ dishId, name, qty: 2, note: null, options: [] });

    it("fills the cart and goes to the Pesanan page when everything is still on the menu", async () => {
      const { tap, added } = await setup([dish("d1", "Kopi")], { storeId: "s1", lines: [line("d1", "Kopi")] });
      await tap();
      expect(added).toHaveLength(1);
      expect((added[0][0] as { quantity: number }).quantity).toBe(2);
      expect(push).toHaveBeenCalledWith("/order/nostro/checkout");
    });

    it("adds what fits, names what does not and says what to do, and waits for the guest", async () => {
      const { page, tap, added } = await setup([dish("d1", "Kopi"), dish("d2", "Roti", false)], { storeId: "s1", lines: [line("d1", "Kopi"), line("d2", "Roti"), line("d3", "Teh")] });
      await tap();
      expect(added[0]).toHaveLength(1);
      expect(push).not.toHaveBeenCalled();
      const notice = page.querySelector(".history-again-notice")!;
      expect(notice.textContent).toContain("1 menu sudah masuk keranjang");
      expect(notice.textContent).toContain("Roti: sedang habis.");
      expect(notice.textContent).toContain("Teh: sudah tidak ada di menu.");
      await act(async () => ([...notice.querySelectorAll("button")].find((b) => b.textContent === "Lanjut ke Pesanan") as HTMLButtonElement).click());
      expect(push).toHaveBeenCalledWith("/order/nostro/checkout");
    });

    it("leaves the cart alone when nothing can be ordered, with no way to continue", async () => {
      const { page, tap } = await setup([dish("d2", "Roti", false)], { storeId: "s1", lines: [line("d2", "Roti")] });
      await tap();
      const notice = page.querySelector(".history-again-notice")!;
      expect(notice.textContent).toContain("Tidak ada menu dari pesanan ini yang bisa dipesan sekarang. Keranjangmu tidak berubah.");
      expect(notice.textContent).not.toContain("Lanjut ke Pesanan");
    });

    it("does not carry an order from another branch into this one, and says when the order cannot be read", async () => {
      const other = await setup([dish("d1", "Kopi")], { storeId: "s2", lines: [line("d1", "Kopi")] });
      await other.tap();
      expect(other.added).toHaveLength(0);
      expect(other.page.querySelector(".history-again-notice")?.textContent).toContain("dibuat di cabang lain");
      await act(async () => root?.unmount());
      host.remove();
      const unread = await setup([dish("d1", "Kopi")], null);
      await unread.tap();
      expect(unread.added).toHaveLength(0);
      expect(unread.page.querySelector(".history-again-notice")?.textContent).toContain("belum bisa dibaca");
    });
  });
});
