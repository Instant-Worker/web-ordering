import { createHash } from "node:crypto";
import { ProviderError } from "./adapter.ts";
import { parseSingapayNotification, redactSingapayPayload, SingapayNotificationError } from "./adapters/singapay/notification.ts";
import { verifyWebhook } from "./adapters/singapay/signature.ts";
import { adapterFor, configOf, type Deps } from "./deps.ts";
import { uuidv7 } from "./ids.ts";
import { confirmPaid } from "./payments.ts";

/** What Pay knows about how Singapay reaches it: the keys a signature may be made with, and the path in the dashboard. */
export interface SingapayWebhookConfig {
  keys: string[];
  /** Path and query of the Notif URL exactly as configured in the dashboard; it is part of the signature. */
  endpoint: string;
}

export interface WebhookResult {
  status: 200 | 401 | 503;
  body: { status: string; outcome?: string };
}

const ok = (outcome: string): WebhookResult => ({ status: 200, body: { status: "success", outcome } });

/**
 * A Singapay money-in webhook. The signature proves who sent it; the body only says "look at this payment".
 * A payment is confirmed from Singapay's answer to a status check, never from the body (CLAUDE.md), and a
 * delivery that could not be finished answers 503 so Singapay sends it again.
 */
export async function handleSingapayWebhook(deps: Deps, cfg: SingapayWebhookConfig, req: { rawBody: string; headers: Record<string, string | undefined> }): Promise<WebhookResult> {
  const given = { signature: req.headers["x-signature"] ?? null, timestamp: req.headers["x-timestamp"] ?? null, authorization: req.headers.authorization ?? null };
  const present = { signature: !!given.signature, timestamp: !!given.timestamp, authorization: !!given.authorization };
  // The dashboard's "test notification" button posts a canned body with no signature headers. Acknowledge it so
  // the dashboard shows success and act on nothing. A real delivery always carries all three headers and an
  // `event`, so an unsigned body that does carry an event still fails below and Singapay sends it again.
  if (!present.signature && !present.timestamp && !present.authorization && !req.rawBody.includes('"event"')) return ok("test_ping");
  const now = deps.now();
  const bodyHash = createHash("sha256").update(req.rawBody).digest("hex");
  let json: unknown = null;
  try {
    json = JSON.parse(req.rawBody);
  } catch {
    json = null;
  }
  const redacted = JSON.stringify(redactSingapayPayload(json));

  if (!verifyWebhook({ rawBody: req.rawBody, endpoint: cfg.endpoint, ...given, keys: cfg.keys }, now)) {
    // Kept for debugging (only which headers came, never their values); a forged body does not get to dedupe a real one.
    await deps.db.insertInto("webhook_events_in").values({ webhook_event_id: uuidv7(now), provider: "singapay", dedupe_key: `unverified:${bodyHash}`, headers_redacted: JSON.stringify(present), body_redacted: redacted, verified: false, error: "bad signature", received_at: now }).onConflict((oc) => oc.doNothing()).execute();
    return { status: 401, body: { status: "error", outcome: "invalid_signature" } };
  }

  let notice;
  try {
    notice = parseSingapayNotification(json);
  } catch (error) {
    if (!(error instanceof SingapayNotificationError)) throw error;
    await deps.db.insertInto("webhook_events_in").values({ webhook_event_id: uuidv7(now), provider: "singapay", dedupe_key: `malformed:${bodyHash}`, headers_redacted: JSON.stringify(present), body_redacted: redacted, verified: true, error: error.message, received_at: now, processed_at: now }).onConflict((oc) => oc.doNothing()).execute();
    return ok("malformed");
  }
  if (notice.kind === "ignored") return ok("ignored");

  // One delivery per transaction and status; a repeat that was already finished changes nothing.
  const dedupeKey = `${notice.source}:${notice.transactionId}:paid`;
  await deps.db.insertInto("webhook_events_in").values({ webhook_event_id: uuidv7(now), provider: "singapay", dedupe_key: dedupeKey, headers_redacted: JSON.stringify(present), body_redacted: redacted, verified: true, received_at: now }).onConflict((oc) => oc.doNothing()).execute();
  const event = await deps.db.selectFrom("webhook_events_in").select(["webhook_event_id", "processed_at"]).where("provider", "=", "singapay").where("dedupe_key", "=", dedupeKey).executeTakeFirstOrThrow();
  if (event.processed_at) return ok("duplicate");

  const attempt = notice.merchantReffNo ? await deps.db.selectFrom("attempts").selectAll().where("provider", "=", "singapay").where("provider_ref", "=", notice.merchantReffNo).executeTakeFirst() : undefined;
  const finish = (error: string | null) => deps.db.updateTable("webhook_events_in").set({ processed_at: deps.now(), error }).where("webhook_event_id", "=", event.webhook_event_id).execute();
  if (!attempt) {
    await finish("unknown payment");
    return ok("unknown_payment");
  }

  try {
    const txn = attempt.provider_txn_id ?? notice.transactionId;
    // A VA's own id was kept when it was made; only a QRIS or e-wallet answer that lost its id takes the webhook's.
    if (!attempt.provider_txn_id && notice.source !== "va") await deps.db.updateTable("attempts").set({ provider_txn_id: txn }).where("attempt_id", "=", attempt.attempt_id).where("provider_txn_id", "is", null).execute();
    const config = attempt.provider_config_id ? await deps.db.selectFrom("provider_configs").selectAll().where("provider_config_id", "=", attempt.provider_config_id).executeTakeFirst() : undefined;
    const snap = await adapterFor(deps, "singapay").getCharge(configOf(config ?? { environment: "sandbox", config: {} }), attempt.provider_ref, { providerTxnId: txn, method: attempt.method });
    if (snap.state !== "paid" || snap.paidAmount === null) {
      // The webhook says paid but the gateway's own answer does not (yet): nothing is confirmed, and 503 makes
      // Singapay deliver it again. The delivery stays unfinished so the retry is checked again.
      await deps.db.updateTable("webhook_events_in").set({ error: `status check says ${snap.state}` }).where("webhook_event_id", "=", event.webhook_event_id).execute();
      return { status: 503, body: { status: "error", outcome: "not_paid" } };
    }
    await confirmPaid(deps, { provider: "singapay", providerRef: attempt.provider_ref, paidAmount: snap.paidAmount, paidAt: snap.paidAt, source: "webhook" });
    await finish(null);
    return ok("confirmed");
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    await deps.db.updateTable("webhook_events_in").set({ error: error.message.slice(0, 300) }).where("webhook_event_id", "=", event.webhook_event_id).execute();
    return { status: 503, body: { status: "error", outcome: "status_check_failed" } };
  }
}
