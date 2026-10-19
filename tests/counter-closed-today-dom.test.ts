// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClosedTodayBanner } from "@/components/counter/ClosedTodayBanner";

/*
 * A closure date stops guest orders only (#368). Counter keeps selling and says so at the top of
 * every screen, so staff know why no online orders come in.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Counter on a closure date", () => {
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

  it("shows the PM's sentence as a status, not an alert that blocks the till", () => {
    act(() => root!.render(createElement(ClosedTodayBanner, { closedToday: true })));
    const banner = host.querySelector("[role=status]")!;
    expect(banner.querySelector("strong")!.textContent).toBe("Hari ini cabang ditandai tutup.");
    expect(banner.textContent).toContain("Kasir tetap bisa menjual.");
    expect(host.querySelector("button")).toBeNull();
  });

  it("shows nothing on an ordinary day or from a server that does not say", () => {
    act(() => root!.render(createElement(ClosedTodayBanner, { closedToday: false })));
    expect(host.innerHTML).toBe("");
    act(() => root!.render(createElement(ClosedTodayBanner, { closedToday: undefined })));
    expect(host.innerHTML).toBe("");
  });
});
