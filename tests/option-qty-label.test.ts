import { describe, expect, it } from "vitest";
import { takeUpToLabel } from "@/lib/menu/selection-rule";

describe("Studio option row", () => {
  it("says once as nothing and never more than a guest can take", () => {
    expect(takeUpToLabel(1)).toBeNull();
    expect(takeUpToLabel(3)).toBe("bisa sampai 3×");
    expect(takeUpToLabel(10)).toBe("bisa sampai 10×");
    // A stored 50 (before the cap) reads 10, as the hint on the form does.
    expect(takeUpToLabel(50)).toBe("bisa sampai 10×");
  });
});
