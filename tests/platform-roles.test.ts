import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { PLATFORM_ROLES, effectivePlatformRole, hasPlatformPermission, type PlatformPermission } from "@/server/auth/platform-roles";
import { hasPermission } from "@/server/auth/policy";
import { listMerchantAccess, type SessionUser } from "@/server/auth/service";
import { ACTION_PERMISSION } from "@/server/platform/action-permissions";
import { migrate } from "@/server/db/migrations";
import { createMerchantAccount } from "@/server/onboarding/service";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const people = await import("@/server/platform/people");
const counter = await import("@/server/counter/auth");
const { registerCounterDevice } = await import("./counter-device");

const allow = (role: string | null, permission: PlatformPermission) => hasPlatformPermission(role, permission);

describe("platform role permissions (ADR-114)", () => {
  it("lets the owner do everything", () => {
    for (const permission of new Set(Object.values(ACTION_PERMISSION))) expect(allow("owner", permission)).toBe(true);
    expect(allow("owner", "platform.finance.approve")).toBe(true);
  });

  it("keeps every finance permission and role changes away from admin", () => {
    expect(allow("admin", "platform.merchants.manage")).toBe(true);
    expect(allow("admin", "platform.people.manage")).toBe(true);
    expect(allow("admin", "platform.finance.read")).toBe(false);
    expect(allow("admin", "platform.finance.manage")).toBe(false);
    expect(allow("admin", "platform.finance.approve")).toBe(false);
    expect(allow("admin", "platform.roles.manage")).toBe(false);
  });

  it("lets finance see rates and money but not manage merchants, people or roles", () => {
    expect(allow("finance", "platform.finance.read")).toBe(true);
    expect(allow("finance", "platform.finance.manage")).toBe(true);
    expect(allow("finance", "platform.finance.approve")).toBe(false);
    expect(allow("finance", "platform.merchants.manage")).toBe(false);
    expect(allow("finance", "platform.people.manage")).toBe(false);
    expect(allow("finance", "platform.roles.manage")).toBe(false);
    expect(allow("finance", "platform.support.enter")).toBe(false);
  });

  it("lets support open merchants and reset accounts but never see money", () => {
    expect(allow("support", "platform.support.enter")).toBe(true);
    expect(allow("support", "platform.people.reset")).toBe(true);
    expect(allow("support", "platform.sales.read")).toBe(false);
    expect(allow("support", "platform.payments.read")).toBe(false);
    expect(allow("support", "platform.finance.read")).toBe(false);
    expect(allow("support", "platform.settings.manage")).toBe(false);
    expect(allow("support", "platform.merchants.manage")).toBe(false);
  });

  it("reads a missing or unknown role as admin, which has no finance access", () => {
    expect(effectivePlatformRole(null)).toBe("admin");
    expect(effectivePlatformRole("root")).toBe("admin");
    expect(allow(null, "platform.finance.read")).toBe(false);
    expect([...PLATFORM_ROLES]).toEqual(["owner", "admin", "finance", "support"]);
  });

  it("does not let the platform-admin shortcut grant a merchant finance permission", () => {
    const access = { isPlatformAdmin: true, permissions: new Set<string>() };
    expect(hasPermission(access, "staff.manage")).toBe(true);
    expect(hasPermission(access, "finance.read")).toBe(false);
    expect(hasPermission({ isPlatformAdmin: true, permissions: new Set(["finance.read"]) }, "finance.read")).toBe(true);
    expect(hasPermission({ isPlatformAdmin: false, permissions: new Set<string>() }, "finance.read")).toBe(false);
  });
});

