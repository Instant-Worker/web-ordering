// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/motion")>()),
  prefersReducedMotion: () => true,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/order/nostro-cafe/checkout",
}));

const { DemoPaymentSheet } = await import("@/components/ordering/CheckoutExperience");
const { FOCUSABLE } = await import("@/components/ordering/focus-trap");
const { LoyaltySheet } = await import("@/components/ordering/LoyaltySheet");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { OrderEntry } from "@/types/ordering";

/*
 * #444 follow-up (#377): the demo payment sheet and the loyalty sheet are aria-modal too, so they use
 * the same `trapTab` as the item sheet. Tab wraps inside them, focus that slipped out comes back in,
 * and closing gives focus back to the control that opened them. One FOCUSABLE list serves every sheet.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const props = { tenant, menu: nostroFixtureMenu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

const key = (name: string, shiftKey = false) => {
  const event = new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
};

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function render(child: ReturnType<typeof createElement>) {
  root = createRoot(host);
  await act(async () => root!.render(createElement(OrderProvider, props, child)));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

function focusables(dialog: Element) {
  // The helper's own list, so this test cannot disagree with the trap it tests (#491 review).
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

/**
 * `radix`: the sheet is the shared Radix Dialog (ADR-118). It does not move focus on a Tab pressed with focus on
 * the page body; the browser does, onto the page behind, and Radix pulls it back. The test plays that browser step.
 */
function expectTrapped(dialog: Element, { radix = false }: { radix?: boolean } = {}) {
  const items = focusables(dialog);
  expect(items.length).toBeGreaterThan(0);
  const first = items[0];
  const last = items[items.length - 1];
  last.focus();
  expect(key("Tab").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(key("Tab", true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(last);
  (document.activeElement as HTMLElement).blur();
  key("Tab");
  if (radix) host.querySelector<HTMLElement>("#opener")!.focus();
  expect(dialog.contains(document.activeElement)).toBe(true);
}

function PaymentHarness() {
  const [open, setOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement("button", { id: "opener", type: "button", onClick: () => setOpen(true) }, "Bayar"),
    open ? createElement(DemoPaymentSheet, { channel: "QRIS", total: 25000, onClose: () => setOpen(false) }) : null,
  );
}

/** A checkout page that re-renders while the sheet is open, handing it a new onClose each time. */
function RerenderingPaymentHarness() {
  const [open, setOpen] = useState(true);
  const [ticks, setTicks] = useState(0);
  return createElement(
    "div",
    null,
    createElement("button", { id: "tick", type: "button", onClick: () => setTicks(ticks + 1) }, `Tick ${ticks}`),
    open ? createElement(DemoPaymentSheet, { channel: "QRIS", total: 25000, onClose: () => setOpen(false) }) : null,
  );
}

function LoyaltyHarness() {
  const { setLoyaltyOpen } = useOrder();
  return createElement(
    "div",
    null,
    createElement("button", { id: "opener", type: "button", onClick: () => setLoyaltyOpen(true) }, "Poin"),
    createElement(LoyaltySheet),
  );
}

describe("guest sheets keep focus inside and give it back (#377)", () => {
  it("the demo payment sheet traps Tab and returns focus to the payment button on Esc", async () => {
    await render(createElement(PaymentHarness));
    const opener = host.querySelector<HTMLButtonElement>("#opener")!;
    opener.focus();
    await click(opener);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expectTrapped(dialog, { radix: true });
    await act(async () => void key("Escape"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("the demo payment sheet keeps one key listener while the page re-renders, and Esc still closes (#491 review)", async () => {
    await render(createElement(RerenderingPaymentHarness));
    const added = vi.spyOn(window, "addEventListener");
    const tick = host.querySelector<HTMLButtonElement>("#tick")!;
    await act(async () => tick.click());
    await act(async () => tick.click());
    expect(added.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(0);
    added.mockRestore();
    await act(async () => void key("Escape"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("the demo payment sheet ignores Esc while the payment is being checked", async () => {
    await render(createElement(PaymentHarness));
    await click(host.querySelector<HTMLButtonElement>("#opener")!);
    await act(async () => document.querySelector<HTMLButtonElement>(".primary-button")!.click());
    await act(async () => void key("Escape"));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("the loyalty sheet traps Tab, including focus that slipped out, and returns focus on Esc", async () => {
    await render(createElement(LoyaltyHarness));
    const opener = host.querySelector<HTMLButtonElement>("#opener")!;
    opener.focus();
    await click(opener);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expectTrapped(dialog, { radix: true });
    opener.focus();
    key("Tab");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await act(async () => void key("Escape"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps one focusable-control list, in focus-trap.ts", () => {
    const dir = join(process.cwd(), "src/components");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file));
    const declaring = files.filter((file) => /const FOCUSABLE\s*=/.test(readFileSync(join(dir, file), "utf8")));
    expect(declaring).toEqual([join("ordering", "focus-trap.ts")]);
  });
});
