import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { DB, Json } from "@/server/db/types";
import { LOCKOUT_MESSAGE } from "@/server/auth/policy";
import { authenticate, type RequestMeta } from "@/server/auth/service";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { consumeRate, rateAvailable } from "@/server/limits";
import { createCounterSession, loadActor, loadDevice, lockKey, type CounterActor } from "./auth";
import { CounterError } from "./errors";

/*
 * Pairing a device inside the app (KSR-11, ADR-110). The pairing code from Studio is gone. The flow:
 *
 *  1. `startEnrollment`: the person signs in with email and password. Wrong credentials, a locked account
 *     and a stranger's address answer like any Counter sign-in (shared lockout per email and address, and a
 *     stricter per-address cap here). A right password without `device.manage` at any store is refused with
 *     "ask a manager"; the attempt is written to the audit log. Otherwise the answer is a short-lived pairing
 *     token (10 minutes, only its SHA-256 kept) and the stores the account may pair devices at.
 *  2. `completeEnrollment`: the pairing token, a store from that list and a name make the device. The device
 *     token is shown once; only its SHA-256 is kept. The permission and the store scope are checked again.
 *     The same Idempotency-Key after a lost answer gives the same device a new token, as long as the first
 *     token was never used.
 *
 * The pairing token opens nothing else: every other Counter route needs a device token and a cashier session.
 */

export const ENROLL_TTL_MS = 10 * 60 * 1000;
/** Devices a store may hold at once (pending and active); a disabled one frees its place. */
export const MAX_DEVICES_PER_STORE = 20;

const MANAGER_REQUIRED =
  "Akun ini tidak boleh memasang perangkat. Minta manajer atau pemilik toko memasang perangkat ini dari akunnya.";
const ENROLL_ENDED = "Sesi pemasangan berakhir. Masuk lagi untuk memasang perangkat.";

export interface EnrollStore {
  id: string;
  code: string;
  name: string;
  merchantName: string;
}

export interface EnrollmentStart {
  enrollToken: string;
  expiresAt: Date;
  account: { name: string };
  stores: EnrollStore[];
}

export interface EnrolledDevice {
  deviceToken: string;
  merchantId: string;
  device: { id: string; code: string; name: string };
  store: { id: string; code: string; name: string };
  /** Present when the account may use Counter at the store: it is signed in on the new device at once. */
  session: { sessionToken: string; expiresAt: Date; cashier: Pick<CounterActor, "membershipId" | "fullName" | "email" | "roleName"> & { permissions: string[] } } | null;
}

type Db = Kysely<DB> | Transaction<DB>;

interface Eligible extends EnrollStore {
  membershipId: string;
  merchantId: string;
}

/**
 * The stores an account may pair devices at: an active staff membership (a platform admin's support
 * membership is not one) whose role holds `device.manage`, at an active store of an active merchant that
 * the membership's store list reaches (no list means every store of the merchant).
 */
async function eligibleStores(db: Db, userId: string, storeId?: string): Promise<Eligible[]> {
  let query = db
    .selectFrom("memberships as ms")
    .innerJoin("merchants as m", "m.id", "ms.merchant_id")
    .innerJoin("role_permissions as rp", "rp.role_id", "ms.role_id")
    .innerJoin("stores as s", "s.merchant_id", "ms.merchant_id")
    .select(["ms.id as membershipId", "m.id as merchantId", "m.name as merchantName", "s.id", "s.code", "s.name"])
    .where("ms.user_id", "=", userId)
    .where("ms.status", "=", "active")
    .where("ms.is_platform_support", "=", false)
    .where("rp.permission_code", "=", "device.manage")
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where((eb) =>
      eb.or([
        eb.not(eb.exists(eb.selectFrom("membership_stores as mst").select("mst.store_id").whereRef("mst.membership_id", "=", "ms.id"))),
        eb.exists(
          eb.selectFrom("membership_stores as mst").select("mst.store_id").whereRef("mst.membership_id", "=", "ms.id").whereRef("mst.store_id", "=", "s.id"),
        ),
      ]),
    )
    .orderBy("m.name")
    .orderBy("s.name");
  if (storeId) query = query.where("s.id", "=", storeId);
  return query.execute();
}

