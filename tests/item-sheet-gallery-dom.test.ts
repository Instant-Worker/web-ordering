// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ORD2-12b: the swipeable gallery shows for a dish with several photos; a dish with one keeps the cover photo. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("item sheet photo", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render(withGallery: boolean) {
    const tenant = getTenantBySlug("nostro-cafe")!;
    const base = nostroFixtureMenu.menuItems.find((item) => item.available && item.hasDishPhoto)!;
    const item: MenuItem = {
      ...base,
      images: withGallery
        ? [
            { still: "/a.webp", alt: "A" },
            { still: "/b.webp", alt: "B" },
          ]
        : undefined,
    };
    const menu = { ...nostroFixtureMenu, menuItems: [item] };
    const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(ItemSheet, { menu, item, onClose() {} }))));
  }

  it("shows the gallery for a dish with several photos", async () => {
    await render(true);
    expect(host.querySelector(".dish-gallery")).not.toBeNull();
    expect(host.querySelectorAll(".dish-gallery__slide")).toHaveLength(2);
  });

  it("keeps the single cover photo for a dish without a gallery", async () => {
    await render(false);
    expect(host.querySelector(".dish-gallery")).toBeNull();
    expect(host.querySelector(".preview-artwork--hero")).not.toBeNull();
  });
});
