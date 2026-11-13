// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Select } from "@/components/ui/Select";

/* ADR-118: the shared Select (Radix). A named trigger, an option list, and "" kept as a real choice. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ||= () => {};
Element.prototype.hasPointerCapture ||= () => false;
Element.prototype.releasePointerCapture ||= () => {};

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const OPTIONS = [
  { value: "", label: "Tanpa meja" },
  { value: "t1", label: "Meja 1" },
  { value: "t2", label: "Meja 2 (dipakai)", disabled: true },
];

function Demo({ seen }: { seen: string[] }) {
  const [value, setValue] = useState("");
  return createElement(
    "div",
    { "data-ui-scope": "" },
    createElement(Select, {
      "aria-label": "Meja",
      value,
      options: OPTIONS,
      onValueChange: (v: string) => {
        seen.push(v);
        setValue(v);
      },
    }),
  );
}

describe("Select", () => {
  it("shows the empty choice, opens by keyboard inside its scope and reports the picked value", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const seen: string[] = [];
    await act(async () => root!.render(createElement(Demo, { seen })));

    const trigger = host.querySelector<HTMLElement>('[role="combobox"]')!;
    expect(trigger.getAttribute("aria-label")).toBe("Meja");
    expect(trigger.textContent).toContain("Tanpa meja");

    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.map((o) => o.textContent)).toEqual(["Tanpa meja", "Meja 1", "Meja 2 (dipakai)"]);

    expect(options[2].getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      options[1].dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
      options[1].click();
    });
    expect(seen).toEqual(["t1"]);
    expect(host.querySelector('[role="combobox"]')!.textContent).toContain("Meja 1");
  });
});
