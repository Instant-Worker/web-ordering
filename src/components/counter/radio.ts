import type { KeyboardEvent } from "react";

/*
 * The WAI-ARIA radio group pattern for Counter's `role="radio"` buttons (#404): the group is one Tab
 * stop, on the chosen radio (or the first one that can be chosen when none is), and the arrow keys move
 * the choice, wrapping at the ends and skipping a disabled radio. Home and End go to the first and last.
 */

/** The tabIndex of a radio in its group: 0 on the group's one Tab stop, -1 on the rest. */
export function radioTabIndex(items: readonly { checked: boolean; disabled?: boolean }[], index: number): 0 | -1 {
  const chosen = items.findIndex((item) => item.checked && !item.disabled);
  const stop = chosen >= 0 ? chosen : items.findIndex((item) => !item.disabled);
  return index === stop ? 0 : -1;
}

const STEP: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Put on each radio's onKeyDown: moves focus to the next enabled radio and chooses it (by clicking it). */
export function moveInRadioGroup(event: KeyboardEvent<HTMLElement>): void {
  const step = STEP[event.key];
  if (!step && event.key !== "Home" && event.key !== "End") return;
  const group = event.currentTarget.closest("[role=radiogroup]");
  if (!group) return;
  const radios = [...group.querySelectorAll<HTMLButtonElement>("[role=radio]")].filter((radio) => !radio.disabled);
  if (radios.length === 0) return;
  event.preventDefault();
  const at = radios.indexOf(event.currentTarget as HTMLButtonElement);
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? radios.length - 1 : (Math.max(at, 0) + step + radios.length) % radios.length;
  radios[next].focus();
  radios[next].click();
}
