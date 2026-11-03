import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { LOCKOUT_MAX_FAILURES } from "@/server/auth/policy";
import {
  authenticate,
  createSession,
  getSessionUser,
  listMerchantAccess,
  revokeSession,
} from "@/server/auth/service";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const meta = { ip: "127.0.0.1", userAgent: "vitest" };

describe.skipIf(!testDatabaseUrl)("auth service against PostgreSQL", () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();

    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const merchant = await db
      .insertInto("merchants")
      .values({ name: "Test Cafe", slug: "test-cafe" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const role = await db
      .insertInto("roles")
      .values({ merchant_id: merchant.id, name: "Kasir" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("role_permissions").values({ role_id: role.id, permission_code: "menu.read" }).execute();
    const user = await db
      .insertInto("users")
      .values({ email: "staff@test.id", full_name: "Staff", password_hash: await hashPassword("password-staff-1") })
      .returning("id")
      .executeTakeFirstOrThrow();
    userId = user.id;
    await db
      .insertInto("memberships")
      .values({ user_id: userId, merchant_id: merchant.id, role_id: role.id, status: "active" })
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("signs in with a case-insensitive email", async () => {
    expect(await authenticate(db, " STAFF@test.id ", "password-staff-1", meta)).toEqual({ ok: true, userId });
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    expect(await authenticate(db, "staff@test.id", "wrong-password", meta)).toEqual({ ok: false, reason: "invalid" });
    expect(await authenticate(db, "nobody@test.id", "wrong-password", meta)).toEqual({ ok: false, reason: "invalid" });
  });

  it("locks the email after repeated failures from the SAME IP, even for the right password", async () => {
    const email = "locked@test.id";
    await db
      .insertInto("users")
      .values({ email, full_name: "Locked", password_hash: await hashPassword("password-locked-1") })
      .execute();
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) {
      await authenticate(db, email, "wrong-password", meta);
    }
    expect(await authenticate(db, email, "password-locked-1", meta)).toEqual({ ok: false, reason: "locked" });
  });

  it("does NOT lock out owner when attacker fails from a DIFFERENT IP (#712)", async () => {
    const email = "owner-different-ip@test.id";
    await db
      .insertInto("users")
      .values({ email, full_name: "Owner", password_hash: await hashPassword("owner-password-1") })
      .execute();
    await db.deleteFrom("login_attempts").where("email", "=", email).execute();

    // Attacker from IP 10.0.0.1 makes 5 failed attempts
    const attackerMeta = { ip: "10.0.0.1", userAgent: "attacker" };
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i++) {
      await authenticate(db, email, "wrong-password", attackerMeta);
    }

    // Owner from IP 192.168.1.1 tries with CORRECT password - should succeed (not locked)
    const ownerMeta = { ip: "192.168.1.1", userAgent: "owner-browser" };
    const result = await authenticate(db, email, "owner-password-1", ownerMeta);
    expect(result).toEqual({ ok: true, userId: expect.any(String) });
  });

  it("creates, resolves and revokes a session", async () => {
    const { token } = await createSession(db, userId, meta);
    const user = await getSessionUser(db, token);
    expect(user?.email).toBe("staff@test.id");

    const access = await listMerchantAccess(db, user!);
    expect(access).toHaveLength(1);
    expect([...access[0].permissions]).toEqual(["menu.read"]);

    await revokeSession(db, token);
    expect(await getSessionUser(db, token)).toBeNull();
  });

  it("rejects an expired session and a disabled user", async () => {
    const past = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const expired = await createSession(db, userId, meta, past);
    expect(await getSessionUser(db, expired.token)).toBeNull();

    const live = await createSession(db, userId, meta);
    await db.updateTable("users").set({ disabled_at: new Date() }).where("id", "=", userId).execute();
    expect(await getSessionUser(db, live.token)).toBeNull();
    await db.updateTable("users").set({ disabled_at: null }).where("id", "=", userId).execute();
  });
});
