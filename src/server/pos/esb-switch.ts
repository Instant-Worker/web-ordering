/*
 * ESB: dihapus permanen nanti (ADR-100, owner 2026-11-06).
 *
 * The one switch for the ESB / POS integration. Off unless `ESB_ENABLED=1`: no push job is queued,
 * the tick takes none, and Studio shows no POS panel. A store then behaves as one without a POS, so
 * a paid order stays `placed` and Counter takes it from there. Turn it on again and everything below
 * works as before. Delete this file with the rest of the ESB code.
 */
export function esbDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ESB_ENABLED !== "1";
}
