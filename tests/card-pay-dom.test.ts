// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* The card form (PAY-14): no autocomplete on the card, one send to the order's card route, and nothing kept afterwards. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => ({ copy: getOrderingCopy("id"), tenant: { slug: "nostro-cafe" } }) }));
const { CardPay } = await import("@/components/ordering/CardPay");

const ORDER = "11111111-1111-4111-8111-111111111111";
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

function mount(props: Partial<{ token: string; redirectUrl: string | null }> = {}, onSent = vi.fn()) {
  const root = createRoot(host);
  act(() => root.render(createElement(CardPay, { orderId: ORDER, token: props.token ?? "card", redirectUrl: props.redirectUrl ?? null, total: "Rp44.000", onSent })));
  return { root, onSent };
}
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))!.querySelector("input")!;
async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function fillAll() {
  for (const [label, value] of [["Nomor kartu", "4000 0000 0000 1091"], ["Berlaku sampai", "12/28"], ["CVV", "737"], ["Nama di kartu", "Sari Test"], ["Email", "sari@example.test"], ["Nomor HP", "081234567890"], ["Alamat", "Jl. Uji 1"], ["Kota", "Jakarta"], ["Provinsi", "DKI Jakarta"], ["Kode pos", "12345"]] as const) await type(label, value);
}
const submit = () => act(async () => void host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.append(host);
  window.localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("card form", () => {
  it("switches autocomplete off for the card number, expiry and CVV", () => {
    mount();
    for (const label of ["Nomor kartu", "Berlaku sampai", "CVV"]) expect(field(label).getAttribute("autocomplete")).toBe("off");
    expect(host.querySelector("button[type=submit]")!.textContent).toBe("Bayar Rp44.000");
  });

  it("sends the card once to the order's card route, then clears the form and keeps nothing in storage", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ redirectUrl: null }) });
    const { onSent } = mount();
    await fillAll();
    await submit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/order/nostro-cafe/orders/${ORDER}/card`);
    expect(JSON.parse(init.body)).toMatchObject({ number: "4000 0000 0000 1091", cvv: "737", country: "ID" });
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(field("Nomor kartu").value).toBe("");
    expect(field("CVV").value).toBe("");
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("4000");
    expect(window.location.href).not.toContain("4000");
  });

  it("clears the card number and CVV after a refused card, and shows which field was wrong without the value", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: { code: "card_refused" } }) });
    mount();
    await fillAll();
    await submit();
    expect(host.textContent).toContain("Kartu tidak diterima");
    expect(field("Nomor kartu").value).toBe("");
    expect(field("CVV").value).toBe("");
    expect(field("Nama di kartu").value).toBe("Sari Test");
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: { code: "invalid_card", field: "expiry" } }) });
    await fillAll();
    await submit();
    expect(host.querySelector("#card-error-expiry")?.textContent).toContain("Masa berlaku");
  });

  it("shows a bank check link, or that the payment is being checked, once the gateway has the card", () => {
    mount({ token: "https://3ds.example/p/1", redirectUrl: "https://3ds.example/p/1" });
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://3ds.example/p/1");
    expect(host.querySelector("form")).toBeNull();
    host.innerHTML = "";
    mount({ token: "card_processing" });
    expect(host.textContent).toContain("sedang diperiksa");
  });
});
