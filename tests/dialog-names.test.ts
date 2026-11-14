// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.tsx$/.test(name) ? [path] : [];
  });
}

describe("Dialog names (#1413, #1415)", () => {
  it("names the dialog with the element Radix points at", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Dialog, { onClose: () => undefined }, createElement(DialogTitle, { asChild: true }, createElement("h2", null, "Panggil pelayan ke meja 1?")))));
    const dialog = document.querySelector("[role=dialog]")!;
    const target = document.getElementById(dialog.getAttribute("aria-labelledby")!);
    expect(target?.textContent).toBe("Panggil pelayan ke meja 1?");
    await act(async () => root.unmount());
  });

  // `asChild` hands Radix's id to the heading, and an id written on the heading wins over it: the dialog then points at an id that is not there.
  it("never puts its own id on a heading that is a DialogTitle", () => {
    const offenders = sources("src").filter((file) => /<DialogTitle asChild>\s*<\w+[^>]*\sid=/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
