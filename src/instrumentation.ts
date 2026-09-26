/*
 * Starts the Counter live server with the Next.js server (ADR-027). Only in the Node.js runtime, only
 * with a database, and not while building. When the port is taken or the database is down the server
 * logs it and Counter keeps working by polling the API.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.COUNTER_LIVE === "off" || process.env.NEXT_PHASE === "phase-production-build") return;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return;

  const [{ startLiveServer }, { getDb }, { counterLivePort }] = await Promise.all([
    import("@/server/counter/live"),
    import("@/server/db/client"),
    import("@/lib/counter/live-port"),
  ]);
  try {
    // Sockets close with the process; no signal handler, which would stop Next's own shutdown.
    await startLiveServer({ db: getDb(), connectionString, port: counterLivePort() });
  } catch (error) {
    console.warn("counter live: not started; Counter falls back to polling", { error: error instanceof Error ? error.message : String(error) });
  }
}
