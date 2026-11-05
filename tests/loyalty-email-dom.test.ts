// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { LoyaltyEmail } from "@/lib/ordering/loyalty";

vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));
vi.mock("@/components/ordering/OrderProvider", () => ({
  useUiVersion: () => "classic" as const, useOrder: () => ({ tenant: { slug: "kedai" }, copy: getOrderingCopy("id"), locale: "id", setLoyalty: () => {}, showToast: () => {} }),
}));
vi.mock("@/app/admin/email/konfirmasi/[token]/actions", () => ({ confirmEmail: async () => ({ link: null }) }));
const requestMemberEmail = vi.fn();
vi.mock("@/lib/ordering/loyalty", async (importOriginal) => ({ ...(await importOriginal<object>()), requestMemberEmail: (...args: unknown[]) => requestMemberEmail(...args) }));
const { MemberEmail } = await import("@/components/ordering/LoyaltySheet");
const { ConfirmEmailForm, confirmLine } = await import("@/app/admin/email/konfirmasi/[token]/ConfirmEmailForm");

/*
 * The email in Poin saya after email promos stopped (PM CRM review of #649): besides "Ganti email" the
 * guest gets "Aktifkan lagi", which opens the form again with the promo box empty, to be ticked anew.
 * And the confirmation page's sentence for a link past its 48 hours. QA of #649: the sheet refuses the
 * addresses the server refuses, the waiting line claims no send it cannot know of, and the page has a
 * way out to the merchant once there is nothing to press (#660).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const text = getOrderingCopy("id").loyalty.email;

describe("Aktifkan lagi in Poin saya", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const render = (email: LoyaltyEmail) => act(() => root!.render(createElement(MemberEmail, { email })));
  const buttons = () => Array.from(host.querySelectorAll("button")).map((b) => b.textContent);

  it("is offered once promos are off, and opens the form with the box empty", () => {
    render({ status: "no_promo", address: "ra***@contoh.id" });
    expect(buttons()).toEqual([text.changeEmail, text.reactivate]);
    const reactivate = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text.reactivate)!;
    act(() => reactivate.click());
    const box = host.querySelector<HTMLInputElement>("#loyalty-email-promo")!;
    expect(box.checked).toBe(false);
    expect(host.textContent).toContain(text.reactivateIntro);
    expect(host.textContent).toContain(text.promo);
    expect(host.querySelector<HTMLInputElement>("#loyalty-email")!.value).toBe("");
  });

  it("is not offered while promos are on or a link is waiting", () => {
    render({ status: "promo", address: "ra***@contoh.id" });
    expect(buttons()).toEqual([text.changeEmail, text.stop]);
    render({ status: "pending", address: "ra***@contoh.id" });
    expect(buttons()).toEqual([text.change]);
  });
});

describe("the confirmation page's sentences", () => {
  it("says a link past its time is past 48 hours, not broken", () => {
    expect(confirmLine({ state: "expired", wantsPromo: true, blocked: null }, "Kedai Uji")).toBe("Tautan sudah lewat 48 jam. Buka Poin saya untuk minta tautan baru.");
  });
});

describe("QA of #649 in Poin saya", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    requestMemberEmail.mockReset();
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it.each(["x@y..id", "<b>x</b>@b.id"])("refuses %j in the browser and asks the server nothing", async (typed) => {
    act(() => root!.render(createElement(MemberEmail, { email: { status: "none", address: null } })));
    const input = host.querySelector<HTMLInputElement>("#loyalty-email")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(input, typed);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector("#loyalty-email-error")?.textContent).toBe(text.invalid);
    expect(requestMemberEmail).not.toHaveBeenCalled();
  });

  it("says the link goes only if the address can be used, in either language", () => {
    act(() => root!.render(createElement(MemberEmail, { email: { status: "pending", address: "ra***@contoh.id" } })));
    expect(host.textContent).toContain("Kalau alamat ini bisa dipakai, tautan konfirmasi dikirim ke ra***@contoh.id");
    expect(host.textContent).not.toContain("Tautan konfirmasi dikirim ke");
    expect(getOrderingCopy("en").loyalty.email.pending("a***@b.id", 48)).toMatch(/^If this address can be used/);
  });

  it("promises promos after confirming only when the box was ticked (#665)", () => {
    const promoLine = getOrderingCopy("id").loyalty.email.pendingPromo;
    const render = (email: LoyaltyEmail) => act(() => root!.render(createElement(MemberEmail, { email })));
    render({ status: "pending", address: "ra***@contoh.id", wantsPromo: true });
    expect(host.textContent).toContain(promoLine);
    render({ status: "pending", address: "ra***@contoh.id", wantsPromo: false });
    expect(host.textContent).toContain("Kalau alamat ini bisa dipakai");
    expect(host.textContent).not.toContain(promoLine);
    render({ status: "pending", address: "ra***@contoh.id" });
    expect(host.textContent).not.toContain(promoLine);
  });
});

describe("the confirmation page's way out (#660)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const render = (state: "ready" | "expired" | "replaced" | "address_taken" | "confirmed", orderHref: string | null = "https://pesan.example.id/order/kedai") =>
    act(() => root!.render(createElement(ConfirmEmailForm, { token: "seo_x", merchantName: "Kedai Uji", orderHref, initial: { state, wantsPromo: true, blocked: null } })));

  it.each(["expired", "replaced", "address_taken", "confirmed"] as const)("links a %s link to the merchant's page", (state) => {
    render(state);
    const links = host.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://pesan.example.id/order/kedai");
    expect(links[0].textContent).toBe("Buka Poin saya di Kedai Uji");
  });

  it("shows only the button while the link can still be confirmed, and no link without a merchant page", () => {
    render("ready");
    expect(host.querySelectorAll("a")).toHaveLength(0);
    expect(host.querySelectorAll("button")).toHaveLength(1);
    render("expired", null);
    expect(host.querySelectorAll("a")).toHaveLength(0);
  });
});
