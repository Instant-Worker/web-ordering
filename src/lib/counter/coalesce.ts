/**
 * Wraps an async task so it never runs twice at once. A call while it runs asks for one more run
 * right after, however many calls arrive, and resolves when that run ends: every caller sees a run
 * that started after its call. Used for print syncs, which the live socket, the poll timer and the
 * cashier can all trigger at the same moment.
 */
export function coalesce(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let next: Promise<void> | null = null;

  const run = (): Promise<void> => {
    running = task().finally(() => {
      running = null;
    });
    return running;
  };

  return () => {
    if (next) return next;
    if (!running) return run();
    next = running
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        next = null;
        return run();
      });
    return next;
  };
}
