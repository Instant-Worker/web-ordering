// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* The one-time data notice on guest pages: it informs, shows once, and a blocked storage only means it shows again. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => ({ copy: getOrderingCopy("id") }) }));
const { DataNotice } = await import("@/components/ordering/DataNotice");

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(DataNotice)));
  return { host, root };
}

describe("data notice", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    window.localStorage.clear();
  });

  it("shows on the first visit, links the privacy policy, and hides for good after the button", () => {
    const { host } = mount();
    expect(host.textContent).toContain("Kami memakai data kunjungan Anda");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/kebijakan-privasi");
    act(() => host.querySelector("button")!.click());
    expect(host.textContent).toBe("");
    expect(mount().host.textContent).toBe("");
  });

  it("shows again when storage is blocked, without failing", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(mount().host.textContent).toContain("Mengerti");
    spy.mockRestore();
  });
});
