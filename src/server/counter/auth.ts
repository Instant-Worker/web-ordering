import { randomInt } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { LOCKOUT_MESSAGE } from "@/server/auth/policy";
import { authenticate, type RequestMeta } from "@/server/auth/service";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { ensureSupportMembership } from "@/server/platform/support";
import { CounterError } from "./errors";

/*
 * Two credentials guard the Counter API (ADR-017):
 *  - the device token, given once when a device is paired with the code Servana Studio shows, and
 *  - the cashier session token, from signing in with email and password on that device.
 * Only SHA-256 hashes of both are stored. A session works only on the device it was made on.
 */

export const PAIRING_TTL_MS = 24 * 60 * 60 * 1000;
/** Long enough for a double shift; the app signs in again after it. */
export const COUNTER_SESSION_TTL_MS = 18 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
// No 0/O or 1/I/L, so a code read aloud or typed on a till is not misread.
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export interface CounterDevice {
  id: string;
  code: string;
  name: string;
  storeId: string;
  storeCode: string;
  storeName: string;
  timezone: string;
  merchantId: string;
  merchantSlug: string;
  merchantName: string;
}

export interface CounterActor {
  sessionId: string | null;
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  roleName: string;
  permissions: ReadonlySet<string>;
}

export function newPairingCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  return code;
}

/**
 * Registers a Counter device for a store and returns its one-time pairing code. Called from Servana
 * Studio by staff with `device.manage`; the caller has already checked the store belongs to the merchant.
 */