/** One audit row for a pairing event. Never holds a token or a password. */
async function auditEnrollment(
  db: Db,
  row: { merchantId: string; storeId: string | null; recordId: string; membershipId: string | null; deviceId: string | null; event: string; detail?: Record<string, unknown> },
  now: Date,
) {
  await db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: row.merchantId,
      store_id: row.storeId,
      table_name: "ordering_devices",
      record_id: row.recordId,
      changed_by: row.membershipId,
      changed_via: "counter",
      device_id: row.deviceId,
      old_value: null,
      new_value: JSON.stringify({ event: row.event, ...row.detail }) as unknown as Json,
      created_at: now,
    })
    .execute();
}

/** A refused pairing is written under every merchant the account works at, so each owner can read it. */
async function auditRefusal(db: Db, userId: string, recordId: string, event: string, detail: Record<string, unknown>, now: Date) {
  const memberships = await db
    .selectFrom("memberships")
    .select(["id", "merchant_id"])
    .where("user_id", "=", userId)
    .where("status", "=", "active")
    .where("is_platform_support", "=", false)
    .execute();
  for (const m of memberships) {
    await auditEnrollment(db, { merchantId: m.merchant_id, storeId: null, recordId, membershipId: m.id, deviceId: null, event, detail }, now);
  }
}

/** Step 1: sign in for pairing. */
export async function startEnrollment(
  db: Kysely<DB>,
  input: { email: string; password: string },
  meta: RequestMeta,
  now = new Date(),
): Promise<EnrollmentStart> {
  const ipKey = meta.ip ?? "unknown";
  // Only failures are counted (after the attempt), so a right password never spends the budget.
  if (!(await rateAvailable(db, "counter_enroll_ip", ipKey, undefined, now))) {
    throw new CounterError("rate_limited", "Terlalu banyak percobaan dari jaringan ini. Tunggu 15 menit, lalu coba lagi.");
  }
  const result = await authenticate(db, input.email, input.password, meta, now);
  if (!result.ok) {
    await consumeRate(db, "counter_enroll_ip", ipKey, undefined, now);
    throw new CounterError("unauthorized", result.reason === "locked" ? LOCKOUT_MESSAGE : "Email atau kata sandi salah.", { reason: result.reason });
  }

  const user = await db.selectFrom("users").select("full_name").where("id", "=", result.userId).executeTakeFirstOrThrow();
  const stores = await eligibleStores(db, result.userId);
  const id = randomUUID();
  if (stores.length === 0) {
    await db
      .insertInto("counter_enrollments")
      .values({ id, user_id: result.userId, token_hash: null, status: "denied", ip: meta.ip, user_agent: meta.userAgent?.slice(0, 300) ?? null, created_at: now, expires_at: now })
      .execute();
    await auditRefusal(db, result.userId, id, "enroll_refused", { reason: "manager_required" }, now);
    throw new CounterError("forbidden", MANAGER_REQUIRED, { reason: "manager_required", permission: "device.manage" });
  }

  const enrollToken = newSessionToken();
  const expiresAt = new Date(now.getTime() + ENROLL_TTL_MS);
  await db
    .insertInto("counter_enrollments")
    .values({ id, user_id: result.userId, token_hash: hashSessionToken(enrollToken), status: "open", ip: meta.ip, user_agent: meta.userAgent?.slice(0, 300) ?? null, created_at: now, expires_at: expiresAt })
    .execute();
  // Old rows only slow the table down; a week is plenty to read an attempt back.
  await db.deleteFrom("counter_enrollments").where("expires_at", "<", new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)).execute();
  return {
    enrollToken,
    expiresAt,
    account: { name: user.full_name },
    stores: stores.map((s) => ({ id: s.id, code: s.code, name: s.name, merchantName: s.merchantName })),
  };
}

