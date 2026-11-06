import { describe, expect, it } from "vitest";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import {
  formatIdr,
  getCartLineTotal,
  getCartTotal,
  resolveSelectedModifierOptions,
  validateModifierSelections,
  repriceCartLines,
  setLineChoices,
  setLineNote,
} from "@/lib/ordering/cart";
import type { CartLine, MenuItem, SelectedModifierOption } from "@/types/ordering";
import { getOrderingCopy } from "@/lib/ordering/copy";

const configurableMenuItem: MenuItem = {
  id: "test-custom-item", tenantId: "tenant_nostro_cafe", categoryId: "test", section: "Foods", name: "Test custom item",
  priceRupiah: 50000, artworkTone: "terracotta", imageSrc: "/test.png", imageAlt: "Test item", imageSource: "GENERATED", hasDishPhoto: true, animationVariant: "drift", available: true,
  modifierGroups: [
    { id: "test-base", name: "Base", helperText: "Choose one", minSelections: 1, maxSelections: 1, modifierOptions: [{ id: "test-a", name: "A", priceDeltaRupiah: 0 }, { id: "test-b", name: "B", priceDeltaRupiah: 0 }] },
    { id: "test-size", name: "Size", helperText: "Choose one", minSelections: 1, maxSelections: 1, modifierOptions: [{ id: "test-regular", name: "Regular", priceDeltaRupiah: 0 }, { id: "test-large", name: "Large", priceDeltaRupiah: 15000 }] },
    { id: "test-extra", name: "Extra", helperText: "Optional", minSelections: 0, maxSelections: 2, modifierOptions: [{ id: "test-addon", name: "Add-on", priceDeltaRupiah: 20000 }] },
  ],
};

describe("IDR money", () => {
  it("formats integer rupiah without decimals", () => {
    expect(formatIdr(65000)).toBe("Rp65.000");
  });

  it("rejects fractional rupiah", () => {
    expect(() => formatIdr(12.5)).toThrow("integer rupiah");
  });
});

describe("modifier rules", () => {
  it("requires each mandatory modifier group", () => {
    expect(validateModifierSelections(configurableMenuItem, {}, getOrderingCopy("id"))).toEqual({
      "test-base": "Pilih 1",
      "test-size": "Pilih 1",
    });
  });

  it("rejects multiple choices in a single-choice group", () => {
    const errors = validateModifierSelections(
      configurableMenuItem,
      { "test-base": ["test-a", "test-b"], "test-size": ["test-regular"] },
      getOrderingCopy("id"),
    );

    expect(errors).toEqual({
      "test-base": "Pilih maksimal 1",
    });
  });
});

describe("cart totals", () => {
  it("includes modifier deltas and quantity", () => {
    const selectedModifierOptions = resolveSelectedModifierOptions(configurableMenuItem, {
      "test-base": ["test-a"],
      "test-size": ["test-large"],
      "test-extra": ["test-addon"],
    });
    const line: CartLine = {
      id: "line_1",
      tenantId: configurableMenuItem.tenantId,
      menuSnapshotId: nostroFixtureMenu.id,
      menuItemId: configurableMenuItem.id,
      menuItemName: configurableMenuItem.name,
      basePriceRupiah: configurableMenuItem.priceRupiah,
      quantity: 2,
      selectedModifierOptions,
      note: "",
    };

    expect(getCartLineTotal(line)).toBe(170000);
    expect(getCartTotal([line])).toBe(170000);
  });
});

describe("Nostro Tebet menu fixture", () => {
  it("keeps the full ESB snapshot renderable", () => {
    expect(nostroFixtureMenu.menuItems).toHaveLength(125);
    expect(nostroFixtureMenu.categories).toHaveLength(19);
    expect(nostroFixtureMenu.menuItems.every((item) => item.imageSrc && item.imageAlt)).toBe(true);
    expect(nostroFixtureMenu.menuItems.filter((item) => item.imageSrc.includes("/menu/generated/"))).toHaveLength(15);
    expect(nostroFixtureMenu.menuItems.filter((item) => item.animatedImageSrc?.endsWith(".gif"))).toHaveLength(5);
  });
});

