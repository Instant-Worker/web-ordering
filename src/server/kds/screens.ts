import "server-only";
import { randomInt } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { revokeDeviceSessions } from "@/server/counter/auth";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { StoreAccessError, lockStore } from "@/server/stores/access";

/*
 * Kitchen screens (KDS, FASE3-01): a tablet that stays on in the kitchen. It pairs once with a code made in
 * Studio and then holds a token in an httpOnly cookie, so a reload or a restart needs no sign-in. A screen is
 * a row of `ordering_devices` with type `kitchen_display`, the same table, code, token hash, disable and
 * re-pair rules as a Counter device (ADR-017): no new table. The token opens the board of its one store and
 * nothing else. Disabling the screen in Studio (or pairing it again) refuses the token on its next request.
 */

export const KDS_COOKIE = "kds_screen";
/** Long enough that a tablet that sleeps over a long closure still comes back signed in. */
export const KDS_COOKIE_MAX_AGE_S = 90 * 24 * 60 * 60;
const TOUCH_INTERVAL_MS = 60 * 1000;
const NAME_MAX = 60;

export class KdsScreenError extends Error {}

const PAIRING_TTL_MS = 24 * 60 * 60 * 1000;
// No 0/O or 1/I/L, so a code read aloud or typed on a screen is not misread.
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newPairingCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  return code;
}

/** A fresh pairing code for a kitchen display screen, e.g. a replaced tablet. The old token stops working. A Counter device has no code (ADR-110). */
export async function resetDevicePairing(
  db: Kysely<DB> | Transaction<DB>,
  input: { merchantId: string; deviceId: string },
  now = new Date(),
): Promise<{ pairingCode: string; expiresAt: Date }> {
  const pairingCode = newPairingCode();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
  const updated = await db
    .updateTable("ordering_devices")
    .set({ pairing_code: pairingCode, pairing_expires_at: expiresAt, device_token_hash: null, status: "pending" })
    .where("id", "=", input.deviceId)
    .where("type", "=", "kitchen_display")
    .where("store_id", "in", db.selectFrom("stores").select("id").where("merchant_id", "=", input.merchantId))
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) throw new KdsScreenError("Perangkat tidak ditemukan.");
  await revokeDeviceSessions(db, input.deviceId, now);
  return { pairingCode, expiresAt };
}

export interface KdsScreen {
  id: string;
  name: string;
  storeId: string;
  storeName: string;
  merchantId: string;
  merchantSlug: string;
}

export interface KdsScreenRow {
  id: string;
  code: string;
  name: string;
  status: "pending" | "active" | "disabled";
  lastSeenAt: Date | null;
  /** The code a tablet types to pair; only while it waits and the code is valid. A credential: show it to `device.manage` only. */
  pairingCode: string | null;
}

type Db = Kysely<DB> | Transaction<DB>;

export function screenName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > NAME_MAX) throw new KdsScreenError(`Isi nama layar, paling panjang ${NAME_MAX} karakter, misalnya "Dapur utama".`);
  return name;
}

async function checkStore(trx: Transaction<DB>, actor: Actor, storeId: string) {
  if (!isUuid(storeId)) throw new KdsScreenError("Cabang tidak ditemukan.");
  try {
    return await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new KdsScreenError("Cabang tidak ditemukan.");
    throw error;
  }
}

/** Adds a screen to a store and returns its one-time pairing code. The actor needs `device.manage`, checked by the caller. */
export async function createScreen(db: Kysely<DB>, actor: Actor, input: { storeId: string; name: string }, now = new Date()) {
  const name = screenName(input.name);
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, input.storeId);
    const taken = new Set(
      (await trx.selectFrom("ordering_devices").select("code").where("store_id", "=", input.storeId).where("type", "=", "kitchen_display").execute()).map(
        (row) => row.code,
      ),
    );
    let n = 1;
    while (taken.has(`DAPUR-${n}`)) n += 1;
    const code = `DAPUR-${n}`;
    const pairingCode = newPairingCode();
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
    const row = await trx
      .insertInto("ordering_devices")
      .values({ store_id: input.storeId, type: "kitchen_display", code, name, status: "pending", pairing_code: pairingCode, pairing_expires_at: expiresAt })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "ordering_devices", row.id, undefined, { store_id: input.storeId, type: "kitchen_display", code, name });
    return { screenId: row.id, code, pairingCode, expiresAt };
  });
}

export async function listScreens(db: Db, merchantId: string, storeId: string, now = new Date()): Promise<KdsScreenRow[]> {
  const rows = await db
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .select(["d.id", "d.code", "d.name", "d.status", "d.last_seen_at", "d.pairing_code", "d.pairing_expires_at"])
    .where("d.store_id", "=", storeId)
    .where("d.type", "=", "kitchen_display")
    .where("s.merchant_id", "=", merchantId)
    .orderBy("d.code")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status as KdsScreenRow["status"],
    lastSeenAt: row.last_seen_at,
    pairingCode: row.status === "pending" && row.pairing_code && row.pairing_expires_at && row.pairing_expires_at > now ? row.pairing_code : null,
  }));
}

async function loadScreen(db: Db, screenId: string): Promise<KdsScreen | null> {
  const row = await db
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select(["d.id", "d.name", "s.id as storeId", "s.name as storeName", "m.id as merchantId", "m.slug as merchantSlug"])
    .where("d.id", "=", screenId)
    .where("d.type", "=", "kitchen_display")
    .where("d.status", "=", "active")
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  return row ?? null;
}

/** Exchanges a pairing code for the screen token. The code works once and only before it expires. */
export async function pairScreen(db: Kysely<DB>, pairingCode: string, now = new Date()): Promise<{ token: string; screen: KdsScreen }> {
  const token = newSessionToken();
  const updated = await db
    .updateTable("ordering_devices")
    .set({ device_token_hash: hashSessionToken(token), pairing_code: null, pairing_expires_at: null, paired_at: now, status: "active", last_seen_at: now })
    .where("pairing_code", "=", pairingCode.trim().toUpperCase())
    .where("pairing_expires_at", ">", now)
    .where("type", "=", "kitchen_display")
    .where("status", "!=", "disabled")
    .returning("id")
    .executeTakeFirst();
  const screen = updated ? await loadScreen(db, updated.id) : null;
  if (!screen) throw new KdsScreenError("Kode salah atau sudah kedaluwarsa. Minta kode baru di Studio, menu Dapur.");
  return { token, screen };
}

/** The screen behind a token, or null when the token is unknown, the screen is disabled or paired again, or its store is closed. */
export async function authenticateScreen(db: Kysely<DB>, token: string | undefined, now = new Date()): Promise<KdsScreen | null> {
  if (!token) return null;
  const row = await db
    .selectFrom("ordering_devices")
    .select(["id", "last_seen_at"])
    .where("device_token_hash", "=", hashSessionToken(token))
    .where("type", "=", "kitchen_display")
    .executeTakeFirst();
  const screen = row ? await loadScreen(db, row.id) : null;
  if (!row || !screen) return null;
  if (!row.last_seen_at || now.getTime() - row.last_seen_at.getTime() > TOUCH_INTERVAL_MS) {
    await db.updateTable("ordering_devices").set({ last_seen_at: now }).where("id", "=", row.id).execute();
  }
  return screen;
}
