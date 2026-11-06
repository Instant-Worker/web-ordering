import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { methodGroups, orderErrorAction, paymentPickerV2On } from "@/lib/ordering/checkout-v2";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* Checkout of Servana Order v2 (ORD2-12 part d, ORD2-14): the rules its screens draw, and the stylesheet's scope. */

afterEach(() => vi.unstubAllEnvs());

describe("the payment picker flag", () => {
  it("is off unless the build turns it on, so the gateway stays unapproved by default", () => {
    expect(paymentPickerV2On()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_ORDER_PAYMENT_PICKER_V2", "yes");
    expect(paymentPickerV2On()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_ORDER_PAYMENT_PICKER_V2", "on");
    expect(paymentPickerV2On()).toBe(true);
  });
});

describe("the payment method groups", () => {
  it("lists cashier, QRIS, virtual account and card, in that order, with Studio's channels in their groups", () => {
    expect(methodGroups(["VIRTUAL_ACCOUNT", "QRIS"])).toEqual([
      { kind: "tap", channels: [] },
      { kind: "qris", channels: ["QRIS"] },
      { kind: "va", channels: ["VIRTUAL_ACCOUNT"] },
      { kind: "card", channels: [] },
    ]);
  });

  it("never turns tap-to-pay or card on: neither is a payment channel yet", () => {
    const groups = methodGroups(["QRIS", "VIRTUAL_ACCOUNT", "GOPAY", "SHOPEEPAY", "DANA", "OVO"]);
    expect(groups.find((g) => g.kind === "tap")!.channels).toEqual([]);
    expect(groups.find((g) => g.kind === "card")!.channels).toEqual([]);
  });

  it("shows the wallets as one group, in Studio's order, and only when one is on", () => {
    expect(methodGroups(["QRIS"]).some((g) => g.kind === "wallet")).toBe(false);
    expect(methodGroups(["OVO", "GOPAY"]).find((g) => g.kind === "wallet")!.channels).toEqual(["OVO", "GOPAY"]);
  });

  it("keeps a method switched off when no channel is on for this total", () => {
    expect(methodGroups([]).map((g) => [g.kind, g.channels.length])).toEqual([["tap", 0], ["qris", 0], ["va", 0], ["card", 0]]);
  });
});

describe("what the order error offers", () => {
  it("sends the guest to the cart when a dish or its choices changed", () => {
    for (const code of ["unavailable", "invalid_choice", "below_minimum", "qty_limit"]) expect(orderErrorAction(code)).toBe("cart");
  });

  it("offers the same order again only where trying again can work", () => {
    for (const code of ["network", "other", "server_error", "rate_limited", "payment_unavailable", "payment_in_progress", "payment_page"]) {
      expect(orderErrorAction(code)).toBe("retry");
    }
  });

  it("sends the guest back to the menu where nothing on this page can fix it", () => {
    for (const code of ["closed", "paused", "view_only", "table_unavailable", "store_unavailable", "store_changed", "no_payment"]) expect(orderErrorAction(code)).toBe("menu");
  });

  it("offers nothing where the message already names the thing to fix", () => {
    for (const code of ["payment_method_unavailable", "voucher_unavailable", "invalid_input", "something_new"]) expect(orderErrorAction(code)).toBe("none");
  });
});

describe("the v2 checkout words", () => {
  it("never say the store in either language (guest copy says cabang)", () => {
    for (const locale of ["id", "en"] as const) {
      expect(JSON.stringify(getOrderingCopy(locale).checkoutV2)).not.toMatch(/\b(store|toko|shop)\b/i);
    }
  });
});

describe("the v2 checkout stylesheet", () => {
  it("scopes every rule to a merchant on v2, so the classic screens cannot change", () => {
    const css = readFileSync(join(__dirname, "../src/app/checkout-v2.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const selectors = [...rules.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, list]) => list.split(",").map((selector) => selector.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((selector) => !selector.startsWith('.tenant-canvas[data-order-ui="v2"] '))).toEqual([]);
  });
});
