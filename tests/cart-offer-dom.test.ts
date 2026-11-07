// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CartLine, MenuItem, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));

const { CartExperience } = await import("@/components/ordering/CartExperience");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ORD2-18b: the cart shows one server-picked add-on offer, answers it, and never blocks checkout. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
const inCart: MenuItem = { ...base, id: "dish-coffee", name: "Kopi Susu", modifierGroups: [], hasDishPhoto: false };
const offered: MenuItem = { ...base, id: "dish-roti", name: "Roti Bakar", priceRupiah: 18000, modifierGroups: [], hasDishPhoto: false };
const menu = { ...nostroFixtureMenu, menuItems: [inCart, offered] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const line = (item: MenuItem): Omit<CartLine, "id"> => ({
  tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: item.id, menuItemName: item.name, basePriceRupiah: item.priceRupiah, quantity: 1, selectedModifierOptions: [], note: "",
});
const offer = { impressionId: "11111111-1111-4111-8111-111111111111", recoSource: "pairing", dishId: offered.id, headline: "Pas dengan kopinya" };

describe("the cart offer", () => {
  let root: Root;
  let host: HTMLElement;
  let posts: Record<string, unknown>[];
  const seen: { current: ReturnType<typeof useOrder> | null } = { current: null };
  function Probe() {
    const value = useOrder();
    useEffect(() => {
      seen.current = value;
    });
    return null;
  }

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    posts = [];
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).endsWith("/suggestions")) return new Response("{}", { status: 404 });
        const body = JSON.parse(String(init?.body));
        posts.push(body);
        return new Response(JSON.stringify(body.placement ? { offer } : { ok: true }), { status: 200 });
      }),
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render() {
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(Probe), createElement(CartExperience))));
    await act(async () => seen.current!.addCartLine(line(inCart)));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
  }

  it("shows one offer with its honest reason, asking the server with the dishes in the cart only", async () => {
    await render();
    const card = host.querySelector(".cart-offer");
    expect(card?.textContent).toContain("Sering dipesan bareng");
    expect(card?.textContent).toContain("Roti Bakar");
    expect(card?.textContent).toContain("Pas dengan kopinya");
    expect(posts[0]).toMatchObject({ placement: "cart", lines: [{ dishId: "dish-coffee", qty: 1, optionIds: [] }] });
    expect(posts[0].channel).toMatch(/^(dine_in|takeaway)$/);
    expect(card?.getAttribute("aria-label")).toBe("Tawaran untuk pesananmu");
    // One block of suggestions, not two.
    expect(host.querySelector(".pairing-section")).toBeNull();
  });

  it("records a refusal, hides the offer, and keeps the cart as it was", async () => {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>(".cart-offer__no")!.click());
    expect(posts).toContainEqual({ impressionId: offer.impressionId, outcome: "dismissed" });
    expect(host.querySelector(".cart-offer")).toBeNull();
    expect(seen.current!.cart.lines).toHaveLength(1);
  });

  it("records the acceptance when the offered dish lands in the cart and shows a one-line confirmation", async () => {
    await render();
    await act(async () => seen.current!.addCartLine(line(offered)));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
    expect(posts).toContainEqual({ impressionId: offer.impressionId, outcome: "accepted" });
    expect(host.querySelector(".cart-offer--done")?.textContent).toBe("Roti Bakar ditambahkan ke pesananmu");
  });

  it("drops the confirmation when the guest takes the dish out of the cart again", async () => {
    await render();
    await act(async () => seen.current!.addCartLine(line(offered)));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
    const added = seen.current!.cart.lines.find((l) => l.menuItemId === offered.id)!;
    await act(async () => seen.current!.updateLineQuantity(added.id, 0));
    expect(host.querySelector(".cart-offer--done")).toBeNull();
  });
});
