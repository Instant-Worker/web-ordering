import { describe, expect, it } from "vitest";
import { chatQtyLimit, planChatQuantity } from "@/lib/ordering/kak-servi-qty";
import type { CartLine } from "@/types/ordering";

const line = (id: string, menuItemId: string, quantity: number) => ({ id, menuItemId, quantity }) as CartLine;

describe("Kak Servi quantities (#1408)", () => {
  it("uses the store's maximum, and never more than the order's own", () => {
    expect(chatQtyLimit(20)).toBe(20);
    expect(chatQtyLimit(undefined)).toBe(50);
    expect(chatQtyLimit(80)).toBe(50);
  });

  it("refuses a quantity over the store's maximum instead of saying the cart changed", () => {
    expect(planChatQuantity([], "tea", 21, 20)).toBe("over");
    expect(planChatQuantity([], "tea", 30, 20)).toBe("over");
    expect(planChatQuantity([], "tea", 20, 20)).toBe("confirm");
    expect(planChatQuantity([line("a", "tea", 5)], "tea", 16, 20)).toBe("over");
  });

  it("makes the cart take a small number and asks the guest to confirm a big one", () => {
    expect(planChatQuantity([], "tea", 2, 20)).toBe("apply");
    expect(planChatQuantity([], "tea", 9, 20)).toBe("apply");
    expect(planChatQuantity([], "tea", 13, undefined)).toBe("confirm");
  });

  it("does not count the line a 'make it N' replaces twice", () => {
    expect(planChatQuantity([line("a", "tea", 15)], "tea", 18, 20, "a")).toBe("confirm");
    expect(planChatQuantity([line("a", "tea", 15)], "tea", 18, 20)).toBe("over");
    expect(planChatQuantity([line("a", "tea", 15), line("b", "mie", 3)], "mie", 4, 20, "b")).toBe("apply");
  });
});
