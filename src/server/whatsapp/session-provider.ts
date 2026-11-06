import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { moveNumber } from "./merchant-number";
import type { NumberStatus } from "./number-status";

/*
 * The seam to OpenWA's sessions (ADR-090 part e1). Part e1 never calls OpenWA: this interface is what part e2
 * implements with the real sessions API (its endpoints are an assumption, not run), and `StubSessionProvider`
 * stands in for it in tests. A session id is a secret to the browser and to logs: nothing here returns it
 * to a caller outside the server, and errors carry no id.
 */

export type ProviderState = "created" | "awaiting_scan" | "connected" | "disconnected" | "blocked";

export interface WaSessionProvider {
  /** Make a session for the number. Returns its id, which only the server keeps. */
  createSession(phone: string): Promise<{ sessionId: string }>;
  /** Where the session stands now. */
  state(sessionId: string): Promise<ProviderState>;
}

/** The provider state as a Studio status. */
const STATUS_OF: Record<ProviderState, NumberStatus> = {
  created: "session_created",
  awaiting_scan: "awaiting_scan",
  connected: "active",
  disconnected: "disconnected",
  blocked: "blocked",
};

/**
 * Bring the stored status in line with the session (the status is refreshed, not trusted: the phone can log
 * out at any time). A move the machine does not allow from the current status is skipped, not forced.
 */
export async function syncNumberStatus(db: Kysely<DB>, merchantId: string, provider: WaSessionProvider, now = new Date()): Promise<boolean> {
  const row = await db
    .selectFrom("merchant_wa_numbers as n")
    .innerJoin("whatsapp_channels as c", "c.id", "n.channel_id")
    .select(["c.session_id"])
    .where("n.merchant_id", "=", merchantId)
    .executeTakeFirst();
  if (!row) return false;
  let state: ProviderState;
  try {
    state = await provider.state(row.session_id);
  } catch {
    // The provider's message may name the session; keep the old status and say nothing about why.
    return false;
  }
  return moveNumber(db, merchantId, STATUS_OF[state], now);
}

/** An in-memory stand-in for OpenWA, for tests. */
export class StubSessionProvider implements WaSessionProvider {
  readonly sessions = new Map<string, ProviderState>();
  private n = 0;
  async createSession(): Promise<{ sessionId: string }> {
    const sessionId = `stub-${++this.n}`;
    this.sessions.set(sessionId, "created");
    return { sessionId };
  }
  async state(sessionId: string): Promise<ProviderState> {
    const state = this.sessions.get(sessionId);
    if (!state) throw new Error("no such session");
    return state;
  }
}
