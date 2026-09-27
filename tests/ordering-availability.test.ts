import { describe, expect, it } from "vitest";
import { orderingBlock } from "@/lib/ordering/availability";
import { getOrderingCopy } from "@/lib/ordering/copy";

describe("orderingBlock", () => {
  it("lets guests order when the store is open for orders", () => {
    expect(orderingBlock({ mode: "order", open: true })).toBeNull();
  });

  it("names why guests cannot order", () => {
    expect(orderingBlock({ mode: "order", open: false, reason: "paused" })).toBe("paused");
    expect(orderingBlock({ mode: "order", open: false, reason: "closed_day" })).toBe("closed_day");
    expect(orderingBlock({ mode: "order", open: false, reason: "outside_hours" })).toBe("outside_hours");
  });

  it("treats the e-menu as view only even while the store is open", () => {
    expect(orderingBlock({ mode: "view_only", open: true })).toBe("view_only");
    expect(orderingBlock({ mode: "view_only", open: false, reason: "paused" })).toBe("view_only");
  });

  it("falls back to closed when the reason is missing", () => {
    expect(orderingBlock({ mode: "order", open: false })).toBe("outside_hours");
  });

  it("has a notice in both languages for every block", () => {
    for (const locale of ["id", "en"] as const) {
      const copy = getOrderingCopy(locale);
      for (const block of ["view_only", "paused", "closed_day", "outside_hours"] as const) {
        expect(copy.storeNotice[block].title.length).toBeGreaterThan(0);
        expect(copy.storeNotice[block].body.length).toBeGreaterThan(0);
      }
    }
  });
});
