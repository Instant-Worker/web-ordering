// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * #1467: the platform console's quota forms ask first, and a native window.confirm that a phone, a webview or
 * a test runner swallows made the Save button do nothing, with no message. The question is in the page now.
 */
let root: Root | null = null;
const sent: string[] = [];
const action = async (_state: ActionState, data: FormData): Promise<ActionState> => {
  sent.push(String(data.get("quota")));
  return { saved: 1 };
};

async function render(confirm: string | ((data: FormData) => string | null) = "Ubah kuota?") {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      // `confirm` is a union, which makes the variadic children overload fail to typecheck; children go in as props here.
      /* eslint-disable react/no-children-prop */
      createElement(ActionForm, {
        action,
        confirm,
        children: [createElement("input", { key: "i", name: "quota", defaultValue: "6000" }), createElement(SubmitButton, { key: "b", children: "Simpan" })],
      }),
      /* eslint-enable react/no-children-prop */
    );
  });
  return host;
}

const press = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const button = (host: HTMLElement, name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  sent.length = 0;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ActionForm confirm", () => {
  it("asks in the page without opening a browser dialog, and sends nothing until staff agree", async () => {
    const dialog = vi.fn();
    window.confirm = dialog;
    const host = await render();
    await press(button(host, "Simpan"));
    expect(dialog).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Ubah kuota?");
    expect(sent).toEqual([]);
    await press(button(host, "Ya, lanjutkan"));
    expect(sent).toEqual(["6000"]);
    expect(host.textContent).not.toContain("Ya, lanjutkan");
    expect(host.textContent).toContain("Tersimpan.");
  });

  it("drops the question on Batal and sends nothing", async () => {
    const host = await render();
    await press(button(host, "Simpan"));
    await press(button(host, "Batal"));
    expect(host.textContent).not.toContain("Ubah kuota?");
    expect(sent).toEqual([]);
  });

  it("asks only for the values a question function names", async () => {
    const host = await render((data) => (data.get("quota") === "0" ? "Nol berarti tanpa kuota. Lanjutkan?" : null));
    await press(button(host, "Simpan"));
    expect(sent).toEqual(["6000"]);
    expect(host.textContent).not.toContain("Nol berarti");
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "0");
    });
    await press(button(host, "Simpan"));
    expect(host.textContent).toContain("Nol berarti tanpa kuota");
    expect(sent).toEqual(["6000"]);
  });
});