export async function registerCounterDevice(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; code: string; name: string },
  now = new Date(),
): Promise<{ deviceId: string; pairingCode: string; expiresAt: Date }> {
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("id", "=", input.storeId)
    .where("merchant_id", "=", input.merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new CounterError("not_found", "Toko tidak ditemukan.");

  const pairingCode = newPairingCode();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
  const device = await db
    .insertInto("ordering_devices")
    .values({
      store_id: input.storeId,
      type: "console",
      code: input.code,
      name: input.name,
      status: "pending",
      pairing_code: pairingCode,
      pairing_expires_at: expiresAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { deviceId: device.id, pairingCode, expiresAt };
}

/** A fresh pairing code for an existing device, e.g. a replaced tablet. The old device token stops working. */
export async function resetDevicePairing(
  db: Kysely<DB>,
  input: { merchantId: string; deviceId: string },
  now = new Date(),
): Promise<{ pairingCode: string; expiresAt: Date }> {
  const pairingCode = newPairingCode();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
  const updated = await db
    .updateTable("ordering_devices")
    .set({ pairing_code: pairingCode, pairing_expires_at: expiresAt, device_token_hash: null, status: "pending" })
    .where("id", "=", input.deviceId)
    .where("type", "in", ["console", "kitchen_display"])
    .where("store_id", "in", db.selectFrom("stores").select("id").where("merchant_id", "=", input.merchantId))
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) throw new CounterError("not_found", "Perangkat tidak ditemukan.");
  await revokeDeviceSessions(db, input.deviceId, now);
  return { pairingCode, expiresAt };
}

export async function revokeDeviceSessions(db: Kysely<DB>, deviceId: string, now = new Date()): Promise<void> {
  await db
    .updateTable("counter_sessions")
    .set({ revoked_at: now })
    .where("device_id", "=", deviceId)
    .where("revoked_at", "is", null)
    .execute();
}

/** Exchanges a pairing code for the device token. The code works once and only before it expires. */
export async function pairDevice(
  db: Kysely<DB>,
  input: { pairingCode: string; appVersion: string | null },
  now = new Date(),
): Promise<{ deviceToken: string; device: CounterDevice }> {
  const token = newSessionToken();
  const updated = await db
    .updateTable("ordering_devices")
    .set({
      device_token_hash: hashSessionToken(token),
      pairing_code: null,
      pairing_expires_at: null,
      paired_at: now,
      status: "active",
      app_version: input.appVersion,
      last_seen_at: now,
    })
    .where("pairing_code", "=", input.pairingCode.trim().toUpperCase())
    .where("pairing_expires_at", ">", now)
    .where("type", "=", "console")
    .where("status", "!=", "disabled")
    .returning("id")
    .executeTakeFirst();
  if (!updated) throw new CounterError("unauthorized", "Kode pasang salah atau sudah kedaluwarsa. Minta kode baru di Servana Studio.");
  const device = await loadDevice(db, updated.id);
  if (!device) throw new CounterError("unauthorized", "Toko untuk perangkat ini tidak aktif.");
  return { deviceToken: token, device };
}

export async function loadDevice(db: Kysely<DB>, deviceId: string): Promise<CounterDevice | null> {
  const row = await db
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select([
      "d.id",
      "d.code",
      "d.name",
      "s.id as storeId",
      "s.code as storeCode",
      "s.name as storeName",
      "s.timezone",
      "m.id as merchantId",
      "m.slug as merchantSlug",
      "m.name as merchantName",
    ])
    .where("d.id", "=", deviceId)
    .where("d.type", "=", "console")
    .where("d.status", "=", "active")
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  return row ?? null;
}

/** The device behind a device token, or an `unauthorized` error when it is unknown, disabled or its store is closed. */
export async function authenticateDevice(db: Kysely<DB>, token: string, now = new Date()): Promise<CounterDevice> {
  const row = await db
    .selectFrom("ordering_devices")
    .select(["id", "last_seen_at"])
    .where("device_token_hash", "=", hashSessionToken(token))
    .executeTakeFirst();
  const device = row ? await loadDevice(db, row.id) : null;
  if (!row || !device) throw new CounterError("unauthorized", "Perangkat belum terpasang atau sudah dinonaktifkan.");
  if (!row.last_seen_at || now.getTime() - row.last_seen_at.getTime() > SESSION_TOUCH_INTERVAL_MS) {
    await db.updateTable("ordering_devices").set({ last_seen_at: now }).where("id", "=", row.id).execute();
  }
  return device;
}

/**
 * The cashier's membership at the device's merchant with its permissions, or null when the cashier
 * may not use Counter at this store (no active membership, store not in their list, or no
 * `counter.access`).
 */
export async function loadActor(
  db: Kysely<DB>,
  device: CounterDevice,
  where: { userId: string } | { membershipId: string },
): Promise<Omit<CounterActor, "sessionId"> | null> {
  let query = db
    .selectFrom("memberships as ms")
    .innerJoin("users as u", "u.id", "ms.user_id")
    .innerJoin("roles as r", "r.id", "ms.role_id")
    .select([
      "ms.id",
      "ms.is_platform_support",
      "u.id as userId",
      "u.full_name",
      "u.email",
      "u.is_platform_admin",
      "r.name as roleName",
      "r.id as roleId",
    ])
    .where("ms.merchant_id", "=", device.merchantId)
    .where("ms.status", "=", "active")
    .where("u.disabled_at", "is", null);
  query = "userId" in where ? query.where("ms.user_id", "=", where.userId) : query.where("ms.id", "=", where.membershipId);
  const membership = await query.executeTakeFirst();
  if (!membership) return null;

  // A platform admin works at any store with every permission while they are one (ADR-033).
  if (membership.is_platform_support) {
    if (!membership.is_platform_admin) return null;
    const all = await db.selectFrom("permissions").select("code").execute();
    return {
      membershipId: membership.id,
      userId: membership.userId,
      fullName: membership.full_name,
      email: membership.email,
      roleName: "Admin platform",
      permissions: new Set(all.map((row) => row.code)),
    };
  }

  const [stores, permissions] = await Promise.all([
    db.selectFrom("membership_stores").select("store_id").where("membership_id", "=", membership.id).execute(),
    db.selectFrom("role_permissions").select("permission_code").where("role_id", "=", membership.roleId).execute(),
  ]);
  // No rows means every store of the merchant.
  if (stores.length > 0 && !stores.some((row) => row.store_id === device.storeId)) return null;
  const granted = new Set(permissions.map((row) => row.permission_code));
  if (!granted.has("counter.access")) return null;

  return {
    membershipId: membership.id,
    userId: membership.userId,
    fullName: membership.full_name,
    email: membership.email,
    roleName: membership.roleName,
    permissions: granted,
  };
}

/** Email and password sign-in on a device. Wrong credentials, lockout and missing access share one answer each. */
export async function signIn(
  db: Kysely<DB>,
  device: CounterDevice,
  input: { email: string; password: string },
  meta: RequestMeta,
  now = new Date(),
): Promise<{ sessionToken: string; expiresAt: Date; actor: CounterActor }> {
  const result = await authenticate(db, input.email, input.password, meta, now);
  if (!result.ok) {
    throw new CounterError(
      "unauthorized",
      result.reason === "locked"
        ? LOCKOUT_MESSAGE
        : "Email atau password salah.",
      { reason: result.reason },
    );
  }
  let actor = await loadActor(db, device, { userId: result.userId });
  if (!actor) {
    // A platform admin without a membership here gets their support membership on first sign-in.
    const user = await db.selectFrom("users").select("is_platform_admin").where("id", "=", result.userId).executeTakeFirst();
    if (user?.is_platform_admin && (await ensureSupportMembership(db, result.userId, device.merchantId, now))) {
      actor = await loadActor(db, device, { userId: result.userId });
    }
  }
  if (!actor) throw new CounterError("forbidden", "Akun ini tidak punya akses kasir di toko ini.");

  const sessionToken = newSessionToken();
  const expiresAt = new Date(now.getTime() + COUNTER_SESSION_TTL_MS);
  const session = await db
    .insertInto("counter_sessions")
    .values({
      device_id: device.id,
      membership_id: actor.membershipId,
      token_hash: hashSessionToken(sessionToken),
      created_at: now,
      last_seen_at: now,
      expires_at: expiresAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { sessionToken, expiresAt, actor: { ...actor, sessionId: session.id } };
}

export async function resolveSession(db: Kysely<DB>, device: CounterDevice, token: string, now = new Date()): Promise<CounterActor> {
  const session = await db
    .selectFrom("counter_sessions")
    .select(["id", "membership_id", "last_seen_at"])
    .where("token_hash", "=", hashSessionToken(token))
    .where("device_id", "=", device.id)
    .where("revoked_at", "is", null)
    .where("expires_at", ">", now)
    .executeTakeFirst();
  const actor = session ? await loadActor(db, device, { membershipId: session.membership_id }) : null;
  if (!session || !actor) throw new CounterError("unauthorized", "Sesi kasir berakhir. Masuk lagi.");
  if (now.getTime() - session.last_seen_at.getTime() > SESSION_TOUCH_INTERVAL_MS) {
    await db.updateTable("counter_sessions").set({ last_seen_at: now }).where("id", "=", session.id).execute();
  }
  return { ...actor, sessionId: session.id };
}

export async function signOut(db: Kysely<DB>, sessionId: string, now = new Date()): Promise<void> {
  await db.updateTable("counter_sessions").set({ revoked_at: now }).where("id", "=", sessionId).where("revoked_at", "is", null).execute();
}

/**
 * The cashier who did an offline command. They must have had a session on this device that was live
 * at the device time of the command, so a device cannot attribute work to someone who never signed in
 * on it. Permissions are the cashier's current ones.
 */
export async function offlineActor(
  db: Kysely<DB>,
  device: CounterDevice,
  membershipId: string,
  at: Date,
): Promise<CounterActor> {
  const session = await db
    .selectFrom("counter_sessions")
    .select("id")
    .where("device_id", "=", device.id)
    .where("membership_id", "=", membershipId)
    .where("created_at", "<=", at)
    .where("expires_at", ">", at)
    .where((eb) => eb.or([eb("revoked_at", "is", null), eb("revoked_at", ">", at)]))
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  const actor = session ? await loadActor(db, device, { membershipId }) : null;
  if (!session || !actor) {
    throw new CounterError("forbidden", "Kasir ini tidak sedang masuk di perangkat ini pada waktu perintah dibuat.");
  }
  return { ...actor, sessionId: session.id };
}

export function requirePermission(actor: Pick<CounterActor, "permissions">, permission: string): void {
  if (!actor.permissions.has(permission)) {
    throw new CounterError("forbidden", "Akun ini tidak punya izin untuk tindakan ini.", { permission });
  }
}

/** Serialises work per key inside the current transaction (e.g. one payment at a time per order). */
export async function lockKey(db: Kysely<DB>, key: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(db);
}
