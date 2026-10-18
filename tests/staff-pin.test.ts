import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { checkPin, getPinStatus, PIN_LOCK_MS, PIN_MAX_FAILURES, pinProblem, setOwnPin } from "@/server/staff/pin";
import { clearMemberPin, listStaff, StaffError } from "@/server/staff/staff";

/*
 * A staff member's approval PIN (#158, ADR-057): set by themselves, hashed, locked after five wrong
 * tries, and cleared by someone with reach over them.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-10-17T12:00:00+07:00");
const PIN = "246813";

describe.skipIf(!testDatabaseUrl)("approval PIN against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  const actor = (key: string) => ({ merchantId: MERCHANT, membershipId: member[key] });
  const row = (key: string) =>
    db.selectFrom("memberships").select(["pin_hash", "pin_set_at", "pin_failed_count", "pin_locked_until"]).where("id", "=", member[key]).executeTakeFirstOrThrow();
  /** checkPin runs in the caller's transaction, which commits whatever the answer. */
  const check = (key: string, pin: string, now: Date) => db.transaction().execute((trx) => checkPin(trx, MERCHANT, member[key], pin, now));

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const manajer = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow()).id;
    await db
      .insertInto("role_permissions")
      .values(["counter.access", "order.void", "order.cancel", "order.discount", "staff.manage"].map((code) => ({ role_id: manajer, permission_code: code })))
      .execute();
    for (const [key, roleId] of [["owner", OWNER_ROLE], ["budi", manajer], ["sari", manajer]] as const) {
      const user = await db.insertInto("users").values({ email: `${key}@nostro.test`, full_name: key, password_hash: "x" }).returning("id").executeTakeFirstOrThrow();
      member[key] = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    }
    // Budi manages Tebet only, so he cannot touch the owner's or Sari's (every store) PIN.
    await db.insertInto("membership_stores").values({ membership_id: member.budi, merchant_id: MERCHANT, store_id: STORE }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("takes only six digits that are not a repeat or a straight run", () => {
    expect(pinProblem("12345")).toMatch(/6 angka/);
    expect(pinProblem("12a456")).toMatch(/6 angka/);
    expect(pinProblem("1234567")).toMatch(/6 angka/);
    expect(pinProblem("777777")).toMatch(/sama semua/);
    expect(pinProblem("123456")).toMatch(/berurutan/);
    expect(pinProblem("654321")).toMatch(/berurutan/);
    expect(pinProblem(PIN)).toBeNull();
  });

  it("stores a salted hash of the member's own PIN, never the PIN", async () => {
    await expect(setOwnPin(db, actor("sari"), "135790", "135791")).rejects.toThrow(StaffError);
    await expect(setOwnPin(db, actor("sari"), "111111", "111111")).rejects.toThrow(/sama semua/);
    await expect(setOwnPin(db, { merchantId: MERCHANT, membershipId: null }, PIN, PIN)).rejects.toThrow(StaffError);
    await setOwnPin(db, actor("budi"), PIN, PIN, NOON);
    await setOwnPin(db, actor("sari"), PIN, PIN, NOON);
    const budi = await row("budi");
    const sari = await row("sari");
    expect(budi.pin_hash).toBeTruthy();
    expect(budi.pin_hash).not.toContain(PIN);
    expect(budi.pin_hash).not.toBe(sari.pin_hash);
    expect(await getPinStatus(db, MERCHANT, member.budi, NOON)).toEqual({ set: true, setAt: NOON, lockedUntil: null });
    const staff = await listStaff(db, MERCHANT);
    expect(staff.find((s) => s.membershipId === member.budi)?.pinSet).toBe(true);
    expect(staff.find((s) => s.membershipId === member.owner)?.pinSet).toBe(false);
    const audit = await db.selectFrom("settings_audit_log").select("record_id").where("table_name", "=", "memberships.pin").execute();
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it("counts wrong PINs, locks at the fifth for 15 minutes, and a right PIN resets the count", async () => {
    expect(await check("owner", PIN, NOON)).toEqual({ ok: false, reason: "no_pin" });
    expect(await check("budi", "975318", NOON)).toEqual({ ok: false, reason: "wrong_pin", left: PIN_MAX_FAILURES - 1 });
    expect(await check("budi", PIN, NOON)).toEqual({ ok: true });
    expect((await row("budi")).pin_failed_count).toBe(0);

    for (let i = 1; i < PIN_MAX_FAILURES; i++) expect((await check("budi", "975318", NOON)).ok).toBe(false);
    const locked = await check("budi", "975318", NOON);
    expect(locked).toEqual({ ok: false, reason: "locked", lockedUntil: new Date(NOON.getTime() + PIN_LOCK_MS) });
    // The right PIN does not open a locked PIN early.
    expect(await check("budi", PIN, new Date(NOON.getTime() + 60_000))).toMatchObject({ ok: false, reason: "locked" });
    expect((await getPinStatus(db, MERCHANT, member.budi, NOON)).lockedUntil).toEqual(locked.ok ? null : locked.lockedUntil);
    // After the lock a wrong PIN starts a fresh count; a right one works.
    const after = new Date(NOON.getTime() + PIN_LOCK_MS + 1000);
    expect(await check("budi", "975318", after)).toEqual({ ok: false, reason: "wrong_pin", left: PIN_MAX_FAILURES - 1 });
    expect(await check("budi", PIN, after)).toEqual({ ok: true });
  });

  it("lets a new PIN open a locked one", async () => {
    for (let i = 0; i < PIN_MAX_FAILURES; i++) await check("sari", "975318", NOON);
    expect((await row("sari")).pin_locked_until).not.toBeNull();
    await setOwnPin(db, actor("sari"), "135792", "135792", NOON);
    expect(await row("sari")).toMatchObject({ pin_failed_count: 0, pin_locked_until: null });
    expect(await check("sari", "135792", NOON)).toEqual({ ok: true });
  });

  it("clears another member's PIN only with reach over them", async () => {
    await expect(clearMemberPin(db, actor("budi"), member.sari)).rejects.toThrow(StaffError);
    expect((await row("sari")).pin_hash).not.toBeNull();
    await clearMemberPin(db, actor("owner"), member.sari);
    expect(await row("sari")).toMatchObject({ pin_hash: null, pin_set_at: null, pin_failed_count: 0, pin_locked_until: null });
    expect(await check("sari", "135792", NOON)).toEqual({ ok: false, reason: "no_pin" });
  });

  it("sends a member who wants their own PIN gone to set a new one", async () => {
    await expect(clearMemberPin(db, actor("owner"), member.owner)).rejects.toThrow("Ganti PIN Anda sendiri di halaman PIN persetujuan.");
  });
});
