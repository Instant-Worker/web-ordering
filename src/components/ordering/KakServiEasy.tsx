"use client";

import { useState, type ReactNode } from "react";
import type { MenuItem } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

const STORAGE_KEY = "servana.kak-servi.easy";
/** Dishes shown before "Menu lainnya", and added by each press of it. */
export const EASY_PAGE = 8;

/** Easy mode is the guest's own choice and stays off until they turn it on (#1110): a remembered tap, never a default. Storage can throw or be empty. */
export function readEasyPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeEasyPreference(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // The choice then lasts for this chat only.
  }
}

/** Favourites first, then the rest of the menu in its own order; only dishes that can be ordered now. */
export function easyDishes(menu: { menuItems: MenuItem[]; featuredMenuItemIds: string[] }): MenuItem[] {
  const open = menu.menuItems.filter((item) => item.available);
  const featured = [...new Set(menu.featuredMenuItemIds)].map((id) => open.find((item) => item.id === id)).filter((item): item is MenuItem => Boolean(item));
  return [...featured, ...open.filter((item) => !featured.includes(item))];
}

/**
 * Easy mode body: a note on how it works, a large "Panggil staf" when staff can be called, and the menu as a big list the guest
 * only taps (no typing, no offer cards). The dish row itself is the chat's own card, so adding, choices and limits behave the same.
 */
export function EasyPanel({ canCallStaff, calling, notice, onCallStaff, renderDish }: { canCallStaff: boolean; calling: boolean; notice: { text: string; error: boolean } | null; onCallStaff: () => void; renderDish: (dish: MenuItem, index: number) => ReactNode }) {
  const { menu, copy } = useOrder();
  const text = copy.kakServi;
  const dishes = easyDishes(menu);
  const [shown, setShown] = useState(EASY_PAGE);
  return (
    <div className="kak-servi__easy">
      <p className="kak-servi__easy-help">{canCallStaff ? text.easyHelpWithStaff : text.easyHelp}</p>
      {canCallStaff ? (
        <button type="button" className="kak-servi__easy-staff" onClick={onCallStaff} disabled={calling} aria-busy={calling}>
          {text.callStaff}
        </button>
      ) : null}
      {notice ? <p role="status" className={notice.error ? "kak-servi__easy-notice kak-servi__easy-notice--error" : "kak-servi__easy-notice"}>{notice.text}</p> : null}
      {dishes.length === 0 ? (
        <p className="kak-servi__easy-help">{text.easyEmpty}</p>
      ) : (
        <ul className="kak-servi__easy-list" aria-label={text.easyList}>
          {dishes.slice(0, shown).map((dish, index) => (
            <li key={dish.id}>{renderDish(dish, index)}</li>
          ))}
        </ul>
      )}
      {dishes.length > shown ? (
        <button type="button" className="kak-servi__easy-more" onClick={() => setShown((count) => count + EASY_PAGE)}>
          {text.easyMore}
        </button>
      ) : null}
    </div>
  );
}
