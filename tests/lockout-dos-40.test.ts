import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { LOCKOUT_MAX_FAILURES } from "@/server/auth/policy";
import { authenticate } from "@/server/auth/service";
import type { DB } from "@/server/db/types";

// Test database URL - runs only if TEST_DATABASE_URL is set
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("lockout per email+IP prevents DoS (#712)", () => {
  let db: Kysely<DB>;
  const ownerEmail = "owner@lockout-test.id";
  const ownerPassword = "owner-password-1";

  beforeAll(async () => {
    if (!testDatabaseUrl) return;
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    // Clean up and create owner user
    await db.deleteFrom("users").where("email", "=", ownerEmail).execute();
    await db.insertInto("users").values({
      email: ownerEmail,
      full_name: "Owner",
      password_hash: await hashPassword(ownerPassword),
    }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("owner from different IP is NOT locked out by attacker's attempts (DoS fixed)", async () => {
    if (!testDatabaseUrl) return;
    
    // Clean login_attempts for this email
    await db.deleteFrom("login_attempts").where("email", "=", ownerEmail).execute();
    
    // Attacker from IP 10.0.0.1 makes 5 failed attempts
    const attackerMeta = { ip: "10.0.0.1", userAgent: "attacker" };
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i++) {
      await authenticate(db, ownerEmail, "wrong-password", attackerMeta);
    }
    
    // Owner from IP 192.168.1.1 tries with CORRECT password - should succeed (NOT locked)
    const ownerMeta = { ip: "192.168.1.1", userAgent: "owner-browser" };
    const result = await authenticate(db, ownerEmail, ownerPassword, ownerMeta);
    
    // Owner should succeed because lockout is per (email + IP)
    expect(result).toEqual({ ok: true, userId: expect.any(String) });
  });

  it("attacker from different IP does NOT lock out owner (second scenario)", async () => {
    if (!testDatabaseUrl) return;
    
    // Clean login_attempts for this email
    await db.deleteFrom("login_attempts").where("email", "=", ownerEmail).execute();
    
    // Attacker from IP 10.0.0.2 makes 5 failed attempts
    const attackerMeta = { ip: "10.0.0.2", userAgent: "attacker-2" };
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i++) {
      await authenticate(db, ownerEmail, "wrong-password", attackerMeta);
    }
    
    // Owner from IP 192.168.1.2 tries with CORRECT password - should succeed
    const ownerMeta = { ip: "192.168.1.2", userAgent: "owner-browser-2" };
    const result = await authenticate(db, ownerEmail, ownerPassword, ownerMeta);
    
    expect(result).toEqual({ ok: true, userId: expect.any(String) });
  });

  it("lockout still works per (email+IP): same IP gets locked after 5 failures", async () => {
    if (!testDatabaseUrl) return;
    
    const testEmail = "lockout-per-ip@test.id";
    await db.deleteFrom("users").where("email", "=", testEmail).execute();
    await db.insertInto("users").values({
      email: testEmail,
      full_name: "Test User",
      password_hash: await hashPassword("correct-password"),
    }).execute();
    await db.deleteFrom("login_attempts").where("email", "=", testEmail).execute();
    
    const meta = { ip: "172.16.0.1", userAgent: "test" };
    // 5 failed attempts from same IP
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i++) {
      await authenticate(db, testEmail, "wrong-password", meta);
    }
    // 6th attempt with correct password from SAME IP should be locked
    const result = await authenticate(db, testEmail, "correct-password", meta);
    expect(result).toEqual({ ok: false, reason: "locked" });
  });
});
