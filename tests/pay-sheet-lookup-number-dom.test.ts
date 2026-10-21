// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #608 on the whole pay sheet: "Cari" in Pelanggan, then paying with no proof. The order collects on
 * the looked-up number (made with it, or given it by `order.customer_phone`), and Lunas offers that
 * number for the receipt, read from the order, not the cart's.
 */

const ORDER = "11111111-1111-4111-8111-111111111111";
const LOOKED_UP = "+6281234567890";
const sent: { method: string; path: string; body: unknown }[] = [];
let orderPhone: string | null = null;
const counter = {
  snapshot: {
    paymentMethods: [{ code: "cash", name: "Tunai", type: "cash", needsReference: false }],
    edcTerminals: [],
    counterQris: { available: false },
    cashier: { permissions: [] },
    store: { id: "s1", merchant: { slug: "uji" } },
    memberLookup: { available: true, codeAvailable: true, mode: "points" },
    whatsappReceipt: { available: true },
  },
  client: {
    newId: () => crypto.randomUUID(),
    get: vi.fn(async (path: string) => {
      if (path.startsWith("customers/lookup")) return { state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" };
      if (path === `orders/${ORDER}/member`) return { verified: false, phone: orderPhone ? "+62 812-****-7890" : null, applied: null };
      if (path === `orders/${ORDER}`) return { customerPhoneMasked: orderPhone ? "+62 812-****-7890" : null };
      throw new Error(`no GET ${path}`);
    }),
    send: vi.fn(async (method: string, path: string, body: unknown) => {
      sent.push({ method, path, body });
      if (path === `orders/${ORDER}/customer-phone`) {
        orderPhone = (body as { phone: string }).phone;
        return { orderId: ORDER, phone: "+62 812-****-7890" };
      }
      if (path === "payments") return { payment: { id: "p1", amount: 20_000, tendered: 20_000, change: 0 }, order: { outstanding: 0 }, tableSession: null, printError: null };
      throw new Error(`no ${method} ${path}`);
    }),
  },
  notify: vi.fn(),
  syncPrints: vi.fn(async () => undefined),
  setOnline: vi.fn(),
  online: true,
};
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => counter }));
const { PaySheet } = await import("@/components/counter/PaySheet");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent.length = 0;
  orderPhone = null;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const button = (text: string | RegExp) => {
  const found = [...host.querySelectorAll("button")].find((b) => (typeof text === "string" ? b.textContent === text : text.test(b.textContent ?? "")));
  if (!found) throw new Error(`no button ${text} in: ${host.textContent}`);
  return found;
};
const tap = (text: string | RegExp) =>
  act(async () => {
    button(text).click();
  });
const type = (label: string, value: string) =>
  act(() => {
    const input = [...host.querySelectorAll("input")].find((i) => i.id && host.querySelector(`label[for="${CSS.escape(i.id)}"]`)?.textContent?.trim() === label)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

describe("Pelanggan's number on the order the sheet pays (#608)", () => {
  const rows = [
    {
      row: "a new cart: the order is made with the looked-up number, not the cart's",
      target: null,
      receiptPhone: "+6289999999999",
      posted: ["payments"],
      prepareWith: LOOKED_UP,
    },
    {
      row: "an order from Pesanan: the number goes on it before the payment",
      target: { orderId: ORDER },
      receiptPhone: null,
      posted: [`orders/${ORDER}/customer-phone`, "payments"],
      prepareWith: null,
    },
  ];
  for (const r of rows) {
    it(r.row, async () => {
      const prepare = vi.fn(async (phone?: string) => {
        orderPhone = phone ?? r.receiptPhone;
        return { target: { orderId: ORDER }, due: 20_000 };
      });
      act(() =>
        root!.render(
          createElement(PaySheet, { title: "Bayar", due: 20_000, target: r.target, prepare: r.target ? undefined : prepare, receiptPhone: r.receiptPhone, onClose: () => undefined }),
        ),
      );
      await settle();
      type("No. HP pelanggan", "0812 3456 7890");
      await tap("Cari");
      expect(host.textContent).toContain("Poin pesanan ini masuk ke nomor ini.");
      await tap(/^Terima /);
      await settle();
      expect(sent.map((s) => s.path)).toEqual(r.posted);
      if (r.prepareWith) expect(prepare).toHaveBeenCalledWith(r.prepareWith);
      else expect(prepare).not.toHaveBeenCalled();
      expect(orderPhone).toBe(LOOKED_UP);
      // Lunas reads the order's number for the receipt, masked, in one tap.
      expect(host.textContent).toContain("Nomor di pesanan: +62 812-****-7890");
    });
  }
});
