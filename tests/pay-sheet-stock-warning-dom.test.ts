// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PayWarning } from "@/components/counter/PaySheet";
import { stockShortWarning } from "@/lib/counter/stock-warning";

/*
 * PM, #442 (option A): a guest order that waited for its payment at the counter holds no stock, so a dish
 * may sell out meanwhile. "Terima bayar" then says so before the money is taken, and never blocks it.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the stock warning before payment (#442)", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("names the short dishes in the PM's words", () => {
    expect(stockShortWarning(["Kopi Uji"])).toBe("Stok Kopi Uji sudah habis. Tawarkan ganti atau batalkan item dulu.");
    expect(stockShortWarning(["Croissant", "Kopi Uji", "Teh"])).toBe("Stok Croissant, Kopi Uji dan Teh sudah habis. Tawarkan ganti atau batalkan item dulu.");
    expect(stockShortWarning([])).toBeNull();
    expect(stockShortWarning(undefined)).toBeNull();
  });

  it("is a status line, not an alert or a button, so the payment goes on", () => {
    act(() => root.render(createElement(PayWarning, { text: stockShortWarning(["Kopi Uji"]) })));
    const line = host.querySelector("[role=status]");
    expect(line?.textContent).toBe("Stok Kopi Uji sudah habis. Tawarkan ganti atau batalkan item dulu.");
    expect(host.querySelector("[role=alert], button")).toBeNull();
    act(() => root.render(createElement(PayWarning, { text: null })));
    expect(host.textContent).toBe("");
  });
});
