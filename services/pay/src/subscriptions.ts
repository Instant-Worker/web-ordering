import { randomBytes } from "node:crypto";
import type { AuthClaims } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";
import { uuidv7 } from "./ids.ts";
import { publicWebhookUrl } from "./outbound.ts";
import { encryptSecret } from "./secrets.ts";

type Row = {
  subscription_id: string;
  url: string;
  event_types: string[];
  status: string;
  created_at: Date;
};
const view = (r: Row) => ({
  subscription_id: r.subscription_id,
  url: r.url,
  event_types: r.event_types,
  status: r.status,
  created_at: r.created_at.toISOString(),
});

/** The signing secret is returned here once and never again; only its encrypted form is kept. */
export async function createSubscription(
  deps: Deps,
  claims: AuthClaims,
  input: { url: string; eventTypes: string[] },
) {
  if (!deps.secretsKey)
    throw new ApiError(
      503,
      "webhooks_unavailable",
      "Outgoing webhooks are not configured on this server",
    );
  if (!publicWebhookUrl(input.url))
    throw new ApiError(
      400,
      "invalid_request",
      "url must be a public https address",
      "url",
    );
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  const now = deps.now();
  const row = await deps.db
    .insertInto("subscriptions_out")
    .values({
      subscription_id: uuidv7(now),
      client_id: claims.sub,
      url: input.url,
      event_types: input.eventTypes,
      signing_secret_enc: encryptSecret(deps.secretsKey, secret),
      created_at: now,
    })
    .returning([
      "subscription_id",
      "url",
      "event_types",
      "status",
      "created_at",
    ])
    .executeTakeFirstOrThrow();
  return { ...view(row), signing_secret: secret };
}

export async function listSubscriptions(deps: Deps, claims: AuthClaims) {
  const rows = await deps.db
    .selectFrom("subscriptions_out")
    .select(["subscription_id", "url", "event_types", "status", "created_at"])
    .where("client_id", "=", claims.sub)
    .orderBy("created_at")
    .execute();
  return { data: rows.map(view) };
}

/** Disables the subscription and ends what was still waiting to be sent to it. */
export async function disableSubscription(
  deps: Deps,
  claims: AuthClaims,
  id: string,
) {
  return deps.db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable("subscriptions_out")
      .set({ status: "disabled" })
      .where("subscription_id", "=", id)
      .where("client_id", "=", claims.sub)
      .returning([
        "subscription_id",
        "url",
        "event_types",
        "status",
        "created_at",
      ])
      .executeTakeFirst();
    if (!row)
      throw new ApiError(404, "subscription_not_found", "No such subscription");
    await trx
      .updateTable("deliveries_out")
      .set({ status: "dead", next_attempt_at: null })
      .where("subscription_id", "=", id)
      .where("status", "=", "pending")
      .execute();
    return view(row);
  });
}

export async function listDeliveries(
  deps: Deps,
  claims: AuthClaims,
  id: string,
  q: { status?: string; limit: number },
) {
  const sub = await deps.db
    .selectFrom("subscriptions_out")
    .select("subscription_id")
    .where("subscription_id", "=", id)
    .where("client_id", "=", claims.sub)
    .executeTakeFirst();
  if (!sub)
    throw new ApiError(404, "subscription_not_found", "No such subscription");
  let query = deps.db
    .selectFrom("deliveries_out")
    .selectAll()
    .where("subscription_id", "=", id);
  if (q.status) query = query.where("status", "=", q.status);
  const rows = await query.orderBy("seq", "desc").limit(q.limit).execute();
  return {
    data: rows.map((d) => ({
      delivery_id: d.delivery_id,
      merchant_id: d.merchant_id,
      seq: d.seq,
      status: d.status,
      attempt: d.attempt,
      next_attempt_at: d.next_attempt_at?.toISOString() ?? null,
      response_code: d.response_code,
    })),
  };
}

/** A dead delivery goes back to the start of its schedule. */
export async function replayDelivery(
  deps: Deps,
  claims: AuthClaims,
  deliveryId: string,
) {
  const now = deps.now();
  const row = await deps.db
    .updateTable("deliveries_out as d")
    .set({
      status: "pending",
      attempt: 0,
      next_attempt_at: now,
      response_code: null,
    })
    .where("d.delivery_id", "=", deliveryId)
    .where("d.status", "=", "dead")
    .where((eb) =>
      eb(
        "d.subscription_id",
        "in",
        eb
          .selectFrom("subscriptions_out")
          .select("subscription_id")
          .where("client_id", "=", claims.sub)
          .where("status", "=", "active"),
      ),
    )
    .returning(["d.delivery_id", "d.status"])
    .executeTakeFirst();
  if (row) return row;
  const exists = await deps.db
    .selectFrom("deliveries_out as d")
    .innerJoin(
      "subscriptions_out as s",
      "s.subscription_id",
      "d.subscription_id",
    )
    .select("d.status")
    .where("d.delivery_id", "=", deliveryId)
    .where("s.client_id", "=", claims.sub)
    .executeTakeFirst();
  if (!exists)
    throw new ApiError(404, "delivery_not_found", "No such delivery");
  throw new ApiError(
    409,
    "delivery_not_replayable",
    "Only a dead delivery on an active subscription can be replayed",
  );
}
