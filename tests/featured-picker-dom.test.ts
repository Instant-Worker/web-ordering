// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
const { FeaturedPicker } = await import("@/components/admin/FeaturedPicker");

/* ORD2-18a: «Isi dari yang paling laris» previews six dishes and changes nothing until «Pakai daftar ini». */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dishes = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, name: `Menu ${i}`, category: "Kopi", price: "Rp20.000" }));

describe("the best-sellers fill of the featured list", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(FeaturedPicker, {
          action: async (state) => state,
          storeId: "s1",
          dishes,
          initial: ["d7"],
          inherited: false,
          max: 12,
          bestSellers: dishes.map((d) => d.id).slice(0, 7),
        }),
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const saved = () => (host.querySelector('input[name="dishIds"]') as HTMLInputElement).value;

  it("shows the six top dishes first and keeps the list as it was until the merchant confirms", async () => {
    await act(async () => button("Isi dari yang paling laris").click());
    const group = host.querySelector('[role="group"]')!;
    expect([...group.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Menu 0", "Menu 1", "Menu 2", "Menu 3", "Menu 4", "Menu 5"]);
    expect(saved()).toBe('["d7"]');
    await act(async () => button("Batal").click());
    expect(saved()).toBe('["d7"]');
    expect(host.querySelector('[role="group"]')).toBeNull();
  });

  it("replaces the list on «Pakai daftar ini»", async () => {
    await act(async () => button("Isi dari yang paling laris").click());
    await act(async () => button("Pakai daftar ini").click());
    expect(saved()).toBe('["d0","d1","d2","d3","d4","d5"]');
  });
});
