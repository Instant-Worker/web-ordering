import { describe, expect, it } from "vitest";
import { quickChipItems } from "@/lib/ordering/quick-chips";
import type { MenuItem } from "@/types/ordering";

const item = (id: string, available = true) => ({ id, name: id, available }) as MenuItem;
const menuItems = [item("a"), item("b", false), item("c"), item("d"), item("e")];

describe("quick chips of Kak Servi (ROB-11)", () => {
  it("shows no chip without sales data", () => {
    expect(quickChipItems({ menuItems })).toEqual([]);
    expect(quickChipItems({ menuItems, topSellerItemIds: [] })).toEqual([]);
  });
  it("keeps the order of the best sellers and stops at three", () => {
    expect(quickChipItems({ menuItems, topSellerItemIds: ["e", "a", "d", "c"] }).map((i) => i.id)).toEqual(["e", "a", "d"]);
  });
  it("skips a dish that is not available, and the next one takes its place", () => {
    expect(quickChipItems({ menuItems, topSellerItemIds: ["a", "b", "c", "d"] }).map((i) => i.id)).toEqual(["a", "c", "d"]);
  });
  it("skips an id that is not on this menu", () => {
    expect(quickChipItems({ menuItems, topSellerItemIds: ["zzz", "a"] }).map((i) => i.id)).toEqual(["a"]);
  });
});
