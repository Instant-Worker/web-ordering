"use client";

import { useCallback, useEffect, useState } from "react";
import { useCounter } from "./CounterProvider";

/**
 * Reads one Counter API path and keeps the answer; `reload` reads it again while the old answer stays
 * on screen. A failure becomes a notice and leaves the last answer in place. With `live`, it also reads
 * again whenever orders or tables change at the store (the live socket or a poll noticed it).
 */
export function useResource<T>(path: string | null, opts: { live?: boolean } = {}): { data: T | null; reload: () => void; receivedAt: number | null } {
  const { client, attempt, storeVersion } = useCounter();
  const watched = opts.live ? storeVersion : 0;
  // `receivedAt`: this device's clock when the answer arrived, so a countdown the server timed can run
  // from that moment rather than from whenever a screen happens to mount (#363 follow-up).
  const [state, setState] = useState<{ path: string | null; data: T | null; receivedAt: number | null }>({ path: null, data: null, receivedAt: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void attempt(() => client.get<T>(path)).then((data) => {
      if (!cancelled && data !== undefined) setState({ path, data, receivedAt: Date.now() });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, client, path, version, watched]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data: state.path === path ? state.data : null, reload, receivedAt: state.path === path ? state.receivedAt : null };
}
