import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { formatIdr } from "@/lib/ordering/cart";
import { checkoutButtonText, paymentAsked } from "@/lib/ordering/checkout-mode";
import { getOrderingCopy, NO_PAYMENT_MESSAGE } from "@/lib/ordering/copy";
import { reservationCopy } from "@/lib/ordering/reservation-copy";

/*
 * The guest's buttons and store picker (#367): the final checkout button says what it does, "Kirim
 * pesanan" where the guest pays at the counter and "Bayar Rp X" where they pay online, with X written
 * like every other rupiah amount on the page.
 */

const id = getOrderingCopy("id");

describe("what checkout asks the guest to pay (#534, #547)", () => {
  it("asks for no payment once the server priced the order at Rp0, whatever the channel takes", () => {
    for (const payment of ["counter", "bill", "online"] as const) {
      expect(paymentAsked(payment, { nothingDue: true })).toBe("none");
      expect(paymentAsked(payment, { nothingDue: false })).toBe(payment);
      // Before the first quote, and from an older server, the channel's own payment.
      expect(paymentAsked(payment, null)).toBe(payment);
      expect(paymentAsked(payment, {})).toBe(payment);
    }
  });

  it("says there is nothing to pay in both languages, without the cashier", () => {
    const en = getOrderingCopy("en");
    expect(id.nothingDueTitle).toBe("Tidak ada yang perlu dibayar");
    expect(en.nothingDueTitle).toBe("Nothing to pay");
    expect(id.nothingDueBody.toLowerCase()).not.toContain("kasir");
    expect(en.nothingDueBody.toLowerCase()).not.toContain("cashier");
  });
});

describe("the checkout button", () => {
  it("reads \"Kirim pesanan\" for pay at the counter and on a bill, also after a price change", () => {
    expect(checkoutButtonText(id, { online: false, sending: false, grandTotal: 58_000 })).toBe("Kirim pesanan");
    expect(checkoutButtonText(id, { online: false, sending: false, grandTotal: null })).toBe("Kirim pesanan");
  });

  it("reads \"Bayar Rp X\" for online payment, with the page's own rupiah format", () => {
    const label = checkoutButtonText(id, { online: true, sending: false, grandTotal: 58_000 });
    expect(label).toBe(`Bayar ${formatIdr(58_000)}`);
    expect(label).toBe("Bayar Rp58.000");
  });

  it("does not offer to send an order that is paid online while its total is still being priced", () => {
    expect(checkoutButtonText(id, { online: true, sending: false, grandTotal: null })).toBe("Bayar …");
  });

  it("says what is happening while it sends", () => {
    expect(checkoutButtonText(id, { online: true, sending: true, grandTotal: 58_000 })).toBe("Membuka pembayaran…");
    expect(checkoutButtonText(id, { online: false, sending: true, grandTotal: 58_000 })).toBe("Mengirim pesanan…");
  });
});

describe("the guest's store words", () => {
  it("says \"Pilih cabang\" where the guest picks one", () => {
    expect(id.welcome.chooseStore).toBe("Pilih cabang");
    expect(id.storePicker.title).toBe("Pilih cabang");
  });

  it("never says \"store\" or \"toko\" anywhere in the Indonesian guest copy, the reservation page included (#428)", () => {
    const found: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (typeof value === "string") {
        if (/\b(store|toko)\b/i.test(value)) found.push(`${path}: ${value}`);
      } else if (typeof value === "function") {
        // Every phrase built from arguments, filled with a stand-in for each.
        let text: unknown;
        try {
          text = (value as (...args: unknown[]) => unknown)("X", "Y", "Z");
        } catch {
          text = undefined;
        }
        walk(text, `${path}()`);
      } else if (value && typeof value === "object") {
        for (const [key, inner] of Object.entries(value)) walk(inner, `${path}.${key}`);
      }
    };
    walk(id, "copy");
    walk(reservationCopy("id"), "reservation");
    walk(NO_PAYMENT_MESSAGE, "NO_PAYMENT_MESSAGE");
    expect(found).toEqual([]);
  });

  it("never says \"toko\" in the messages the guest order and table services send back (#428)", () => {
    const found: string[] = [];
    for (const { file, only } of GUEST_MESSAGE_SOURCES) {
      for (const literal of stringLiterals(file, only)) {
        if (/\btoko\b/i.test(literal)) found.push(`${file}: ${literal}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("reads every quote style and only the named function of a shared file (#434 review)", () => {
    const literals = stringLiterals("tests/fixtures/guest-copy-guard-sample.ts", "guestReachable");
    expect(literals).toEqual(expect.arrayContaining(["double", "single", "template ", " tail", "plain template"]));
    expect(literals).not.toContain("staff only");
  });

  it("reads \"Lanjut\" on the cart button", () => {
    expect(id.cartContinue).toBe("Lanjut");
    expect(getOrderingCopy("en").cartContinue).toBe("Continue");
  });
});

/*
 * The modules whose own words reach a guest. counter/orders.ts is shared with the Counter: only
 * buildOrderLines, whose refusals place.ts relays to the guest unchanged, is guest copy; the rest of
 * the file is staff copy and keeps "toko". Adding a guest-facing service means adding one line here.
 */
const GUEST_MESSAGE_SOURCES: readonly { file: string; only?: string }[] = [
  { file: "src/server/order/place.ts" },
  { file: "src/server/order/table-service.ts" },
  { file: "src/server/counter/orders.ts", only: "buildOrderLines" },
];

/** Every string and template text in the file, or in the one named function, whatever the quotes. */
function stringLiterals(file: string, only?: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(process.cwd(), file), "utf8"), ts.ScriptTarget.Latest, true);
  const texts: string[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      texts.push(node.text);
    }
    ts.forEachChild(node, collect);
  };
  let matched = false;
  const find = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === only) {
      matched = true;
      collect(node);
    } else {
      ts.forEachChild(node, find);
    }
  };
  if (only) {
    find(source);
    if (!matched) throw new Error(`${file} has no function ${only}`);
  } else {
    collect(source);
  }
  return texts;
}
