/*
 * Messages on the Counter live socket (ADR-027), shared by the server and the app. The socket only says
 * that something changed at the store; the app reads the change through the Counter API as before, so
 * the API stays the one source of truth and a lost message costs at most one poll interval.
 */

/** Path the app opens; Next proxies it to the live server (see next.config.ts). */
export const COUNTER_LIVE_PATH = "/api/counter/v1/live";

export const LIVE_TOPICS = ["print", "orders", "tables", "reservations", "service", "config", "resync"] as const;
/**
 *   print   a job to print, moved, or finished elsewhere
 *   orders  an order was placed or changed
 *   tables  a table was opened, asked for the bill, or closed
 *   reservations  a guest booked or cancelled a table, or staff marked a booking
 *   service a guest called a waiter or asked for the bill from the table, or staff marked it done
 *   config  Studio changed the payment methods or EDC machines the store takes at the counter
 *   resync  the server may have missed changes (it reconnected to the database): read everything
 */
export type LiveTopic = (typeof LIVE_TOPICS)[number];

export type LiveClientMessage = { type: "auth"; deviceToken: string; sessionToken: string } | { type: "ping" };

export type LiveServerMessage =
  | { type: "ready"; heartbeatMs: number }
  | { type: "event"; topic: LiveTopic }
  | { type: "pong" }
  | { type: "error"; code: "unauthorized" | "invalid_input" | "unavailable"; message: string };

/** Close codes the app acts on. 4401: sign in again; the app does not reconnect with the same tokens. */
export const LIVE_CLOSE_UNAUTHORIZED = 4401;
export const LIVE_CLOSE_GOING_AWAY = 1001;

export function isLiveTopic(value: unknown): value is LiveTopic {
  return typeof value === "string" && (LIVE_TOPICS as readonly string[]).includes(value);
}
