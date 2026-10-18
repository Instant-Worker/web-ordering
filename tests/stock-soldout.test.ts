import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SoldOutSwitch, settleFlip } from "@/components/admin/SoldOutSwitch";
import { soldOutEmptyText } from "@/lib/studio/soldout";
import { stockPageAccess } from "@/server/menu/stock-access";
import { STARTER_ROLES } from "@/server/staff/roles";

const role = (name: string) => ({ permissions: new Set(STARTER_ROLES.find((r) => r.name === name)!.permissions) });

describe("Stok page access (review of #205)", () => {
  it("opens the Habis switches to Kasir and Dapur, who have menu.availability but not stock.manage", () => {
    expect(stockPageAccess(role("Kasir"))).toEqual({ stock: false, soldOut: true });
    expect(stockPageAccess(role("Dapur"))).toEqual({ stock: false, soldOut: true });
  });

  it("keeps stock counting behind stock.manage, and the page closed with neither permission", () => {
    expect(stockPageAccess({ permissions: new Set(["stock.manage"]) })).toEqual({ stock: true, soldOut: false });
    expect(stockPageAccess({ permissions: new Set(["menu.read"]) })).toBeNull();
    expect(stockPageAccess({ isPlatformAdmin: true, permissions: new Set() })).toEqual({ stock: true, soldOut: true });
  });
});

describe("Habis switch (review of #205)", () => {
  const idle = {};
  it("goes back to the saved state when the save is refused", () => {
    const refused = { error: "Akun Anda tidak punya izin mengubah ketersediaan menu." };
    expect(settleFlip(true, { state: idle, soldOut: false }, { state: refused, soldOut: false })).toBeNull();
  });

  it("keeps the flip while it saves, and gives way to the new saved value", () => {
    expect(settleFlip(true, { state: idle, soldOut: false }, { state: idle, soldOut: false })).toBe(true);
    expect(settleFlip(true, { state: idle, soldOut: false }, { state: { saved: 1 }, soldOut: false })).toBe(true);
    expect(settleFlip(true, { state: { saved: 1 }, soldOut: false }, { state: { saved: 1 }, soldOut: true })).toBeNull();
    // A second flip after an earlier refusal is not dropped by that old refusal.
    const refused = { error: "x" };
    expect(settleFlip(true, { state: refused, soldOut: false }, { state: refused, soldOut: false })).toBe(true);
  });

  // Static markup is the same for `checked` and `defaultChecked`, so this shows the saved value is
  // drawn, not that the switch is controlled; settleFlip above is the guard for that (review of #264).
  it("draws the saved value as the switch's state", () => {
    const render = (soldOut: boolean) =>
      renderToStaticMarkup(
        createElement(SoldOutSwitch, { action: async () => ({}), storeId: "s", dishId: "d", name: "Croissant", soldOut, mixed: false, disabled: false }),
      );
    expect(render(true)).toMatch(/role="switch"[^>]*checked=""/);
    expect(render(false)).not.toMatch(/checked=""/);
  });
});

describe("empty Habis list (review of #264)", () => {
  it("tells a store with every channel off from a store with no active menu", () => {
    expect(soldOutEmptyText("Tebet", 0)).toBe("Semua cara pesan di Tebet sedang nonaktif, jadi belum ada menu yang bisa ditandai habis.");
    expect(soldOutEmptyText("Tebet", 2)).toBe("Belum ada menu aktif di Tebet.");
  });
});
