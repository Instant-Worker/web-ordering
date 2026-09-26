"use client";

import { useCallback, useEffect, useState } from "react";
import { useCounter } from "./CounterProvider";

/**
 * Reads one Counter API path and keeps the answer; `reload` reads it again while the old answer stays
 * on screen. A failure becomes a notice and leaves the last answer in place.
 */
export function useResource<T>(path: string | null): { data: T | null; reload: () => void } {
  const { client, attempt } = useCounter();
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
  }, [attempt, client, path, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data: state.path === path ? state.data : null, reload };
}
