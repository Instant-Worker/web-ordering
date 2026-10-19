import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AFTER_WINDOW_NOTE, VoidTag } from "@/app/admin/(app)/m/[merchant]/_reports/VoidTag";

/* The voided item's tag in the Studio order detail (#340): "Lewat 2 menit" explains itself in text a phone, a keyboard and a screen reader all reach. */

const render = (afterKitchen: boolean, afterWindow: boolean) => renderToStaticMarkup(createElement(VoidTag, { itemId: "item-1", afterKitchen, afterWindow }));

describe("the voided item's tag", () => {
  it("says \"Lewat 2 menit\" and points to its explanation, shown as text", () => {
    const html = render(false, true);
    expect(html).toContain('<span class="reports-tag" aria-describedby="void-note-item-1">Lewat 2 menit</span>');
    expect(html).toContain(`<span id="void-note-item-1" class="reports-discount-note">${AFTER_WINDOW_NOTE}</span>`);
    expect(AFTER_WINDOW_NOTE).toBe("Dibatalkan lebih dari 2 menit setelah item dipesan, tanpa tiket dapur.");
    expect(html).not.toContain("title=");
  });

  it("leaves \"Setelah ke dapur\" as it was, and shows nothing for a slip fixed in the window", () => {
    expect(render(true, false)).toBe('<span class="reports-tag">Setelah ke dapur</span>');
    expect(render(false, false)).toBe("");
  });
});
