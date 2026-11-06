import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { consumeRate, rateAvailable } from "@/server/limits";
import { StoreAccessError, lockStore } from "@/server/stores/access";

/*
 * Queue screens (ORD2-13c, ADR-104). A screen shows a store's queue only with its own token, which is in the link Studio shows
 * once. Only the token's SHA-256 is stored, scoped to merchant and store. Rotating gives the screen a new token and the old one
 * stops at once; revoking stops it for good.
 */

export class QueueScreenError extends Error {}

/** Screens a store can have paired at once (PM, part D). */
export const QUEUE_SCREENS_MAX = 5;
const NAME_MAX = 60;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
// What newSessionToken makes: 32 random bytes, base64url.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export interface QueueScreen {
  id: string;
  name: string;
  createdAt: Date;
  rotatedAt: Date | null;
  lastSeenAt: Date | null;
}

/** The path of a screen's link; the page adds the origin. The token is the only secret in it. */
export function queueScreenPath(tenantSlug: string, storeCode: string, token: string): string {
  return `/order/${encodeURIComponent(tenantSlug)}/antrean/${encodeURIComponent(storeCode)}?k=${token}`;
}

/** The full link of a screen on the public order address (ORDER_BASE_URL), never the Studio host: it is pasted into a wall display. */
export function queueScreenUrl(orderBaseUrl: string, tenantSlug: string, storeCode: string, token: string): string {
  return `${orderBaseUrl.replace(/\/+$/, "")}${queueScreenPath(tenantSlug, storeCode, token)}`;
}

export function parseScreenName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > NAME_MAX) throw new QueueScreenError(`Isi nama layar, paling panjang ${NAME_MAX} karakter.`);
  return name;
}

export async function listQueueScreens(db: Kysely<DB>, merchantId: string, storeId: string): Promise<QueueScreen[]> {
  const rows = await db
    .selectFrom("queue_display_screens")
    .select(["id", "name", "created_at", "rotated_at", "last_seen_at"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("revoked_at", "is", null)
    .orderBy("created_at")
    .execute();
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, rotatedAt: r.rotated_at, lastSeenAt: r.last_seen_at }));
}

async function lockScreenStore(trx: Transaction<DB>, actor: Actor, storeId: string) {
  if (!isUuid(storeId)) throw new QueueScreenError("Toko tidak ditemukan.");
  try {
    return await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new QueueScreenError("Toko tidak ditemukan.");
    throw error;
  }
}

/** Pairs a new screen and returns its token, which is not kept anywhere else. */
export async function createQueueScreen(db: Kysely<DB>, actor: Actor, input: { storeId: string; name: string }, now = new Date()) {
  const name = parseScreenName(input.name);
  return db.transaction().execute(async (trx) => {
    const store = await lockScreenStore(trx, actor, input.storeId);
    const active = await trx
      .selectFrom("queue_display_screens")
      .select("id")
      .where("store_id", "=", store.id)
      .where("revoked_at", "is", null)
      .execute();
    if (active.length >= QUEUE_SCREENS_MAX) throw new QueueScreenError(`Satu toko paling banyak ${QUEUE_SCREENS_MAX} layar antrean. Cabut layar yang tidak dipakai dulu.`);
    const token = newSessionToken();
    const row = await trx
      .insertInto("queue_display_screens")
      .values({ merchant_id: actor.merchantId, store_id: store.id, name, token_hash: hashSessionToken(token), created_by: actor.membershipId, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "queue_display_screens", row.id, undefined, { store_id: store.id, name });
    return { id: row.id, token, storeCode: store.code, name };
  });
}

async function lockScreen(trx: Transaction<DB>, actor: Actor, screenId: string) {
  if (!isUuid(screenId)) throw new QueueScreenError("Layar tidak ditemukan.");
  const screen = await trx
    .selectFrom("queue_display_screens")
    .select(["id", "store_id", "name"])
    .where("id", "=", screenId)
    .where("merchant_id", "=", actor.merchantId)
    .where("revoked_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!screen) throw new QueueScreenError("Layar tidak ditemukan.");
  const store = await lockScreenStore(trx, actor, screen.store_id);
  return { ...screen, storeCode: store.code };
}

/** A new token for the screen; the old one stops working at once. */
export async function rotateQueueScreen(db: Kysely<DB>, actor: Actor, screenId: string, now = new Date()) {
  return db.transaction().execute(async (trx) => {
    const screen = await lockScreen(trx, actor, screenId);
    const token = newSessionToken();
    await trx.updateTable("queue_display_screens").set({ token_hash: hashSessionToken(token), rotated_at: now, last_seen_at: null }).where("id", "=", screen.id).execute();
    await audit(trx, actor, "queue_display_screens", screen.id, undefined, { rotated: true });
    return { id: screen.id, token, storeCode: screen.storeCode, name: screen.name };
  });
}

export async function revokeQueueScreen(db: Kysely<DB>, actor: Actor, screenId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const screen = await lockScreen(trx, actor, screenId);
    await trx.updateTable("queue_display_screens").set({ revoked_at: now }).where("id", "=", screen.id).execute();
    await audit(trx, actor, "queue_display_screens", screen.id, { active: true }, { active: false });
  });
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The store a token may show: the token must belong to a live screen of this merchant's this store. The token's hash is compared
 * in constant time with each live screen's hash of the store (at most five). Anything else, including an unknown store, answers
 * null, so a caller cannot tell a wrong token from a store that does not exist.
 */
export async function authenticateQueueScreen(db: Kysely<DB>, tenantSlug: string, storeCode: string, token: string | null | undefined, now = new Date()) {
  if (!token || !TOKEN_SHAPE.test(token)) return null;
  const store = await db
    .selectFrom("stores as st")
    .innerJoin("merchants as m", "m.id", "st.merchant_id")
    .select(["m.id as merchant_id", "st.id as store_id", "st.name as store_name", "st.timezone"])
    .where("m.slug", "=", tenantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .where("st.code", "=", storeCode)
    .where("st.is_active", "=", true)
    .where("st.deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) return null;
  const screens = await db
    .selectFrom("queue_display_screens")
    .select(["id", "token_hash", "last_seen_at"])
    .where("merchant_id", "=", store.merchant_id)
    .where("store_id", "=", store.store_id)
    .where("revoked_at", "is", null)
    .execute();
  const given = hashSessionToken(token);
  let match: (typeof screens)[number] | undefined;
  for (const screen of screens) if (sameHash(screen.token_hash, given)) match = screen;
  if (!match) return null;
  if (!match.last_seen_at || now.getTime() - match.last_seen_at.getTime() > TOUCH_INTERVAL_MS) {
    await db.updateTable("queue_display_screens").set({ last_seen_at: now }).where("id", "=", match.id).execute();
  }
  return store;
}

/**
 * The one entry of the queue screen's page and data route: the rate limits, then the token. A wrong token counts against the
 * address (`queue_display_bad_token`); a working screen only counts its polling (`queue_display_ip`).
 */
export async function openQueueScreen(db: Kysely<DB>, ip: string, tenantSlug: string, storeCode: string, token: string | null | undefined) {
  if (!(await consumeRate(db, "queue_display_ip", ip))) return { status: "limited" as const };
  if (!(await rateAvailable(db, "queue_display_bad_token", ip))) return { status: "limited" as const };
  const store = await authenticateQueueScreen(db, tenantSlug, storeCode, token);
  if (store) return { status: "ok" as const, store };
  await consumeRate(db, "queue_display_bad_token", ip);
  return { status: "denied" as const };
}
