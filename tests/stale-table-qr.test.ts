// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderEntry } from "@/types/ordering";

/*
 * #647: a table QR that no longer resolves used to redirect (#645) to the store's plain link, where the guest
 * ordered without a table. The guest pages now stop on the sentence and offer no way to order from there.
 * The store and mode links keep #645 / #409: they redirect to the plain link, which asks the guest to choose.
 */

const page = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/order/page-data", () => ({ getOrderPage: async () => page.current, getGuestBanners: async () => [] }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error("not-found");
  },
}));

const { StaleTableQr } = await import("@/components/ordering/StaleTableQr");
const { CartExperience } = await import("@/components/ordering/CartExperience");
const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
const { default: MenuPage } = await import("@/app/order/[tenantSlug]/(order)/menu/page");
const { default: CartPage } = await import("@/app/order/[tenantSlug]/(order)/cart/page");
const { default: CheckoutPage } = await import("@/app/order/[tenantSlug]/(order)/checkout/page");
const { default: StoresPage } = await import("@/app/order/[tenantSlug]/(order)/stores/page");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SENTENCE = "QR meja ini sudah tidak aktif. Minta QR baru ke kasir.";
const params = { params: Promise.resolve({ tenantSlug: "nostro-cafe" }) };
const dead = { staleChoice: true, staleTable: true, needsStoreChoice: false };
const outcome = async (run: () => Promise<unknown>) => {
  try {
    return await run();
  } catch (error) {
    return (error as Error).message;
  }
};
const typeOf = (node: unknown) => (node as { type?: unknown } | null)?.type;

describe("the guest pages on a dead table QR (#647)", () => {
  it("stop on the notice at the menu, the cart, checkout and the store picker", async () => {
    page.current = { ...dead, entry: { canSwitchStore: true } };
    expect(typeOf(await MenuPage(params))).toBe(StaleTableQr);
    expect(typeOf(await CartPage(params))).toBe(StaleTableQr);
    expect(typeOf(await CheckoutPage(params))).toBe(StaleTableQr);
    expect(typeOf(await StoresPage({ ...params, searchParams: Promise.resolve({}) }))).toBe(StaleTableQr);
  });

  it("stop on the notice at the table bill too, and leave a live entry on the bill (#662)", async () => {
    const { TableBillExperience } = await import("@/components/ordering/TableService");
    const { default: BillPage } = await import("@/app/order/[tenantSlug]/(order)/bill/page");
    page.current = { ...dead, entry: {} };
    expect(typeOf(await BillPage(params))).toBe(StaleTableQr);
    page.current = { staleChoice: false, staleTable: false, needsStoreChoice: false };
    expect(typeOf(await BillPage(params))).toBe(TableBillExperience);
  });

  it("say one sentence everywhere: the server refusals, the pages and the table service errors", async () => {
    const { TABLE_UNAVAILABLE_MESSAGE } = await import("@/server/order/menu");
    const { getOrderingCopy } = await import("@/lib/ordering/copy");
    for (const locale of ["id", "en"] as const) {
      const copy = getOrderingCopy(locale);
      expect(copy.tableService.error.table_unavailable).toBe(copy.orderError.table_unavailable);
    }
    expect(getOrderingCopy("id").orderError.table_unavailable).toBe(TABLE_UNAVAILABLE_MESSAGE);
  });

  it("leave a live entry on the cart and checkout", async () => {
    page.current = { staleChoice: false, staleTable: false, needsStoreChoice: false };
    expect(typeOf(await CartPage(params))).toBe(CartExperience);
    expect(typeOf(await CheckoutPage(params))).toBe(CheckoutExperience);
  });

  it("keep #645 / #409 for a stale store or mode link: back to the plain link, never the notice", async () => {
    page.current = { staleChoice: true, staleTable: false, needsStoreChoice: false };
    expect(await outcome(() => MenuPage(params))).toBe("redirect:/order/nostro-cafe");
  });

  describe("the notice", () => {
    let root: Root | null = null;
    let host: HTMLElement;
    const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };

    beforeEach(() => {
      window.localStorage.clear();
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
      host = document.createElement("div");
      document.body.append(host);
    });
    afterEach(async () => {
      await act(async () => root?.unmount());
      root = null;
      document.body.innerHTML = "";
      vi.unstubAllGlobals();
    });

    it("says what to do in one sentence and links nowhere to order", async () => {
      const tenant = getTenantBySlug("nostro-cafe")!;
      const props = { tenant, menu: nostroFixtureMenu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
      root = createRoot(host);
      await act(async () => root!.render(createElement(OrderProvider, props, createElement(StaleTableQr))));
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(SENTENCE);
      expect(host.querySelector("a[href]")).toBeNull();
      expect(host.querySelector("h1")?.textContent).toBe(tenant.name);
      // The language button reads "ID EN", not "IDEN", and its name holds that text (axe label-content-name-mismatch, #668).
      const toggle = host.querySelector("button.language-toggle")!;
      expect(toggle.textContent).toBe("ID EN");
      expect(toggle.getAttribute("aria-label")).toContain(toggle.textContent);
    });
  });
});
