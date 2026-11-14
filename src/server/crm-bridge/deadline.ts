/**
 * Gives a tick step a time limit. A step that does not finish in time stops holding the answer: the caller
 * gets an error and goes on with the next step. The work itself is not cancelled (a promise cannot be), it
 * ends by itself or on the call's own timeout, and an overlapping tick is safe (ADR-019).
 */
export async function withDeadline<T>(label: string, ms: number, operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 1000)}s`)), ms);
  });
  try {
    return await Promise.race([operation(), late]);
  } finally {
    clearTimeout(timer);
  }
}
