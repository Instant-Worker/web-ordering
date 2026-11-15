// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PasswordInput } from "@/components/ui/PasswordInput";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("PasswordInput", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const render = (props: Record<string, unknown> = {}) => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(PasswordInput, { id: "p", name: "password", autoComplete: "new-password", ...props })));
    return { input: host.querySelector("input")!, button: host.querySelector("button")! };
  };

  it("hides by default and keeps name and autocomplete as given", () => {
    const { input, button } = render();
    expect(input.type).toBe("password");
    expect(input.name).toBe("password");
    expect(input.autocomplete).toBe("new-password");
    expect(button.getAttribute("aria-label")).toBe("Tampilkan kata sandi");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.type).toBe("button");
  });

  it("shows and hides on press, and keeps what was typed", () => {
    const { input, button } = render({ defaultValue: "rahasia-1234" });
    act(() => button.click());
    expect(input.type).toBe("text");
    expect(input.value).toBe("rahasia-1234");
    expect(button.getAttribute("aria-label")).toBe("Sembunyikan kata sandi");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    act(() => button.click());
    expect(input.type).toBe("password");
  });

  it("names the thing in the label, and a disabled field disables the button", () => {
    const { button } = render({ what: "PIN", disabled: true });
    expect(button.getAttribute("aria-label")).toBe("Tampilkan PIN");
    expect(button.disabled).toBe(true);
  });

  it("leaves no plain type=\"password\" input in src (use PasswordInput)", async () => {
    const { execSync } = await import("node:child_process");
    const found = execSync(`grep -rln 'type="password"' src || true`, { cwd: process.cwd() }).toString().trim().split("\n").filter(Boolean);
    expect(found).toEqual([]);
  });
});
