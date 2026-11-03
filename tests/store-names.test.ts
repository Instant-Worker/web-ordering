import { describe, expect, it } from "vitest";
import { distinctStoreNames } from "@/lib/stores/names";

describe("distinctStoreNames (#416)", () => {
  it("adds the code only to stores that share a name", () => {
    const names = distinctStoreNames([
      { id: "a", name: "Kemang", code: "KEMANG" },
      { id: "b", name: "Kemang", code: "KEMANG-2" },
      { id: "c", name: "Tebet", code: "TEBET" },
    ]);
    expect(names.get("a")).toBe("Kemang (KEMANG)");
    expect(names.get("b")).toBe("Kemang (KEMANG-2)");
    expect(names.get("c")).toBe("Tebet");
  });
});
