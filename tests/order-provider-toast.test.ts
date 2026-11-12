// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrderProvider, useOrder } from "@/components/ordering/OrderProvider";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { OrderEntry } from "@/types/ordering";

/*
 * The toast timer (#1260): a toast still showing when the provider unmounts must not leave its 3.2 s
 * timer behind. In the suite that timer fired after the DOM environment was torn down, `setState` read
 * `window`, and vitest failed a run in which every test had passed.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null, maxQtyPerItem: 10 };
const props = { tenant, menu: nostroFixtureMenu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

const seen: { current: ReturnType<typeof useOrder> | null } = { current: null };
function Probe() {
  const value = useOrder();
  useEffect(() => {
    seen.current = value;
  });
  return null;
}

let root: Root | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  root = null;
});

describe("OrderProvider toast timer (#1260)", () => {
  it("clears a pending toast timer when it unmounts", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(OrderProvider, props, createElement(Probe)));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const set = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    await act(async () => seen.current!.showToast("hello"));
    const timer = set.mock.results.at(-1)!.value;

    await act(async () => root!.unmount());

    expect(clear).toHaveBeenCalledWith(timer);
  });
});
