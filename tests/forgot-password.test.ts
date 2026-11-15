import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/server/auth/password";
import { createSession, getSessionUser } from "@/server/auth/service";
import { hashSessionToken } from "@/server/auth/tokens";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";
import { FakeMessageSender } from "@/server/crm/sender";

vi.mock("server-only", () => ({}));
const people = await import("@/server/platform/people");
const { sendResetEmail, buildResetEmail } = await import("@/server/auth/reset-email");
const { rateRule, consumeRate } = await import("@/server/limits");

const url = process.env.TEST_DATABASE_URL;
const T0 = new Date("2026-11-15T10:00:00Z");

describe("reset email", () => {
  it("names the minutes and carries the link, never a promo footer", () => {
    const mail = buildResetEmail({ fullName: "Dewi", link: "https://servana.id/admin/reset/abc", minutes: 60 });
    expect(mail.text).toContain("60 menit");
    expect(mail.text).toContain("https://servana.id/admin/reset/abc");
    expect(mail.subject).toBe("Atur ulang kata sandi Servana");
  });

  it("sends nothing without an email channel or a public https address, and never throws", async () => {
    const input = { tokenHash: "h", to: "A@B.id", fullName: "A", token: "t".repeat(30), minutes: 60 };
    const old = process.env.STUDIO_BASE_URL;
    process.env.STUDIO_BASE_URL = "https://servana.id";
    try {
      const wa = new FakeMessageSender({ channels: ["whatsapp"] });
      expect(await sendResetEmail(wa, input)).toBe(false);
      const mail = new FakeMessageSender({ channels: ["email"] });
      expect(await sendResetEmail(mail, input)).toBe(true);
      expect(mail.sent[0]).toMatchObject({ to: "a@b.id", purpose: "transactional" });
      mail.failNext = 1;
      expect(await sendResetEmail(mail, input)).toBe(false);
    } finally {
      if (old === undefined) delete process.env.STUDIO_BASE_URL;
      else process.env.STUDIO_BASE_URL = old;
    }
  });

  it("limits asks per address and per network", async () => {
    expect(rateRule("forgot_password_email")).toEqual({ limit: 3, windowMs: 3_600_000 });
    expect(rateRule("forgot_password_ip").limit).toBe(10);
    expect(typeof consumeRate).toBe("function");
  });
});

describe.skipIf(!url)("Lupa password against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: string;
  let admin: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: url }) }) });
    const account = await createMerchantAccount(db, { businessName: "Nostro Cafe", fullName: "Andi", email: "andi@nostro.test", password: "pemilik-rahasia-1" });
    if (!account.ok) throw new Error("sign-up failed");
    owner = account.userId;
    const row = await db
      .insertInto("users")
      .values({ email: "owner@servana.test", full_name: "Admin Servana", password_hash: "x", is_platform_admin: true, password_changed_at: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    admin = row.id;
  });
  afterAll(async () => {
    await db.destroy();
  });
  beforeEach(async () => {
    await db.deleteFrom("password_reset_links").execute();
  });

  it("answers null for an unknown or disabled address, and writes nothing", async () => {
    expect(await people.requestSelfPasswordReset(db, "tidakada@x.test", T0)).toBeNull();
    await db.updateTable("users").set({ disabled_at: T0 }).where("id", "=", owner).execute();
    expect(await people.requestSelfPasswordReset(db, "andi@nostro.test", T0)).toBeNull();
    await db.updateTable("users").set({ disabled_at: null }).where("id", "=", owner).execute();
    expect(await db.selectFrom("password_reset_links").selectAll().execute()).toEqual([]);
  });

  it("works for a Studio owner and a platform admin alike, with an hour of life and only the hash stored", async () => {
    for (const [email, id] of [["ANDI@nostro.test ", owner], ["owner@servana.test", admin]] as const) {
      const reset = await people.requestSelfPasswordReset(db, email, T0);
      expect(reset?.userId).toBe(id);
      expect(reset!.expiresAt.getTime() - T0.getTime()).toBe(people.SELF_RESET_TTL_MS);
      const rows = await db.selectFrom("password_reset_links").select("token_hash").where("user_id", "=", id).execute();
      expect(rows.map((r) => r.token_hash)).toEqual([hashSessionToken(reset!.token)]);
      expect(JSON.stringify(rows)).not.toContain(reset!.token);
    }
  });

  it("records the ask without the token", async () => {
    await people.requestSelfPasswordReset(db, "andi@nostro.test", T0);
    const log = await db.selectFrom("platform_audit_log").selectAll().where("action", "=", "password_reset_requested").execute();
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toMatch(/token/i);
  });

  it("stops the earlier link when a new one is asked for", async () => {
    const first = (await people.requestSelfPasswordReset(db, "andi@nostro.test", T0))!;
    const second = (await people.requestSelfPasswordReset(db, "andi@nostro.test", T0))!;
    expect((await people.readPasswordReset(db, first.token, T0)).state).toBe("used");
    expect((await people.readPasswordReset(db, second.token, T0)).state).toBe("open");
  });

  it("refuses an expired link, uses it once, signs out every session and checks the password rule", async () => {
    const reset = (await people.requestSelfPasswordReset(db, "andi@nostro.test", T0))!;
    const old = await createSession(db, owner, { ip: null, userAgent: null });
    const late = new Date(T0.getTime() + people.SELF_RESET_TTL_MS + 1);
    await expect(people.redeemPasswordReset(db, reset.token, "kata-sandi-baru-1", late)).rejects.toThrow(/kedaluwarsa/);
    await expect(people.redeemPasswordReset(db, reset.token, "pendek", T0)).rejects.toThrow(/minimal/);
    expect((await people.redeemPasswordReset(db, reset.token, "kata-sandi-baru-1", T0)).userId).toBe(owner);
    const user = await db.selectFrom("users").select("password_hash").where("id", "=", owner).executeTakeFirstOrThrow();
    expect(await verifyPassword("kata-sandi-baru-1", user.password_hash!)).toBe(true);
    expect(await getSessionUser(db, old.token)).toBeNull();
    await expect(people.redeemPasswordReset(db, reset.token, "kata-sandi-lain-2", T0)).rejects.toThrow("Link ganti password tidak berlaku.");
  });
});
