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

async function render(props: { confirm?: string; confirmIf?: { field: string; pattern: string; message: string } } = { confirm: "Ubah kuota?" }) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(ActionForm, { action, ...props }, createElement("input", { key: "i", name: "quota", defaultValue: "6000" }), createElement(SubmitButton, { key: "b" }, "Simpan")),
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

  it("asks only when the field matches the pattern", async () => {
    const host = await render({ confirmIf: { field: "quota", pattern: "^0+$", message: "Nol berarti tanpa kuota. Lanjutkan?" } });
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
