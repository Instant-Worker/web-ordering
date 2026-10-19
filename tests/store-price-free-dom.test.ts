// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StorePriceFields, type StorePriceFieldRow } from "@/components/admin/StorePriceFields";
import { FREE_CONFIRM_LABEL, storeFreeConfirmField } from "@/lib/menu/free-price";

/*
 * "Harga per toko" in the item editor asks "Gratis?" before a store price becomes Rp0, like the
 * item's own price (#433). One tick per store, so the server knows which store confirmed it.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORE = "11111111-1111-4111-8111-111111111111";
const rows = (price: number | null): StorePriceFieldRow[] => [
  { channel: "dine_in", label: "Makan di tempat", price, isAvailable: true },
  { channel: "takeaway", label: "Bawa pulang", price, isAvailable: true },
];

describe("Gratis? in the per-store price grid", () => {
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
    document.body.innerHTML = "";
  });

  const render = (props: { basePrice: number; price: number | null; canPrice?: boolean }) =>
    act(() =>
      root!.render(
        createElement(StorePriceFields, {
          storeId: STORE,
          storeName: "Tebet",
          basePrice: props.basePrice,
          showPrice: true,
          rows: rows(props.price),
          canPrice: props.canPrice ?? true,
          canAvailability: true,
        }),
      ),
    );
  const type = (text: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[name="price:${STORE}"]`)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const tick = () => host.querySelector<HTMLInputElement>(`input[name="${storeFreeConfirmField(STORE)}"]`);

  it("shows the store's tick only while the price reads Rp0", () => {
    render({ basePrice: 25000, price: null });
    expect(tick()).toBeNull();
    type("0");
    expect(tick()).not.toBeNull();
    expect(host.textContent).toContain(FREE_CONFIRM_LABEL);
    type("18000");
    expect(tick()).toBeNull();
  });

  it("does not ask again where the item is already free, or of staff who cannot set prices", () => {
    render({ basePrice: 25000, price: 0 });
    expect(tick()).toBeNull();
    act(() => root!.unmount());
    root = createRoot(host);
    render({ basePrice: 0, price: null });
    type("0");
    expect(tick()).toBeNull();
    act(() => root!.unmount());
    root = createRoot(host);
    render({ basePrice: 25000, price: null, canPrice: false });
    type("0");
    expect(tick()).toBeNull();
  });
});
