"use client";

import { useState, useSyncExternalStore } from "react";
import { useOrder } from "./OrderProvider";

/*
 * A one-time notice on the guest pages that visit data is used (owner, 14 Nov 2026): it informs, it does not ask.
 * Pressing the button hides it for good on this phone. The choice is kept in localStorage only; where that is
 * blocked the notice shows on every visit, and the page works the same.
 */
const KEY = "servana.data-notice";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** True once the guest pressed the button. The server renders nothing, so the notice only appears on the phone. */
function seen(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function DataNotice() {
  const { copy } = useOrder();
  const stored = useSyncExternalStore(subscribe, seen, () => true);
  const [closed, setClosed] = useState(false);
  if (stored || closed) return null;
  const words = copy.dataNotice;
  const close = () => {
    try {
      window.localStorage.setItem(KEY, "1");
    } catch {
      // Shown again next visit.
    }
    setClosed(true);
    listeners.forEach((listener) => listener());
  };
  return (
    <section className="data-notice" role="region" aria-label={words.title}>
      <h2>{words.title}</h2>
      <p>
        {words.body} <a href="/kebijakan-privasi">{words.privacy}</a>.
      </p>
      <button className="primary-button" type="button" onClick={close}>{words.ok}</button>
    </section>
  );
}