/** Leaves the pairing (the person went back, or the screen closed): the token stops working. */
export async function cancelEnrollment(db: Kysely<DB>, token: string, now = new Date()): Promise<void> {
  await db
    .updateTable("counter_enrollments")
    .set({ status: "revoked", expires_at: now })
    .where("token_hash", "=", hashSessionToken(token))
    .where("status", "=", "open")
    .execute();
}

/** The lowest free POS-NN of the store, at most 8 characters. */
function nextDeviceCode(taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const code = `POS-${String(n).padStart(2, "0")}`;
    if (!taken.has(code)) return code;
  }
}

/** The name a person types, tidied; empty means "use the code". */
function cleanName(raw: string | undefined): string {
  return (raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

function cashierView(actor: Omit<CounterActor, "sessionId">) {
  return { membershipId: actor.membershipId, fullName: actor.fullName, email: actor.email, roleName: actor.roleName, permissions: [...actor.permissions].sort() };
}

async function signedIn(db: Db, deviceId: string, membershipId: string, now: Date): Promise<EnrolledDevice["session"]> {
  const device = await loadDevice(db as Kysely<DB>, deviceId);
  const actor = device ? await loadActor(db as Kysely<DB>, device, { membershipId }) : null;
  if (!device || !actor) return null;
  const session = await createCounterSession(db as Kysely<DB>, device, actor, now);
  return { sessionToken: session.sessionToken, expiresAt: session.expiresAt, cashier: cashierView(actor) };
}

/** Step 2: make the device. `requestId` is the Idempotency-Key of the call. */
export async function completeEnrollment(
  db: Kysely<DB>,
  token: string,
  input: { storeId: string; name?: string; appVersion?: string; requestId: string },
  now = new Date(),
): Promise<EnrolledDevice> {
  const enrollment = await db
    .selectFrom("counter_enrollments as e")
    .innerJoin("users as u", "u.id", "e.user_id")
    .select(["e.id", "e.user_id", "e.status", "e.expires_at", "e.request_id", "e.device_id"])
    .where("e.token_hash", "=", hashSessionToken(token))
    .where("u.disabled_at", "is", null)
    .executeTakeFirst();
  if (!enrollment || enrollment.expires_at <= now || (enrollment.status !== "open" && enrollment.status !== "used")) {
    throw new CounterError("unauthorized", ENROLL_ENDED);
  }
  if (enrollment.status === "used") return reissue(db, enrollment, input, now);

  if (!(await consumeRate(db, "counter_enroll_account", enrollment.user_id, undefined, now))) {
    throw new CounterError("rate_limited", "Terlalu banyak perangkat dipasang dari akun ini dalam satu jam. Coba lagi nanti.");
  }

  return db
    .transaction()
    .execute((trx) => makeDevice(trx, enrollment, input, now))
    .catch(async (error: unknown) => {
      if (!(error instanceof StoreNotAllowed)) throw error;
      // Written outside the transaction that is rolling back. The same answer for a store that does not
      // exist, is another merchant's, or is out of this account's reach.
      await auditRefusal(db, enrollment.user_id, enrollment.id, "enroll_refused", { reason: "store_not_allowed", storeId: input.storeId }, now);
      throw new CounterError("forbidden", MANAGER_REQUIRED, { reason: "manager_required", permission: "device.manage" });
    });
}

class StoreNotAllowed extends Error {}

async function makeDevice(
  trx: Transaction<DB>,
  enrollment: { id: string; user_id: string },
  input: { storeId: string; name?: string; appVersion?: string; requestId: string },
  now: Date,
): Promise<EnrolledDevice> {
  {
    // The enrollment row first: two calls with one token make one device.
    const locked = await trx
      .selectFrom("counter_enrollments")
      .select(["status"])
      .where("id", "=", enrollment.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (locked.status !== "open") throw new CounterError("unauthorized", ENROLL_ENDED);

    const [store] = await eligibleStores(trx, enrollment.user_id, input.storeId);
    if (!store) throw new StoreNotAllowed();

    await lockKey(trx, `enroll:${store.id}`);
    const existing = await trx
      .selectFrom("ordering_devices")
      .select(["code", "status"])
      .where("store_id", "=", store.id)
      .where("type", "=", "console")
      .execute();
    if (existing.filter((d) => d.status !== "disabled").length >= MAX_DEVICES_PER_STORE) {
      throw new CounterError("unprocessable", `Cabang ini sudah punya ${MAX_DEVICES_PER_STORE} perangkat. Nonaktifkan yang tidak dipakai di Servana Studio, lalu pasang lagi.`, {
        reason: "device_limit",
      });
    }
    const code = nextDeviceCode(new Set(existing.map((d) => d.code)));
    const name = cleanName(input.name) || code;
    if (name.length > 60) throw new CounterError("invalid_input", "Nama perangkat paling banyak 60 huruf.", { field: "name" });

    const deviceToken = newSessionToken();
    const device = await trx
      .insertInto("ordering_devices")
      .values({
        store_id: store.id,
        type: "console",
        code,
        name,
        status: "active",
        device_token_hash: hashSessionToken(deviceToken),
        paired_at: now,
        app_version: input.appVersion?.slice(0, 40) ?? null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("counter_enrollments")
      .set({ status: "used", used_at: now, request_id: input.requestId, device_id: device.id })
      .where("id", "=", enrollment.id)
      .execute();
    await auditEnrollment(trx, { merchantId: store.merchantId, storeId: store.id, recordId: device.id, membershipId: store.membershipId, deviceId: device.id, event: "enrolled", detail: { code, name } }, now);
    return {
      deviceToken,
      merchantId: store.merchantId,
      device: { id: device.id, code, name },
      store: { id: store.id, code: store.code, name: store.name },
      session: await signedIn(trx, device.id, store.membershipId, now),
    };
  }
}

/**
 * The same call again after the answer was lost: the device exists, and its first token never reached the
 * app (no request has used it), so the device gets a new token and the old one stops. Anything else is a
 * pairing token that has been used.
 */
async function reissue(
  db: Kysely<DB>,
  enrollment: { id: string; user_id: string; request_id: string | null; device_id: string | null },
  input: { requestId: string },
  now: Date,
): Promise<EnrolledDevice> {
  if (!enrollment.device_id || enrollment.request_id !== input.requestId) throw new CounterError("unauthorized", ENROLL_ENDED);
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("ordering_devices as d")
      .innerJoin("stores as s", "s.id", "d.store_id")
      .select(["d.id", "d.code", "d.name", "d.status", "d.last_seen_at", "s.id as storeId", "s.code as storeCode", "s.name as storeName", "s.merchant_id"])
      .where("d.id", "=", enrollment.device_id!)
      .forUpdate("d")
      .executeTakeFirst();
    // A request already used the first token: the app has it, so there is nothing to give again.
    if (!row || row.status !== "active" || row.last_seen_at) throw new CounterError("unauthorized", ENROLL_ENDED);
    const [store] = await eligibleStores(trx, enrollment.user_id, row.storeId);
    if (!store) throw new CounterError("forbidden", MANAGER_REQUIRED, { reason: "manager_required", permission: "device.manage" });
    const deviceToken = newSessionToken();
    await trx.updateTable("ordering_devices").set({ device_token_hash: hashSessionToken(deviceToken) }).where("id", "=", row.id).execute();
    await trx.updateTable("counter_sessions").set({ revoked_at: now }).where("device_id", "=", row.id).where("revoked_at", "is", null).execute();
    await auditEnrollment(trx, { merchantId: store.merchantId, storeId: store.id, recordId: row.id, membershipId: store.membershipId, deviceId: row.id, event: "token_reissued" }, now);
    return {
      deviceToken,
      merchantId: store.merchantId,
      device: { id: row.id, code: row.code, name: row.name },
      store: { id: row.storeId, code: row.storeCode, name: row.storeName },
      session: await signedIn(trx, row.id, store.membershipId, now),
    };
  });
}
