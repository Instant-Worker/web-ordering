import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AFTER_WINDOW_NOTE, AFTER_WINDOW_NOTE_ID, AfterWindowNote, VoidTag, voidTagOf } from "@/app/admin/(app)/m/[merchant]/_reports/VoidTag";

/*
 * The voided item's tag in the Studio order detail (#340): every "Lewat 2 menit" points to one
 * explanation shown as text below the items, which a phone, a keyboard and a screen reader all reach.
 */

const tag = (afterKitchen: boolean, afterWindow: boolean) => renderToStaticMarkup(createElement(VoidTag, { afterKitchen, afterWindow }));

describe("the voided item's tag", () => {
  it("says \"Lewat 2 menit\" and points to the one shared note", () => {
    expect(tag(false, true)).toBe(`<span class="reports-tag" aria-describedby="${AFTER_WINDOW_NOTE_ID}">Lewat 2 menit</span>`);
    expect(tag(false, true)).not.toContain(AFTER_WINDOW_NOTE);
    expect(tag(false, true)).not.toContain("title=");
  });

  it("shows the note once, with the PM's text, under the id the tags point to", () => {
    expect(AFTER_WINDOW_NOTE).toBe("Dibatalkan lebih dari 2 menit setelah item masuk antrean dapur, tanpa tiket dapur.");
    expect(renderToStaticMarkup(createElement(AfterWindowNote))).toBe(
      `<p id="${AFTER_WINDOW_NOTE_ID}" class="reports-discount-note">Lewat 2 menit: ${AFTER_WINDOW_NOTE}</p>`,
    );
  });

  it("leaves \"Setelah ke dapur\" as it was, and shows nothing for a slip fixed in the window", () => {
    expect(tag(true, false)).toBe('<span class="reports-tag">Setelah ke dapur</span>');
    expect(tag(false, false)).toBe("");
    // The note is shown only when some item has the "Lewat 2 menit" tag.
    expect([voidTagOf(true, false), voidTagOf(false, true), voidTagOf(false, false), voidTagOf(true, true)]).toEqual(["kitchen", "window", null, "kitchen"]);
  });
});
