// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { LoyaltyEmail } from "@/lib/ordering/loyalty";

vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));
vi.mock("@/components/ordering/OrderProvider", () => ({
  useOrder: () => ({ tenant: { slug: "kedai" }, copy: getOrderingCopy("id"), locale: "id", setLoyalty: () => {}, showToast: () => {} }),
}));
vi.mock("@/app/admin/email/konfirmasi/[token]/actions", () => ({ confirmEmail: async () => ({ link: null }) }));
const { MemberEmail } = await import("@/components/ordering/LoyaltySheet");
const { confirmLine } = await import("@/app/admin/email/konfirmasi/[token]/ConfirmEmailForm");

/*
 * The email in Poin saya after email promos stopped (PM CRM review of #649): besides "Ganti email" the
 * guest gets "Aktifkan lagi", which opens the form again with the promo box empty, to be ticked anew.
 * And the confirmation page's sentence for a link past its 48 hours.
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
