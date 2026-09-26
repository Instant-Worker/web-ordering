/**
 * The local port of the Counter live server (ADR-027). Read by next.config.ts when the app is built and
 * by src/instrumentation.ts when it starts, so COUNTER_LIVE_PORT must be the same in both environments.
 */
export function counterLivePort(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.COUNTER_LIVE_PORT ?? 3901);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : 3901;
}
