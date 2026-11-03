// @vitest-environment happy-dom
/**
 * Kasus uji #416 butir 7: layar pasang Counter menunjuk menu yang tidak ada.
 *
 * "Cabang › (nama cabang) › Perangkat & printer" bukan jalur di Studio: halaman perangkat dibuka dari
 * tab "Kasir" (`StoreTabs` di `src/components/admin/StoreTabs.tsx`), judulnya "Perangkat & printer".
 * Staf yang mengikuti petunjuk lama mencari menu yang tidak ada di sidebar.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const counter = { pair: vi.fn() };
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => counter }));

const { PairScreen } = await import("@/components/counter/Gates");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("layar pasang Counter (#416 butir 7)", () => {
  it("names the Kasir tab, not a \"Perangkat & printer\" menu", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(PairScreen)));
    const lead = host.querySelector(".c-gate-card > p")!.textContent ?? "";
    act(() => root.unmount());
    document.body.innerHTML = "";
    expect(lead).toContain("Kasir");
    expect(lead).not.toContain("Perangkat & printer");
    expect(lead).not.toContain("Toko");
  });
});
