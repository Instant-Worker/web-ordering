// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReservationTicketNotFound from "@/app/order/[tenantSlug]/(order)/reservation/[token]/not-found";
import { OrderProvider } from "@/components/ordering/OrderProvider";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { OrderEntry } from "@/types/ordering";

/*
 * #419: a reservation link whose token matches nothing (one character changed, or cut short) showed the
 * site-wide 404 about QR codes and a link out to Servana. The ticket route's own not-found page answers
 * instead, inside the merchant's page: "Reservasi tidak ditemukan." with a new booking and the menu.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const props = { tenant, menu: nostroFixtureMenu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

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
  vi.unstubAllGlobals();
});

async function render() {
  root = createRoot(host);
  await act(async () => root!.render(createElement(OrderProvider, props, createElement(ReservationTicketNotFound))));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe("a reservation link with no booking behind it (#419)", () => {
  it("says the booking was not found and offers a new booking and the merchant's menu, not Servana's home", async () => {
    await render();
    expect(host.querySelector("h2")?.textContent).toBe("Reservasi tidak ditemukan.");
    expect(host.textContent).not.toContain("QR");
    const links = [...host.querySelectorAll("a")].map((a) => [a.textContent || a.getAttribute("aria-label"), a.getAttribute("href")]);
    expect(links).toEqual([
      ["Kembali ke menu", `/order/${tenant.slug}`],
      ["Buat reservasi", `/order/${tenant.slug}/reservation`],
    ]);
  });

  it("says not found in the same words as a cancel refused for a missing booking", async () => {
    const { reservationCopy } = await import("@/lib/ordering/reservation-copy");
    for (const locale of ["id", "en"] as const) {
      const text = reservationCopy(locale);
      expect(text.notFoundTitle).toBe(text.cancelErrors.not_found);
    }
  });

  it("speaks English to a guest on EN", async () => {
    window.localStorage.setItem("servana-order-locale", "en");
    await render();
    expect(host.querySelector("h2")?.textContent).toBe("Booking not found.");
    expect(host.textContent).toContain("Book a table");
  });
});
