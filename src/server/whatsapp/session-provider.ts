import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { moveNumber } from "./merchant-number";
import type { NumberStatus } from "./number-status";

/*
 * The seam to OpenWA's sessions (ADR-090 part e). `OpenWaSessionProvider` (./openwa-sessions) implements it with
 * the real sessions API; `StubSessionProvider` stands in for it in tests. A session id is a secret to the browser
 * and to logs: nothing here returns it to a caller outside the server, and errors carry no id.
 */

export type ProviderState = "created" | "awaiting_scan" | "connected" | "disconnected" | "blocked";

export interface SessionInfo {
  state: ProviderState;
  /** The number the session is linked to, E.164, once it is scanned. */
  phone: string | null;
}

export interface WaSessionProvider {
  /** Make a session for the merchant's number. Returns its id, which only the server keeps. */
  createSession(phone: string): Promise<{ sessionId: string }>;
  /** Start the session so it shows a QR code. */
  start(sessionId: string): Promise<void>;
  /** Where the session stands now. */
  state(sessionId: string): Promise<SessionInfo>;
  /** The QR code to scan as a PNG data URL, or null when there is none to show. */
  qr(sessionId: string): Promise<string | null>;
  /** Drop the session and free its memory. Best effort: a session already gone is fine. */
  deleteSession(sessionId: string): Promise<void>;
}

/** The provider state as a Studio status. */
const STATUS_OF: Record<ProviderState, NumberStatus> = {
  created: "session_created",
  awaiting_scan: "awaiting_scan",
  connected: "active",
  disconnected: "disconnected",
  blocked: "blocked",
};

/** The channel row's state for a provider state (`ownNumberUp` sends only through a `connected` channel). */
const CHANNEL_STATE_OF: Record<ProviderState, string> = { created: "pending", awaiting_scan: "pending", connected: "connected", disconnected: "disconnected", blocked: "blocked" };

export interface SyncResult {
  changed: boolean;
  /** The session was scanned with a different phone than the merchant gave; it is dropped and the number is "disconnected". */
  wrongPhone?: boolean;
}

/**
 * Bring the stored status in line with the session (the status is refreshed, not trusted: the phone can log
 * out at any time). A move the machine does not allow from the current status is skipped, not forced.
 * A session linked to another phone than the requested one is never activated (one number, one merchant).
 */
export async function syncNumberStatus(db: Kysely<DB>, merchantId: string, provider: WaSessionProvider, now = new Date()): Promise<SyncResult> {
  const row = await db
    .selectFrom("merchant_wa_numbers as n")
    .innerJoin("whatsapp_channels as c", "c.id", "n.channel_id")
    .select(["c.id as channel_id", "c.session_id", "n.phone"])
    .where("n.merchant_id", "=", merchantId)
    .executeTakeFirst();
  if (!row) return { changed: false };
  let info: SessionInfo;
  try {
    info = await provider.state(row.session_id);
  } catch {
    // The provider's message may name the session; keep the old status and say nothing about why.
    return { changed: false };
  }
  if (info.state === "connected" && info.phone && row.phone && info.phone !== row.phone) {
    await provider.deleteSession(row.session_id).catch(() => undefined);
    const moved = await moveNumber(db, merchantId, "disconnected", now, null);
    if (moved) await db.updateTable("whatsapp_channels").set({ state: "disconnected", state_changed_at: now }).where("id", "=", row.channel_id).where("merchant_id", "=", merchantId).execute();
    return { changed: moved, wrongPhone: true };
  }
  const moved = await moveNumber(db, merchantId, STATUS_OF[info.state], now);
  if (moved) {
    await db.updateTable("whatsapp_channels").set({ state: CHANNEL_STATE_OF[info.state], state_changed_at: now }).where("id", "=", row.channel_id).where("merchant_id", "=", merchantId).execute();
  }
  return { changed: moved };
}

/** An in-memory stand-in for OpenWA, for tests. */
export class StubSessionProvider implements WaSessionProvider {
  readonly sessions = new Map<string, SessionInfo>();
  readonly started: string[] = [];
  readonly deleted: string[] = [];
  failNext = false;
  private n = 0;
  private guard() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("stub down");
    }
  }
  async createSession(): Promise<{ sessionId: string }> {
    this.guard();
    const sessionId = `stub-${++this.n}`;
    this.sessions.set(sessionId, { state: "created", phone: null });
    return { sessionId };
  }
  async start(sessionId: string): Promise<void> {
    this.guard();
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("no such session");
    this.started.push(sessionId);
    this.sessions.set(sessionId, { ...info, state: "awaiting_scan" });
  }
  async state(sessionId: string): Promise<SessionInfo> {
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("no such session");
    return info;
  }
  async qr(sessionId: string): Promise<string | null> {
    return this.sessions.get(sessionId)?.state === "awaiting_scan" ? "data:image/png;base64,AAAA" : null;
  }
  async deleteSession(sessionId: string): Promise<void> {
    this.deleted.push(sessionId);
    this.sessions.delete(sessionId);
  }
}
