import { createHash } from "node:crypto";
import type { Transaction } from "kysely";
import type { DB } from "./db-types.ts";
import type { Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export interface Answer<T> {
  status: number;
  body: T;
}

/**
 * Runs `fn` once per (client, key). The key row is claimed first inside the same transaction as the
 * work, so a concurrent call with the same key waits for the first to finish, and a call that fails
 * leaves no key behind (the retry runs again). Same key and same request returns the first answer
 * with status 200; same key and another request is 422 (docs/prd/payment-service.md section 8.3).
 */
export async function idempotent<T>(
  deps: Deps,
  clientId: string,
  key: string,
  request: { route: string; body: unknown },
  fn: (trx: Transaction<DB>) => Promise<Answer<T>>,
): Promise<Answer<T>> {
  if (key.length < 1 || key.length > 128) throw new ApiError(400, "invalid_idempotency_key", "Idempotency-Key must be 1 to 128 characters", "Idempotency-Key");
  const hash = createHash("sha256").update(canonical(request)).digest("hex");
  return deps.db.transaction().execute(async (trx) => {
    const claimed = await trx
      .insertInto("idempotency_keys")
      .values({ client_id: clientId, key, request_hash: hash, status_code: 0, response: "null", created_at: deps.now() })
      .onConflict((oc) => oc.columns(["client_id", "key"]).doNothing())
      .returning("key")
      .executeTakeFirst();
    if (!claimed) {
      const seen = await trx.selectFrom("idempotency_keys").selectAll().where("client_id", "=", clientId).where("key", "=", key).executeTakeFirstOrThrow();
      if (seen.request_hash !== hash) throw new ApiError(422, "idempotency_key_reused", "This Idempotency-Key was used for a different request");
      return { status: 200, body: seen.response as T };
    }
    const answer = await fn(trx);
    await trx
      .updateTable("idempotency_keys")
      .set({ status_code: answer.status, response: JSON.stringify(answer.body) })
      .where("client_id", "=", clientId)
      .where("key", "=", key)
      .execute();
    return answer;
  });
}
