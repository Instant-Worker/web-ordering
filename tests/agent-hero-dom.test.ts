// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentHero, HERO_SUGGESTIONS } from "@/components/admin/agent/AgentHero";
import { AGENT_OPEN_EVENT } from "@/lib/agent/persona-cards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the Beranda ask box (AGT-11)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  const mount = () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(AgentHero)));
  };
  afterEach(() => {
    act(() => root?.unmount());
    host.remove();
  });

  it("asks a tapped suggestion at once on Otomatis", () => {
    mount();
    const seen = vi.fn();
    window.addEventListener(AGENT_OPEN_EVENT, (e) => seen((e as CustomEvent).detail), { once: true });
    const chips = [...host.querySelectorAll<HTMLButtonElement>(".agent-hero-chips button")];
    expect(chips.map((c) => c.textContent)).toEqual([...HERO_SUGGESTIONS]);
    act(() => chips[0].click());
    expect(seen).toHaveBeenCalledWith({ persona: "auto", question: HERO_SUGGESTIONS[0], send: true });
  });

  it("asks a typed question, trimmed, and keeps the button off while the box is empty", () => {
    mount();
    const input = host.querySelector("input")!;
    const submit = host.querySelector<HTMLButtonElement>("form button")!;
    expect(submit.disabled).toBe(true);
    const seen = vi.fn();
    window.addEventListener(AGENT_OPEN_EVENT, (e) => seen((e as CustomEvent).detail), { once: true });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  laba kemarin  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(seen).toHaveBeenCalledWith({ persona: "auto", question: "laba kemarin", send: true });
  });

  it("names the box for a screen reader", () => {
    mount();
    expect(host.querySelector("input")?.getAttribute("aria-label")).toBe("Pertanyaan untuk asisten");
    expect(host.querySelector("section")?.getAttribute("aria-labelledby")).toBeTruthy();
  });
});
