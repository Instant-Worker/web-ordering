"use client";

import { useEffect, useState } from "react";

/** The clock, read again every `ms`, for text that counts up or down ("tertua 14 menit"). */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}