describe("platform console guards", () => {
  const root = path.join(process.cwd(), "src/app/admin/(app)/platform");
  const pages = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return pages(full);
      return name === "page.tsx" ? [full] : [];
    });

  it("opens every platform page with a role permission, not only the platform-admin check", () => {
    const found = pages(root);
    expect(found.length).toBeGreaterThan(0);
    for (const file of found) {
      const source = readFileSync(file, "utf8");
      const call = source.match(/require(?:Any)?PlatformPermission\(\[?((?:\s*"platform\.[a-z_.]+",?)+)/);
      expect(call, file).not.toBeNull();
      // Every permission a page names must be a real one that some role holds, so a typo cannot open the page to nobody or to anyone.
      for (const permission of call![1].match(/platform\.[a-z_.]+/g)!) expect(hasPlatformPermission("owner", permission as PlatformPermission), `${file}: ${permission}`).toBe(true);
    }
  });

  it("checks the role inside every platform action, not only on the page", () => {
    const actions = readFileSync(path.join(root, "actions.ts"), "utf8");
    expect(actions).toMatch(/hasPlatformPermission\(admin\.platformRole, ACTION_PERMISSION\[action\]\)/);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("platform roles against PostgreSQL", () => {
  let db: Kysely<DB>;
  const addAdmin = async (email: string, role: string | null) =>
    (
      await db
        .insertInto("users")
        .values({ email, full_name: email.split("@")[0], password_hash: await hashPassword("rahasia-panjang-1"), is_platform_admin: true, platform_role: role })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const roleOf = async (id: string) => (await db.selectFrom("users").select("platform_role").where("id", "=", id).executeTakeFirstOrThrow()).platform_role;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses a role on someone who is not a platform admin", async () => {
    const id = (
      await db.insertInto("users").values({ email: "staf@x.test", full_name: "Staf", password_hash: "x" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    await expect(db.updateTable("users").set({ platform_role: "finance" }).where("id", "=", id).execute()).rejects.toThrow(/platform_role_needs_admin/);
  });

  it("changes a role, records who changed it, and refuses to change your own", async () => {
    const owner = await addAdmin("owner@servana.test", "owner");
    const dina = await addAdmin("dina@servana.test", "admin");
    await people.setPlatformRole(db, owner, dina, "finance");
    expect(await roleOf(dina)).toBe("finance");
    const log = await db.selectFrom("platform_audit_log").selectAll().where("action", "=", "platform_role_changed").executeTakeFirstOrThrow();
    expect(log).toMatchObject({ actor_user_id: owner, target_user_id: dina, detail: { from: "admin", to: "finance" } });
    await expect(people.setPlatformRole(db, owner, owner, "admin")).rejects.toThrow(/sendiri/);
  });

  it("never demotes or removes the last active owner", async () => {
    const owner = await addAdmin("owner2@servana.test", "owner");
    const other = await addAdmin("lain@servana.test", "admin");
    // Earlier tests left other owners; only this one may count here.
    await db.updateTable("users").set({ platform_role: "admin" }).where("platform_role", "=", "owner").where("id", "!=", owner).execute();
    await expect(people.setPlatformRole(db, other, owner, "admin")).rejects.toThrow(/minimal satu owner/);
    await expect(people.revokePlatformAdmin(db, other, owner)).rejects.toThrow(/minimal satu owner/);
    expect(await roleOf(owner)).toBe("owner");
  });

  it("hands a revoked admin's role back, so a later grant starts clean", async () => {
    const owner = await addAdmin("owner3@servana.test", "owner");
    const gone = await addAdmin("gone@servana.test", "finance");
    await people.revokePlatformAdmin(db, owner, gone);
    expect(await roleOf(gone)).toBeNull();
  });

  it("carries the invited role to the new admin and defaults to admin", async () => {
    const owner = await addAdmin("owner4@servana.test", "owner");
    expect(people.parsePlatformInvite({ email: "a@b.co" }).role).toBe("admin");
    expect(() => people.parsePlatformInvite({ email: "a@b.co", role: "root" })).toThrow(/Pilih peran/);
    const link = await people.invitePlatformAdmin(db, owner, { email: "keuangan@servana.test", fullName: "Kiki", role: "finance" });
    const { userId } = await people.acceptPlatformAdminInvite(db, link.token, { fullName: "Kiki", password: "rahasia-panjang-1" });
    expect(await roleOf(userId)).toBe("finance");
  });

  it("opens no merchant to a finance admin, and the admin shortcut still opens every merchant", async () => {
    const finance = await addAdmin("fin@servana.test", "finance");
    const admin = await addAdmin("adm@servana.test", "admin");
    await db.insertInto("merchants").values({ name: "Kopi Uji", slug: "kopi-uji" }).execute();
    const asUser = (userId: string, role: string): SessionUser => ({ sessionId: "s", userId, email: "x", fullName: "x", isPlatformAdmin: true, platformRole: role });
    expect(await listMerchantAccess(db, asUser(finance, "finance"))).toEqual([]);
    expect((await listMerchantAccess(db, asUser(admin, "admin"))).map((m) => m.merchantSlug)).toContain("kopi-uji");
  });
  it("keeps money permissions from support inside a merchant, in Studio and in Counter, and refuses finance in Counter", async () => {
    const account = await createMerchantAccount(db, { businessName: "Kopi Rolling", fullName: "Rolli", email: "rolli@rolling.test", password: "pemilik-rahasia-1" });
    if (!account.ok) throw new Error("sign-up failed");
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", account.merchantId).executeTakeFirstOrThrow();
    const device = await registerCounterDevice(db, { merchantId: account.merchantId, storeId: store.id, code: "POS-9", name: "Kasir" });
    const paired = (await counter.loadDevice(db, device.deviceId))!;
    const meta = { ip: "203.0.113.9", userAgent: "vitest" };
    const sign = (email: string) => counter.signIn(db, paired, { email, password: "rahasia-panjang-1" }, meta);
    const asUser = (userId: string, role: string): SessionUser => ({ sessionId: "s", userId, email: "x", fullName: "x", isPlatformAdmin: true, platformRole: role });

    const support = await addAdmin("dukungan@servana.test", "support");
    const admin = await addAdmin("admin2@servana.test", "admin");
    await addAdmin("keuangan2@servana.test", "finance");

    const supportAccess = (await listMerchantAccess(db, asUser(support, "support"))).find((m) => m.merchantId === account.merchantId)!;
    expect(supportAccess.permissions.has("menu.write")).toBe(true);
    for (const code of ["report.read", "report.close_day", "payment.take", "payment.config", "recon.read", "expense.manage"]) {
      expect(supportAccess.permissions.has(code), code).toBe(false);
    }
    const adminAccess = (await listMerchantAccess(db, asUser(admin, "admin"))).find((m) => m.merchantId === account.merchantId)!;
    expect(adminAccess.permissions.has("report.read")).toBe(true);

    const supportSigned = await sign("dukungan@servana.test");
    expect(supportSigned.actor.permissions.has("counter.access")).toBe(true);
    expect(supportSigned.actor.permissions.has("payment.take")).toBe(false);
    await expect(sign("keuangan2@servana.test")).rejects.toThrow(/tidak punya akses kasir/);
  });

  it("keeps a reset link or sign-out for a platform admin's account to the owner, so support cannot become the owner", async () => {
    const owner = await addAdmin("owner5@servana.test", "owner");
    const support = await addAdmin("dukungan2@servana.test", "support");
    const admin = await addAdmin("admin3@servana.test", "admin");
    await expect(people.createPasswordResetLink(db, support, owner)).rejects.toThrow(/Hanya owner/);
    await expect(people.createPasswordResetLink(db, admin, owner)).rejects.toThrow(/Hanya owner/);
    await expect(people.revokeUserSessions(db, support, owner)).rejects.toThrow(/Hanya owner/);
    expect((await people.createPasswordResetLink(db, owner, support)).email).toBe("dukungan2@servana.test");
    // Staff accounts stay open to support.
    const staff = (await db.insertInto("users").values({ email: "staf9@x.test", full_name: "Staf", password_hash: "x" }).returning("id").executeTakeFirstOrThrow()).id;
    expect((await people.createPasswordResetLink(db, support, staff)).email).toBe("staf9@x.test");
  });

  it("keeps re-enabling a platform admin's account to the owner too", async () => {
    const owner = await addAdmin("owner6@servana.test", "owner");
    const admin = await addAdmin("admin4@servana.test", "admin");
    const target = await addAdmin("target@servana.test", "support");
    await db.updateTable("users").set({ disabled_at: new Date() }).where("id", "=", target).execute();
    await expect(people.setUserDisabled(db, admin, target, false)).rejects.toThrow(/Hanya owner/);
    await people.setUserDisabled(db, owner, target, false);
    expect((await db.selectFrom("users").select("disabled_at").where("id", "=", target).executeTakeFirstOrThrow()).disabled_at).toBeNull();
  });
});
