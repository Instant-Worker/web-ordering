/*
 * The tag on a voided item in the Studio order detail (#299, #301). "Setelah ke dapur": its ticket had
 * printed, or it or its order had moved on. "Lewat 2 menit": only past the correction window, which the
 * owner may not know, so it carries its explanation as visible text the tag points to (PM, #340):
 * readable on a phone, by keyboard and by a screen reader, with no tooltip to hover.
 */

export const AFTER_WINDOW_NOTE = "Dibatalkan lebih dari 2 menit setelah item dipesan, tanpa tiket dapur.";

export function VoidTag({ itemId, afterKitchen, afterWindow }: { itemId: string; afterKitchen: boolean; afterWindow: boolean }) {
  if (afterKitchen) return <span className="reports-tag">Setelah ke dapur</span>;
  if (!afterWindow) return null;
  const noteId = `void-note-${itemId}`;
  return (
    <>
      <span className="reports-tag" aria-describedby={noteId}>
        Lewat 2 menit
      </span>
      <span id={noteId} className="reports-discount-note">
        {AFTER_WINDOW_NOTE}
      </span>
    </>
  );
}
