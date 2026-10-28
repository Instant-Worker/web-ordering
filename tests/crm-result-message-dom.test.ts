// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultMessage, useBringIntoView, useBringIntoViewOnRise } from "@/app/admin/(app)/m/[merchant]/crm/_ui/ResultMessage";

/*
 * #646: one shared way for a CRM form's in-page result to reach the screen (nearest edge, no smooth
 * scroll), used by every form that shows one.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const original = Element.prototype.scrollIntoView;
const scrolled = vi.fn();
afterEach(() => {
  Element.prototype.scrollIntoView = original;
  scrolled.mockReset();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const mount = async (element: ReactElement) => {
  Element.prototype.scrollIntoView = scrolled;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return { host, rerender: (next: ReactElement) => act(async () => root!.render(next)) };
};

function Line({ text }: { text: string }) {
  const ref = useBringIntoView<HTMLParagraphElement>(text);
  return createElement("p", { ref, role: "status" }, text);
}

function Card({ text }: { text: string }) {
  const ref = useBringIntoView<HTMLElement>(text);
  const onRise = useBringIntoViewOnRise(ref);
  return createElement("section", { ref, onAnimationEnd: onRise }, createElement("span", { className: "inner" }, text));
}

const animationEnd = (target: Element, animationName: string) =>
  act(async () => {
    target.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName }));
  });

describe("ResultMessage", () => {
  it("brings a failure into view as it appears, at the nearest edge", async () => {
    const { host } = await mount(createElement(ResultMessage, { reveal: true, className: "admin-error", role: "alert" }, "Gagal menyimpan."));
    expect(host.querySelector("p")?.getAttribute("role")).toBe("alert");
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });
});

describe("useBringIntoView", () => {
  it("does not scroll for what is on the page already, nor for an empty line", async () => {
    const { rerender } = await mount(createElement(Line, { text: "Tersimpan otomatis" }));
    expect(scrolled).not.toHaveBeenCalled();
    await rerender(createElement(Line, { text: "" }));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("scrolls when the line gets a new message", async () => {
    const { rerender } = await mount(createElement(Line, { text: "" }));
    await rerender(createElement(Line, { text: "Gagal mengirim." }));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });
});

describe("useBringIntoViewOnRise", () => {
  it("asks again when the card's own crm-rise ends, not for another animation inside it", async () => {
    const { host } = await mount(createElement(Card, { text: "Hadiah tersimpan" }));
    const calls = scrolled.mock.calls.length;
    await animationEnd(host.querySelector("section")!, "spin");
    expect(scrolled.mock.calls.length).toBe(calls);
    await animationEnd(host.querySelector(".inner")!, "crm-rise");
    expect(scrolled.mock.calls.length).toBe(calls);
    await animationEnd(host.querySelector("section")!, "crm-rise");
    expect(scrolled.mock.calls.length).toBe(calls + 1);
  });
});

/*
 * #651: a page opens at the top. A message that is there from the first render is page content (for
 * example "no one in this group can be sent to yet"), and must not scroll the page to itself.
 */
describe("a page that opens with messages on it", () => {
  it("does not scroll for a message that is there from the first render", async () => {
    await mount(createElement(ResultMessage, { reveal: false, className: "admin-error", role: "alert" }, "Belum ada pelanggan di kelompok ini yang bisa dikirimi."));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("scrolls for a message that answers an action, mounted after the page", async () => {
    function Form({ error }: { error: string | null }) {
      return createElement("div", null, error ? createElement(ResultMessage, { reveal: Boolean(error), role: "alert" }, error) : null);
    }
    const { rerender } = await mount(createElement(Form, { error: null }));
    expect(scrolled).not.toHaveBeenCalled();
    await rerender(createElement(Form, { error: "Gagal." }));
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("every form that uses ResultMessage says whether its message answers an action", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = "src/app/admin/(app)/m/[merchant]/crm/_ui";
    const uses = readdirSync(dir)
      .filter((f) => f.endsWith(".tsx") && f !== "ResultMessage.tsx")
      .flatMap((f) => [...readFileSync(`${dir}/${f}`, "utf8").matchAll(/<ResultMessage([^>]*)>/g)].map((m) => ({ f, props: m[1]! })));
    expect(uses.length).toBeGreaterThanOrEqual(8);
    for (const { f, props } of uses) {
      // Either always an answer to an action (the error held in state), or only when that error is set.
      expect(props, f).toMatch(/\breveal(?:=\{Boolean\(error\)\})?\s/);
    }
  });
});