describe("switching service mode", () => {
  it("reprices the cart from the other mode's menu and keeps lines it does not know", () => {
    const line: CartLine = {
      id: "l1",
      tenantId: "t",
      menuSnapshotId: "dine-in",
      menuItemId: configurableMenuItem.id,
      menuItemName: configurableMenuItem.name,
      basePriceRupiah: 1,
      quantity: 2,
      note: "",
      selectedModifierOptions: resolveSelectedModifierOptions(configurableMenuItem, { "test-base": ["test-a"] }).map((o) => ({ ...o, priceDeltaRupiah: 1 })),
    };
    const unknown: CartLine = { ...line, id: "l2", menuItemId: "gone", basePriceRupiah: 7_000, selectedModifierOptions: [] };
    const takeaway = { ...nostroFixtureMenu, id: "takeaway", menuItems: [configurableMenuItem] };
    const [priced, kept] = repriceCartLines([line, unknown], takeaway);
    const option = configurableMenuItem.modifierGroups[0].modifierOptions.find((o) => o.id === "test-a")!;
    expect(priced).toMatchObject({ menuSnapshotId: "takeaway", basePriceRupiah: configurableMenuItem.priceRupiah });
    expect(priced.selectedModifierOptions[0].priceDeltaRupiah).toBe(option.priceDeltaRupiah);
    expect(kept).toBe(unknown);
  });
});

describe("checkout signature", () => {
  it("follows the cart and service mode only, so a retry after editing the name or phone gets the same order", async () => {
    const { cartSignature } = await import("@/lib/ordering/guest-order");
    const a = cartSignature("TAKEAWAY", []);
    expect(cartSignature("TAKEAWAY", [])).toBe(a);
    expect(cartSignature("DINE_IN", [])).not.toBe(a);
  });
});

describe("changing a line's note from the cart (#367)", () => {
  const base: CartLine = {
    id: "a",
    tenantId: configurableMenuItem.tenantId,
    menuSnapshotId: nostroFixtureMenu.id,
    menuItemId: configurableMenuItem.id,
    menuItemName: configurableMenuItem.name,
    basePriceRupiah: configurableMenuItem.priceRupiah,
    quantity: 1,
    selectedModifierOptions: [],
    note: "Tidak pedas",
  };

  it("sets the note, trimmed, and leaves the other lines alone", () => {
    const other = { ...base, id: "b", note: "Saus dipisah" };
    expect(setLineNote([base, other], "a", "  Es sedikit ")).toEqual([{ ...base, note: "Es sedikit" }, other]);
  });

  it("makes one line of two that become the same, keeping the dish's quantity", () => {
    const plain = { ...base, id: "b", note: "", quantity: 2 };
    expect(setLineNote([base, plain], "a", "")).toEqual([{ ...plain, quantity: 3 }]);
  });

  it("changes nothing for an unknown line or the same note", () => {
    const lines = [base];
    expect(setLineNote(lines, "zzz", "x")).toBe(lines);
    expect(setLineNote(lines, "a", "Tidak pedas ")).toBe(lines);
  });
});

describe("changing a line's choices from the cart (UI v2, ORD2-12e)", () => {
  const pick = (id: string, extra: Partial<SelectedModifierOption> = {}): SelectedModifierOption => ({
    modifierGroupId: "g", modifierGroupName: "Base", modifierOptionId: id, modifierOptionName: id, priceDeltaRupiah: 0, ...extra,
  });
  const line = (id: string, selected: SelectedModifierOption[], quantity = 1): CartLine => ({
    id, tenantId: configurableMenuItem.tenantId, menuSnapshotId: nostroFixtureMenu.id, menuItemId: configurableMenuItem.id,
    menuItemName: configurableMenuItem.name, basePriceRupiah: configurableMenuItem.priceRupiah, quantity, selectedModifierOptions: selected, note: "",
  });

  it("replaces the choices and keeps quantity, note and the other lines", () => {
    const a = { ...line("a", [pick("test-a")], 2), note: "Tanpa es" };
    const other = line("b", [pick("test-b")]);
    const result = setLineChoices([a, other], "a", [pick("test-b", { quantity: 2 })]);
    expect(result).toEqual([{ ...a, selectedModifierOptions: [pick("test-b", { quantity: 2 })] }, other]);
  });

  it("makes one line of two that become the same, keeping the dish's quantity", () => {
    const a = line("a", [pick("test-a")], 2);
    const b = line("b", [pick("test-b")], 3);
    expect(setLineChoices([a, b], "a", [pick("test-b")])).toEqual([{ ...b, quantity: 5 }]);
  });

  it("changes nothing for an unknown line or the same choices", () => {
    const lines = [line("a", [pick("test-a")])];
    expect(setLineChoices(lines, "zzz", [])).toBe(lines);
    expect(setLineChoices(lines, "a", [pick("test-a")])).toBe(lines);
  });
});
