// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/*
 * The test-mode banner (ADR-058) on the guest pages (#507, item 4). A browser that once opened "Coba
 * pesan sebagai tamu" keeps the test cookie after the pass ends. On a status page, the order a guest
 * looks at is a real order (or none), so "Mode uji sudah berakhir" there reads as the answer to "where
 * is my order" instead of "Pesanan tidak ditemukan". The ended banner stays on the pages where an order
 * is placed, which is what it guards; the "on" banner shows everywhere, a test order's status included.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ path: "/order/nostro-cafe/menu", testMode: undefined as "on" | "ended" | undefined }));
vi.mock("next/navigation", () => ({ usePathname: () => state.path }));
vi.mock("@/components/ordering/OrderProvider", async () => {
  const { getTenantBySlug: tenantOf } = await import("@/lib/tenancy/config");
  const { getOrderingCopy: copyOf } = await import("@/lib/ordering/copy");
  return { useUiVersion: () => "classic" as const, useOrder: () => ({ tenant: { ...tenantOf("nostro-cafe")!, testMode: state.testMode }, copy: copyOf("id") }) };
});

const { TestModeBanner } = await import("@/components/ordering/TestModeBanner");
const copy = getOrderingCopy("id");

describe("test-mode banner", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host.remove();
  });
  const show = (path: string, testMode: "on" | "ended" | undefined) => {
    state.path = path;
    state.testMode = testMode;
    act(() => root!.render(createElement(TestModeBanner)));
    return host.textContent ?? "";
  };

  it("does not say test mode ended on an order's status page (#507)", () => {
    expect(show("/order/nostro-cafe/status/4e0d0000-0000-4000-8000-000000000999", "ended")).not.toContain(copy.testModeEnded);
  });

  it("still says test mode ended where an order is placed, so a test is never sent as a real order", () => {
    for (const page of ["menu", "cart", "checkout"]) {
      expect(show(`/order/nostro-cafe/${page}`, "ended")).toContain(copy.testModeEnded);
    }
  });

  it("still marks a test order's status page while the pass is on", () => {
    expect(show("/order/nostro-cafe/status/4e0d0000-0000-4000-8000-000000000999", "on")).toContain(copy.testModeOn);
  });
});
