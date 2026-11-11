// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { LoyaltyMember, LoyaltyView } from "@/lib/ordering/loyalty";

vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));
vi.mock("qrcode", () => ({ default: { toDataURL: async (text: string) => `data:image/png;base64,${Buffer.from(text).toString("base64")}` } }));
const { LoyaltySummary, MemberQr } = await import("@/components/ordering/LoyaltySheet");

/*
 * "QR untuk kasir" in Poin saya (#403): shown only to a verified member, asked for only when the guest
 * opens it, redrawn every minute (inside the token's 90 seconds), and never asked for again just
 * because the sheet re-rendered.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copy = getOrderingCopy("id");
const member: LoyaltyMember = { firstName: null, points: 500, pointsValue: 0, tier: null, nextTier: null, nextExpiry: null, vouchers: [], rewards: [] };

describe("QR untuk kasir", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

  it("is offered to a verified member only", () => {
    const html = (verified: boolean) => {
      const view: LoyaltyView = { active: true, requiresVerification: false, verificationAvailable: true, available: true, session: { phone: "+62 812-xxxx-7890", verified }, canSpend: verified, member };
      const noop = () => {};
      return renderToStaticMarkup(
        createElement(LoyaltySummary, { copy, view, member, voucherCode: null, busy: null, date: (iso: string) => iso, onUse: noop, onRedeem: noop, onVerify: noop, onRejoin: noop, onSignOut: noop, memberQr: async () => ({ ok: true as const, value: { token: "t", refreshInSeconds: 60 } }) }),
      );
    };
    expect(html(true)).toContain(copy.loyalty.memberQrShow);
    expect(html(false)).not.toContain(copy.loyalty.memberQrShow);
  });

  it("M2 on #607: the note under the QR is in stempel for a stamp card, in either language", async () => {
    for (const lang of ["id", "en"] as const) {
      const words = getOrderingCopy(lang);
      const view: LoyaltyView = { active: true, mode: "stamps", requiresVerification: false, verificationAvailable: true, available: true, session: { phone: "+62 812-xxxx-7890", verified: true }, canSpend: true, member };
      const noop = () => {};
      act(() =>
        root!.render(
          createElement(LoyaltySummary, { copy: words, view, member, voucherCode: null, busy: null, date: (iso: string) => iso, onUse: noop, onRedeem: noop, onVerify: noop, onRejoin: noop, onSignOut: noop, memberQr: async () => ({ ok: true as const, value: { token: "t", refreshInSeconds: 60 } }) }),
        ),
      );
      await act(async () => host.querySelector<HTMLButtonElement>("button[aria-controls=loyalty-qr-panel]")!.click());
      await settle();
      expect(host.textContent).toContain(words.loyalty.stamps.words.memberQrNote);
      expect(host.textContent).not.toContain(words.loyalty.memberQrNote);
      act(() => root!.unmount());
      root = createRoot(host);
    }
  });

  it("asks only when opened, redraws every minute, stops when closed, and ignores re-renders", async () => {
    let n = 0;
    const load = vi.fn(async () => ({ ok: true as const, value: { token: `svm_${String(++n).padStart(32, "0")}`, refreshInSeconds: 60 } }));
    const show = () => act(() => root!.render(createElement(MemberQr, { copy, load: () => load() })));
    show();
    await settle();
    expect(load).not.toHaveBeenCalled();
    const toggle = host.querySelector("button")!;
    await act(async () => toggle.click());
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    const first = host.querySelector("img")!.getAttribute("src");
    expect(host.querySelector("img")!.getAttribute("alt")).toBe(copy.loyalty.memberQrLabel);
    expect(host.textContent).toContain(copy.loyalty.memberQrNote);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    // A parent re-render with a new loader function is not a reason for a new token.
    show();
    show();
    await settle();
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => void (await vi.advanceTimersByTimeAsync(59_000)));
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector("img")!.getAttribute("src")).not.toBe(first);

    await act(async () => toggle.click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(180_000)));
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector("img")).toBeNull();
  });

  it("says it failed instead of showing an old QR", async () => {
    const load = vi.fn(async () => ({ ok: false as const, error: { code: "verification_required", message: "" } }));
    act(() => root!.render(createElement(MemberQr, { copy, load })));
    await act(async () => host.querySelector("button")!.click());
    await settle();
    expect(host.querySelector("[role=alert]")?.textContent).toBe(copy.loyalty.memberQrFailed);
    expect(host.querySelector("img")).toBeNull();
  });
});
