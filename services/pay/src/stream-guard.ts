import { ApiError } from "./errors.ts";
import type { AuthClaims } from "./auth.ts";

/** What every stream (SSE and WebSocket) shares: tickets are one use, and a client holds a bounded number of open streams. Per instance. */
export interface StreamGuard {
  redeem(ticket: AuthClaims & { jti: string }, now: Date): void;
  /** Takes a slot for the client or throws 429; the returned function frees it (safe to call twice). */
  acquire(client: string): () => void;
}

export function createStreamGuard(maxPerClient = 20): StreamGuard {
  const used = new Map<string, number>();
  const open = new Map<string, number>();
  return {
    redeem(ticket, now) {
      for (const [id, exp] of used) if (exp <= now.getTime()) used.delete(id);
      if (used.has(ticket.jti)) throw new ApiError(401, "unauthorized", "Missing or invalid token");
      used.set(ticket.jti, ticket.exp * 1000);
    },
    acquire(client) {
      const n = open.get(client) ?? 0;
      if (n >= maxPerClient) throw new ApiError(429, "too_many_streams", "This client has too many open streams");
      open.set(client, n + 1);
      let freed = false;
      return () => {
        if (freed) return;
        freed = true;
        const left = (open.get(client) ?? 1) - 1;
        if (left > 0) open.set(client, left);
        else open.delete(client);
      };
    },
  };
}
