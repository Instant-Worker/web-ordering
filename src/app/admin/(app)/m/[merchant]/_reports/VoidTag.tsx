/*
 * The tag on a voided item in the Studio order detail (#299, #301). "Setelah ke dapur": its ticket had
 * printed, or it or its order had moved on. "Lewat 2 menit": only past the correction window, which the
 * owner may not know, so it points to an explanation shown as text once below the items (PM, #340):
 * readable on a phone, by keyboard and by a screen reader, with no tooltip to hover.
 */

export const AFTER_WINDOW_NOTE = "Dibatalkan lebih dari 2 menit setelah item masuk antrean dapur, tanpa tiket dapur.";
/** One id per page: every "Lewat 2 menit" tag points to the same note. */
export const AFTER_WINDOW_NOTE_ID = "void-after-window-note";

/** The tag a voided item shows, if any; "Lewat 2 menit" only when not after the kitchen. */
export function voidTagOf(afterKitchen: boolean, afterWindow: boolean): "kitchen" | "window" | null {
  if (afterKitchen) return "kitchen";
  return afterWindow ? "window" : null;
}

export function VoidTag({ afterKitchen, afterWindow }: { afterKitchen: boolean; afterWindow: boolean }) {
  const tag = voidTagOf(afterKitchen, afterWindow);
  if (tag === "kitchen") return <span className="reports-tag">Setelah ke dapur</span>;
  if (tag === "window")
    return (
      <span className="reports-tag" aria-describedby={AFTER_WINDOW_NOTE_ID}>
        Lewat 2 menit
      </span>
    );
  return null;
}

/** The explanation, once, below the item list; render it only when a tag points to it. */
export function AfterWindowNote() {
  return (
    <p id={AFTER_WINDOW_NOTE_ID} className="reports-discount-note">
      Lewat 2 menit: {AFTER_WINDOW_NOTE}
    </p>
  );
}
