"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** The visitor's current year. Static pages would otherwise show the year they were built. */
export function CurrentYear({ builtIn }: { builtIn: number }) {
  const year = useSyncExternalStore(noop, () => new Date().getFullYear(), () => builtIn);
  return <>{year}</>;
}
