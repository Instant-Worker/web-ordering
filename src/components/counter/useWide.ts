"use client";

import { useSyncExternalStore } from "react";

/** True on a till-sized screen (Sunmi T, 900 px and wider); false on the handheld (Sunmi V2). */
export function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia("(min-width: 900px)");
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia("(min-width: 900px)").matches,
    () => true,
  );
}
