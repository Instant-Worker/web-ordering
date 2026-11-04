// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TodayCard } from "@/app/admin/(app)/m/[merchant]/_home/TodayCard";

// next/link needs the App Router context; the card only uses it for its href.
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    createElement("a", { href }, children),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Studio home TodayCard: the link opens what the card says", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function renderCard(today: Parameters<typeof TodayCard>[0]["today"]) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(TodayCard, { slug: "test", today })));
    return host;
  }

  // Branches on different business dates: no single date describes the total, so the card must not
  // hand the report the first branch's date, and must say it covers every branch (#262).
  it("drops the date from the link and says it covers all branches", () => {
    const host = renderCard({ date: "2026-10-01", orders: 2, net: 70000, unpaidOrders: 0, datesDiffer: true, compedOrders: 0, compedMenuValue: 0 });

    expect(host.querySelector("a")?.getAttribute("href")).toBe("/admin/m/test/sales");
    expect(host.textContent).toContain("semua cabang");
    expect(host.textContent).toContain("7 hari terakhir");
  });

  it("links to that one date and stays quiet about branches when they agree", () => {
    const host = renderCard({ date: "2026-10-01", orders: 2, net: 70000, unpaidOrders: 0, datesDiffer: false, compedOrders: 0, compedMenuValue: 0 });

    expect(host.querySelector("a")?.getAttribute("href")).toBe("/admin/m/test/sales?from=2026-10-01&to=2026-10-01");
    expect(host.textContent).not.toContain("semua cabang");
  });
});
