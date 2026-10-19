// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscountRows, type DiscountRow } from "@/components/counter/DiscountRows";
import { rupiah } from "@/components/counter/format";

/*
 * A discount on a saved order can be taken off again from the order sheet (#413, QA round 2,
 * T-CTR-5-15): "Hapus" on each manual discount while the order can change and is unpaid. Promos and
 * member vouchers offer nothing; who may remove one stays the server's call.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const manual: DiscountRow = { id: "d1", name: "Diskon 5%", amount: 650, reason: "Pelanggan tetap", manual: true };
const promo: DiscountRow = { id: "d2", name: "Promo Senin", amount: 2_000, reason: null, manual: false };

describe("the order sheet's discount rows", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function show(props: { discounts: DiscountRow[]; removable: boolean; onRemove?: (d: DiscountRow) => void }) {
    const host = document.createElement("dl");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(DiscountRows, { busy: false, onRemove: props.onRemove ?? (() => undefined), ...props })));
    return host;
  }

  it("offers \"Hapus\" on a manual discount of an unpaid order, and removes that one", () => {
    const onRemove = vi.fn();
    const host = show({ discounts: [manual, promo], removable: true, onRemove });
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Hapus diskon Diskon 5%"]);
    act(() => buttons[0].click());
    expect(onRemove).toHaveBeenCalledWith(manual);
    expect(host.querySelector("dd")!.textContent).toContain(`−${rupiah(650)}`);
  });

  it("offers nothing on a paid or closed order", () => {
    const host = show({ discounts: [manual], removable: false });
    expect(host.querySelector("button")).toBeNull();
  });

  it("offers nothing when the server does not say the discount is manual", () => {
    const host = show({ discounts: [{ id: "d3", name: "Diskon", amount: 1_000, reason: null }], removable: true });
    expect(host.querySelector("button")).toBeNull();
  });
});
