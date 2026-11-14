// @vitest-environment happy-dom
import { act, createElement, createRef, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";

/*
 * ADR-118: the shared Dialog (Radix). It is named by its title, focuses a marked field first, closes on
 * Escape, and gives focus back to the control that opened it.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Demo() {
  const [open, setOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement("button", { id: "opener", onClick: () => setOpen(true) }, "Buka"),
    open
      ? createElement(
          Dialog,
          { onClose: () => setOpen(false), className: "sheet" },
          createElement(
            Fragment,
            null,
            createElement(DialogTitle, null, "Judul"),
            createElement("button", { id: "close" }, "Tutup"),
            createElement("input", { id: "name", "data-autofocus": true }),
          ),
        )
      : null,
  );
}

describe("Dialog", () => {
  it("is named by its title, focuses the marked field, closes on Escape and returns focus", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(Demo)));
    const opener = document.getElementById("opener")!;
    opener.focus();
    await act(async () => opener.click());

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBe(dialog.querySelector("h2")?.id);
    expect(document.activeElement?.id).toBe("name");

    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // Radix hands focus back on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement?.id).toBe("opener");
  });

  it("renders inside a given container as an alertdialog, described, with the chosen control focused first", async () => {
    const host = document.createElement("div");
    const canvas = document.createElement("div");
    document.body.append(host, canvas);
    root = createRoot(host);
    const ref = createRef<HTMLButtonElement>();
    await act(async () =>
      root!.render(
        createElement(
          Dialog,
          { onClose: () => {}, container: canvas, role: "alertdialog", describedBy: "why", initialFocus: ref },
          createElement(
            Fragment,
            null,
            createElement(DialogTitle, null, "Judul"),
            createElement("p", { id: "why" }, "Alasan"),
            createElement("button", { id: "cancel" }, "Batal"),
            createElement("button", { id: "ok", ref }, "Ya"),
          ),
        ),
      ),
    );
    const dialog = canvas.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog).not.toBeNull();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dialog.getAttribute("aria-describedby")).toBe("why");
    expect(document.activeElement?.id).toBe("ok");
  });
});
