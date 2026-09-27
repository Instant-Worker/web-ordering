"use client";

import { useCallback, useRef, useState } from "react";

/**
 * One action at a time. `busy` disables the buttons, but only after React renders; the ref also
 * refuses a second tap that lands before that, so a double tap cannot send (or print) twice.
 */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const guard = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      return await action();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, guard };
}
