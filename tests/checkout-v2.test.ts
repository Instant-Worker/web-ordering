import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { methodRows, orderErrorAction, shownChannels, startingChannel } from "@/lib/ordering/checkout-v2";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* Checkout of Servana Order v2 (ORD2-12 part d, ORD2-14): the rules its screens draw, and the stylesheet's scope. */

describe("the payment method cards (PAY-10c)", () => {
  it("lists only the channels that are on, in Studio's order, with no group names and no switched-off cards", () => {
    expect(methodRows(["VIRTUAL_ACCOUNT", "QRIS"])).toEqual([
      { channel: "VIRTUAL_ACCOUNT", kind: "va" },
      { channel: "QRIS", kind: "qris" },
    ]);
    expect(methodRows([])).toEqual([]);
  });

  it("draws Bayar di kasir (CASHAC) as a card where Studio put it", () => {
    expect(methodRows(["CASHAC", "QRIS"]).map((r) => [r.channel, r.kind])).toEqual([["CASHAC", "cashac"], ["QRIS", "qris"]]);
  });

  it("keeps the wallets in the order given", () => {
    expect(methodRows(["OVO", "GOPAY"]).map((r) => r.kind)).toEqual(["wallet", "wallet"]);
  });
});

describe("the channel the page starts with (ORD2-22)", () => {
  it("is the card on top: Bayar sekarang before Nanti di kasir, each in Studio's order", () => {
    expect(shownChannels(["CASHAC", "QRIS", "VIRTUAL_ACCOUNT", "DANA"])).toEqual(["QRIS", "VIRTUAL_ACCOUNT", "DANA", "CASHAC"]);
    expect(shownChannels(["CASHAC"])).toEqual(["CASHAC"]);
    expect(shownChannels([])).toEqual([]);
  });
});

describe("the remembered channel (ORD2-22, P3)", () => {
  it("is ticked first only while it is still shown, otherwise the card on top stays", () => {
    const shown = shownChannels(["CASHAC", "QRIS", "DANA"]);
    expect(startingChannel(shown, "DANA")).toBe("DANA");
    expect(startingChannel(shown, "GOPAY")).toBe("QRIS");
    expect(startingChannel(shown, undefined)).toBe("QRIS");
    expect(startingChannel([], "DANA")).toBeUndefined();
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
  it("scopes every rule under .tenant-canvas, so none leaks to other pages", () => {
    const css = readFileSync(join(__dirname, "../src/app/checkout-v2.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const selectors = [...rules.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, list]) => list.split(",").map((selector) => selector.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((selector) => !/^\.tenant-canvas[ :]/.test(selector))).toEqual([]);
  });
});
