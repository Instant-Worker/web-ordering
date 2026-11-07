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

const { MenuExperience } = await import("@/components/ordering/MenuExperience");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ORD2-18a-2: the menu's recommendation row follows the cart, with an honest reason on each card. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
const item = (id: string, name: string): MenuItem => ({ ...base, id, name, available: true, modifierGroups: [], hasDishPhoto: false, categoryId: base.categoryId });
const coffee = item("dish-coffee", "Kopi Susu");
const bread = item("dish-roti", "Roti Bakar");
const soldOut = { ...item("dish-habis", "Kue Habis"), available: false };
const featuredDish = item("dish-unggulan", "Unggulan Toko");
const menu = { ...nostroFixtureMenu, menuItems: [coffee, bread, soldOut, featuredDish], featuredMenuItemIds: [featuredDish.id] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const line = (dish: MenuItem): Omit<CartLine, "id"> => ({
  tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: dish.id, menuItemName: dish.name, basePriceRupiah: dish.priceRupiah, quantity: 1, selectedModifierOptions: [], note: "",
});

describe("the menu's recommendation row", () => {
  let root: Root;
  let host: HTMLElement;
  let reply: { offers: unknown[] } | null;
  let posts: Record<string, unknown>[];
  const seen: { current: ReturnType<typeof useOrder> | null } = { current: null };
  function Probe() {
    const value = useOrder();
    useEffect(() => {
      seen.current = value;
    });
    return null;
  }
  const wait = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 600))));

  beforeEach(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    posts = [];
    reply = { offers: [{ impressionId: "i1", recoSource: "pairing", dishId: bread.id }, { impressionId: "i2", recoSource: "popular", dishId: soldOut.id }] };
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).endsWith("/suggestions")) return new Response("{}", { status: 404 });
        posts.push(JSON.parse(String(init?.body)));
        return reply ? new Response(JSON.stringify(reply), { status: 200 }) : new Response("{}", { status: 500 });
      }),
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(Probe), createElement(MenuExperience))));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const heading = () => host.querySelector("#featured-heading")?.textContent;
  const names = () => [...host.querySelectorAll(".featured-card strong")].map((el) => el.textContent);

  it("shows the store's featured dishes while the cart is empty, and asks the server for nothing", async () => {
    await wait();
    expect(heading()).toBe("Rekomendasi");
    expect(names()).toEqual(["Unggulan Toko"]);
    expect(host.querySelector(".featured-card__badge")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("follows the cart: the server's picks with a reason each, sold-out dishes left out", async () => {
    await act(async () => seen.current!.addCartLine(line(coffee)));
    await wait();
    expect(posts[0]).toMatchObject({ placement: "dish", lines: [{ dishId: "dish-coffee", qty: 1, optionIds: [] }] });
    expect(heading()).toBe("Cocok dengan pesananmu");
    expect(names()).toEqual(["Roti Bakar"]);
    expect(host.querySelector(".featured-card__badge")?.textContent).toBe("Sering dipesan bareng");
    expect(host.querySelector(".featured-card__open")?.getAttribute("aria-label")).toContain("Sering dipesan bareng");
  });

  it("falls back to the featured dishes when the server has no picks or fails, and when the cart is emptied", async () => {
    reply = { offers: [] };
    await act(async () => seen.current!.addCartLine(line(coffee)));
    await wait();
    expect(heading()).toBe("Rekomendasi");
    reply = null;
    await act(async () => seen.current!.addCartLine(line(bread)));
    await wait();
    expect(names()).toEqual(["Unggulan Toko"]);
    reply = { offers: [{ impressionId: "i1", recoSource: "popular", dishId: bread.id }] };
    const added = seen.current!.cart.lines.map((l) => l.id);
    await act(async () => added.forEach((id) => seen.current!.updateLineQuantity(id, 0)));
    await wait();
    expect(heading()).toBe("Rekomendasi");
  });

  it("reports a dish of the row as accepted when it goes into the cart, and keeps the id in the tab for the order", async () => {
    await act(async () => seen.current!.addCartLine(line(coffee)));
    await wait();
    posts.length = 0;
    await act(async () => seen.current!.addCartLine(line(bread)));
    await wait();
    expect(posts).toContainEqual({ impressionId: "i1", outcome: "accepted" });
    expect(posts.filter((post) => post.outcome === "accepted")).toHaveLength(1);
    expect(JSON.parse(window.sessionStorage.getItem("servana.nostro-cafe.offer.accepted")!)).toEqual(["i1"]);
  });

  it("counts a dish as shown once per visit: a changed quantity asks again with the dishes already counted", async () => {
    await act(async () => seen.current!.addCartLine(line(coffee)));
    await wait();
    expect(posts[0].counted).toEqual([]);
    expect(JSON.parse(window.sessionStorage.getItem("servana.nostro-cafe.offer.picked")!)).toEqual(["dish-roti:i1", "dish-habis:i2"]);
    // The server counts nothing new and answers without an id; the row keeps the first impression's id.
    reply = { offers: [{ impressionId: null, recoSource: "pairing", dishId: bread.id }] };
    const id = seen.current!.cart.lines[0].id;
    await act(async () => seen.current!.updateLineQuantity(id, 2));
    await wait();
    expect(posts[1]).toMatchObject({ placement: "dish", lines: [{ dishId: "dish-coffee", qty: 2 }], counted: ["dish-roti", "dish-habis"] });
    expect(names()).toEqual(["Roti Bakar"]);
    posts.length = 0;
    await act(async () => seen.current!.addCartLine(line(bread)));
    await wait();
    expect(posts).toContainEqual({ impressionId: "i1", outcome: "accepted" });
  });

  it("does not report a dish that is not in the row, nor the same impression twice", async () => {
    await act(async () => seen.current!.addCartLine(line(coffee)));
    await wait();
    posts.length = 0;
    await act(async () => seen.current!.addCartLine(line(featuredDish)));
    await wait();
    expect(posts.filter((post) => post.outcome === "accepted")).toEqual([]);
    await act(async () => seen.current!.addCartLine(line(bread)));
    await wait();
    const id = seen.current!.cart.lines.find((l) => l.menuItemId === bread.id)!.id;
    await act(async () => seen.current!.updateLineQuantity(id, 0));
    await act(async () => seen.current!.addCartLine(line(bread)));
    await wait();
    expect(posts.filter((post) => post.outcome === "accepted")).toHaveLength(1);
  });
});
