"use client";

import { useCallback, useEffect, useState } from "react";
import { useCounter } from "./CounterProvider";

/**
 * Reads one Counter API path and keeps the answer; `reload` reads it again while the old answer stays
 * on screen. A failure becomes a notice and leaves the last answer in place. With `live`, it also reads
 * again whenever orders or tables change at the store (the live socket or a poll noticed it).
 */
export function useResource<T>(path: string | null, opts: { live?: boolean } = {}): { data: T | null; reload: () => void } {
  const { client, attempt, storeVersion } = useCounter();
  const watched = opts.live ? storeVersion : 0;
  const [state, setState] = useState<{ path: string | null; data: T | null }>({ path: null, data: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void attempt(() => client.get<T>(path)).then((data) => {
      if (!cancelled && data !== undefined) setState({ path, data });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, client, path, version, watched]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data: state.path === path ? state.data : null, reload };
}
