import { describe, expect, it } from "vitest";
import { takeUpToLabel } from "@/lib/menu/selection-rule";
import { MAX_FLAT_OPTIONS_PER_DISH, POS_MENU_NOTES_TITLE } from "@/server/pos/flatten";

describe("Studio option row", () => {
  it("says once as nothing and never more than a guest can take", () => {
    expect(takeUpToLabel(1)).toBeNull();
    expect(takeUpToLabel(3)).toBe("bisa sampai 3×");
    expect(takeUpToLabel(10)).toBe("bisa sampai 10×");
    // A stored 50 (before the cap) reads 10, as the hint on the form does.
    expect(takeUpToLabel(50)).toBe("bisa sampai 10×");
  });
});

describe("POS menu notes heading", () => {
  it("does not call a size warning a rule that could not be saved, since the menu is still sent", () => {
    expect(POS_MENU_NOTES_TITLE).not.toMatch(/tidak bisa disimpan/);
    expect(POS_MENU_NOTES_TITLE).toMatch(/tetap terkirim/);
    expect(MAX_FLAT_OPTIONS_PER_DISH).toBe(500);
  });
});
