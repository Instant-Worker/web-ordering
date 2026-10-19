/*
 * Keeps keyboard focus inside a modal sheet on the guest page (#377): Tab past the last control goes to
 * the first, Shift+Tab before the first goes to the last, and focus that has slipped outside (onto the
 * page body, say) comes back in. Returning focus to the control that opened the sheet is the sheet's job.
 */

/** The one list of focusable controls for every guest sheet; a sheet that needs another list should change this one. */
export const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Handles one keydown for a modal `container`; anything but Tab is left alone. */
export function trapTab(event: KeyboardEvent, container: HTMLElement | null): void {
  if (event.key !== "Tab" || !container) return;
  const items = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => !item.closest("[hidden], [inert]"));
  if (!items.length) {
    event.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && container.contains(active);
  const wrap = event.shiftKey ? !inside || active === first : !inside || active === last;
  if (!wrap) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

/** The element that has focus now, to give it back when a sheet closes; null when that is the page body. */
export function currentFocus(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

/** Gives focus back to the control that opened a sheet, if it is still on the page. */
export function restoreFocus(opener: HTMLElement | null): void {
  if (opener?.isConnected) opener.focus();
}
