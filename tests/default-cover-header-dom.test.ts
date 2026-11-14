// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";

/* ORD2-15c: the menu header and the welcome screen show the default cover when the store has no cover photo. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/OrderControls", () => ({ LanguageToggle: () => null, ServiceModeChip: () => null, StoreNotice: () => null }));

const { MenuHeader } = await import("@/components/ordering/BrandHeader");
const { WelcomeScreen } = await import("@/components/ordering/WelcomeScreen");

function render(coverUrl: string | null, node: typeof MenuHeader | typeof WelcomeScreen) {
  const tenant = getTenantBySlug("nostro-cafe")!;
  order.value = {
    tenant: { ...tenant, brand: { ...tenant.brand, coverUrl, links: [] } },
    copy: getOrderingCopy("id"),
    locale: "id",
    entry: { canSwitchStore: false, table: null },
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(node as never, { chooseStore: false })));
  return { host, root };
}

describe("default cover on the menu header and the welcome screen (ORD2-15c)", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => cleanup?.());

  it("menu header: no cover photo shows the shorter default cover; a photo keeps the photo", () => {
    const none = render(null, MenuHeader);
    cleanup = () => act(() => none.root.unmount());
    expect(none.host.querySelector(".menu-header__cover--default svg[data-default-art='cover']")).not.toBeNull();
    expect(none.host.querySelector(".menu-header__cover img")).toBeNull();
    cleanup();
    const photo = render("https://example.test/c.jpg", MenuHeader);
    cleanup = () => act(() => photo.root.unmount());
    expect(photo.host.querySelector(".menu-header__cover--default")).toBeNull();
    expect(photo.host.querySelector(".menu-header__cover img")?.getAttribute("src")).toBe("https://example.test/c.jpg");
  });

  it("welcome screen: no cover photo shows the default cover; a photo keeps the photo", () => {
    const none = render(null, WelcomeScreen);
    cleanup = () => act(() => none.root.unmount());
    expect(none.host.querySelector(".welcome__cover svg[data-default-art='cover']")).not.toBeNull();
    cleanup();
    const photo = render("https://example.test/c.jpg", WelcomeScreen);
    cleanup = () => act(() => photo.root.unmount());
    expect(photo.host.querySelector(".welcome__cover svg")).toBeNull();
    expect(photo.host.querySelector(".welcome__cover img")).not.toBeNull();
  });
});
