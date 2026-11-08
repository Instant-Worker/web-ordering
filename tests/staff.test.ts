import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authenticate, listMerchantAccess } from "@/server/auth/service";
import { safeNext } from "@/server/auth/next";
import { hashSessionToken } from "@/server/auth/tokens";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";
import { STARTER_ROLES } from "@/server/staff/roles";

vi.mock("server-only", () => ({}));

const staff = await import("@/server/staff/staff");
const config = await import("@/server/stores/config");
const { StaffError, parseInviteInput, parseRoleInput } = staff;

describe("staff input", () => {
  it("normalises an invite and refuses a bad email", () => {
    expect(parseInviteInput({ email: " Rina@Nostro.TEST ", fullName: "  Rina   Kasir ", roleId: "r", allStores: true })).toEqual({
      email: "rina@nostro.test",
      fullName: "Rina Kasir",
      roleId: "r",
      storeIds: null,
    });
    expect(parseInviteInput({ email: "a@b.co", roleId: "r", storeIds: ["s1"] }).storeIds).toEqual(["s1"]);
    expect(() => parseInviteInput({ email: "rina", roleId: "r" })).toThrow(StaffError);
  });

  it("cleans a role and needs at least one permission", () => {
    expect(parseRoleInput({ name: " Barista ", description: "", permissions: ["order.create", "menu.read", "menu.read"] })).toEqual({
      name: "Barista",
      description: null,
      permissions: ["menu.read", "order.create"],
    });
    expect(() => parseRoleInput({ name: "Barista", permissions: [] })).toThrow(/minimal satu izin/);
    expect(() => parseRoleInput({ name: "x".repeat(41), permissions: ["menu.read"] })).toThrow(/40 karakter/);
  });

  it("lets only an invite page or a merchant's Studio page follow sign-in", () => {
    expect(safeNext("/admin/invite/abcdefghijklmnopqrstuvwxyz0123456789")).toBe("/admin/invite/abcdefghijklmnopqrstuvwxyz0123456789");
    expect(safeNext("https://evil.example/admin/invite/abcdefghijklmnopqrstuvwxyz")).toBe("/admin");
    expect(safeNext("//evil.example")).toBe("/admin");
    // #501: a link from the daily summary opens its page after sign-in.
    expect(safeNext("/admin/m/nostro/staff")).toBe("/admin/m/nostro/staff");
    expect(safeNext("/admin/m/grup-qa-dua/sales?from=2026-10-19&to=2026-10-19")).toBe("/admin/m/grup-qa-dua/sales?from=2026-10-19&to=2026-10-19");
    expect(safeNext("/admin/m/nostro//evil.example")).toBe("/admin");
    expect(safeNext("/admin/m/nostro/../../evil")).toBe("/admin");
    expect(safeNext("/admin/m/nostro/sales\\evil")).toBe("/admin");
    expect(safeNext("/admin/m/nostro/sales?next=https://evil.example")).toBe("/admin");
    expect(safeNext("/admin/platform")).toBe("/admin");
    // #522: a query may carry a time ("10:00") or a form-encoded space ("+"); the path may not.
    expect(safeNext("/admin/m/nostro/sales?from=2026-10-19T10:00&q=nasi+goreng")).toBe("/admin/m/nostro/sales?from=2026-10-19T10:00&q=nasi+goreng");
    expect(safeNext("/admin/m/nostro:evil/sales")).toBe("/admin");
    expect(safeNext("/admin/m/nostro/sales+x")).toBe("/admin");
    expect(safeNext("/admin/m/nostro/sales?next=javascript:alert(1)")).toBe("/admin");
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("staff invites, members and roles against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let slug: string;
  let owner: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;
  const role: Record<string, string> = {};
  const T0 = new Date("2026-09-28T09:00:00+07:00");

  const tokenOf = (link: { token: string }) => link.token;
  const membershipOf = async (email: string) =>
    db
      .selectFrom("memberships as ms")
      .innerJoin("users as u", "u.id", "ms.user_id")
      .select(["ms.id", "ms.status", "ms.role_id", "u.id as userId"])
      .where("ms.merchant_id", "=", merchantId)
      .where("u.email", "=", email)
      .executeTakeFirst();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const account = await createMerchantAccount(db, {
      businessName: "Nostro Cafe",
      fullName: "Andi Pemilik",
      email: "andi@nostro.test",
      password: "pemilik-rahasia-1",
    });
    if (!account.ok) throw new Error("sign-up failed");
    slug = account.merchantSlug;
    const m = await db
      .selectFrom("memberships")
      .select(["id", "merchant_id"])
      .where("user_id", "=", account.userId)
      .executeTakeFirstOrThrow();
    merchantId = m.merchant_id;
    owner = { merchantId, membershipId: m.id };
    tebet = (await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).id;
    kemang = await config.createStore(
      db,
      owner,
      config.parseStoreInput({ code: "KMG", name: "Nostro Kemang", address: "", phone: "", timezone: "", isActive: true }),
    );
    for (const r of await db.selectFrom("roles").select(["id", "name"]).where("merchant_id", "=", merchantId).execute())
      role[r.name] = r.id;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("gives a new merchant Owner plus the starting roles", async () => {
    const roles = await staff.listRoles(db, merchantId);
    expect(roles.map((r) => r.name)).toEqual(["Owner", "Dapur", "Kasir", "Manajer toko"]);
    for (const template of STARTER_ROLES) {
      expect(roles.find((r) => r.name === template.name)!.permissions).toEqual([...template.permissions].sort());
    }
    expect(roles.find((r) => r.name === "Owner")).toMatchObject({ isSystem: true, members: 1 });
    expect(roles.find((r) => r.name === "Kasir")!.permissions).not.toContain("staff.manage");
  });

  let rinaToken: string;

  it("makes an invite link and stores only its hash", async () => {
    const link = await staff.createInvite(
      db,
      owner,
      parseInviteInput({ email: "Rina@Nostro.test", fullName: "Rina", roleId: role.Kasir, storeIds: [tebet] }),
      T0,
    );
    rinaToken = tokenOf(link);
    expect(rinaToken.length).toBeGreaterThanOrEqual(40);
    expect(link.expiresAt.getTime() - T0.getTime()).toBe(staff.INVITE_TTL_MS);
    const row = await db.selectFrom("staff_invites").selectAll().where("id", "=", link.inviteId).executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(hashSessionToken(rinaToken));
    expect(JSON.stringify(row)).not.toContain(rinaToken);
    expect(row).toMatchObject({ email: "rina@nostro.test", store_ids: [tebet] });

    const view = await staff.readInvite(db, rinaToken, T0);
    expect(view).toMatchObject({
      state: "open",
      merchantName: "Nostro Cafe",
      email: "rina@nostro.test",
      roleName: "Kasir",
      hasAccount: false,
    });
    expect(await staff.readInvite(db, "x".repeat(43), T0)).toEqual({ state: "unknown" });
    expect(await staff.readInvite(db, "../../etc", T0)).toEqual({ state: "unknown" });
    expect(await staff.readInvite(db, rinaToken, new Date(T0.getTime() + staff.INVITE_TTL_MS))).toEqual({ state: "expired" });
  });

  it("replaces an open invite for the same email and keeps one open link", async () => {
    const again = await staff.createInvite(
      db,
      owner,
      parseInviteInput({ email: "rina@nostro.test", fullName: "Rina", roleId: role.Kasir, storeIds: [tebet] }),
      T0,
    );
    expect(await staff.readInvite(db, rinaToken, T0)).toEqual({ state: "used" });
    rinaToken = again.token;
    const open = await staff.listInvites(db, merchantId, T0);
    expect(open.map((i) => i.email)).toEqual(["rina@nostro.test"]);
    expect(open[0]).toMatchObject({ roleName: "Kasir", storeIds: [tebet], expired: false });
  });

  it("refuses stores of another merchant and an empty store choice", async () => {
    const other = await createMerchantAccount(db, {
      businessName: "Kopi Lain",
      fullName: "Budi",
      email: "budi@lain.test",
      password: "budi-rahasia-12",
    });
    if (!other.ok) throw new Error("sign-up failed");
    const otherStore = (
      await db
        .selectFrom("stores as s")
        .innerJoin("merchants as m", "m.id", "s.merchant_id")
        .select("s.id")
        .where("m.slug", "=", other.merchantSlug)
        .executeTakeFirstOrThrow()
    ).id;
    await expect(
      staff.createInvite(db, owner, parseInviteInput({ email: "x@nostro.test", roleId: role.Kasir, storeIds: [otherStore] })),
    ).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(
      staff.createInvite(db, owner, parseInviteInput({ email: "x@nostro.test", roleId: role.Kasir, storeIds: [] })),
    ).rejects.toThrow(/minimal satu toko/);
    const otherRole = (
      await db
        .selectFrom("roles as r")
        .innerJoin("merchants as m", "m.id", "r.merchant_id")
        .select("r.id")
        .where("m.slug", "=", other.merchantSlug)
        .executeTakeFirstOrThrow()
    ).id;
    await expect(
      staff.createInvite(db, owner, parseInviteInput({ email: "x@nostro.test", roleId: otherRole, allStores: true })),
    ).rejects.toThrow(/Peran tidak ditemukan/);
  });

  it("accepts with a new account: signs in with the password and works only in the invited store", async () => {
    const result = await staff.acceptInvite(db, rinaToken, { fullName: "  Rina   Wulandari ", password: "kasir-rahasia-1" }, T0);
    expect(result.merchantSlug).toBe(slug);
    const login = await authenticate(db, "RINA@nostro.test", "kasir-rahasia-1", { ip: null, userAgent: null });
    expect(login.ok).toBe(true);
    const user = await db.selectFrom("users").select(["full_name", "email"]).where("id", "=", result.userId).executeTakeFirstOrThrow();
    expect(user).toEqual({ full_name: "Rina Wulandari", email: "rina@nostro.test" });
    const [access] = await listMerchantAccess(db, {
      sessionId: "s",
      userId: result.userId,
      email: "rina@nostro.test",
      fullName: "Rina",
      isPlatformAdmin: false,
    });
    expect(access).toMatchObject({ merchantSlug: slug, roleName: "Kasir" });
    expect(access.permissions.has("staff.manage")).toBe(false);
    const members = await staff.listStaff(db, merchantId);
    expect(members.find((m) => m.email === "rina@nostro.test")).toMatchObject({ status: "active", roleName: "Kasir", storeIds: [tebet] });

    await expect(staff.acceptInvite(db, rinaToken, { fullName: "Rina", password: "kasir-rahasia-1" }, T0)).rejects.toThrow(/tidak berlaku/);
    expect(await staff.listInvites(db, merchantId, T0)).toEqual([]);
    await expect(
      staff.createInvite(db, owner, parseInviteInput({ email: "rina@nostro.test", roleId: role.Kasir, allStores: true })),
    ).rejects.toThrow(/sudah menjadi staf/);
  });

  it("refuses an expired link, a weak password and an email that already has an account", async () => {
    const dewi = await staff.createInvite(
      db,
      owner,
      parseInviteInput({ email: "dewi@nostro.test", roleId: role.Dapur, allStores: true }),
      T0,
    );
    await expect(staff.acceptInvite(db, dewi.token, { fullName: "Dewi", password: "pendek" }, T0)).rejects.toThrow(StaffError);
    await expect(
      staff.acceptInvite(
        db,
        dewi.token,
        { fullName: "Dewi", password: "dapur-rahasia-1" },
        new Date(T0.getTime() + staff.INVITE_TTL_MS + 1),
      ),
    ).rejects.toThrow(/kedaluwarsa/);
    // A new link revives it.
    const renewed = await staff.renewInvite(db, owner, dewi.inviteId, new Date(T0.getTime() + staff.INVITE_TTL_MS + 1));
    expect(await staff.readInvite(db, dewi.token, T0)).toEqual({ state: "unknown" });
    await staff.acceptInvite(
      db,
      renewed.token,
      { fullName: "Dewi", password: "dapur-rahasia-1" },
      new Date(T0.getTime() + staff.INVITE_TTL_MS + 2),
    );
    expect((await membershipOf("dewi@nostro.test"))?.status).toBe("active");

    // Budi owns another merchant: he must sign in to accept, and the new-account path refuses his email.
    const budi = await staff.createInvite(
      db,
      owner,
      parseInviteInput({ email: "budi@lain.test", roleId: role["Manajer toko"], storeIds: [kemang] }),
      T0,
    );
    expect(await staff.readInvite(db, budi.token, T0)).toMatchObject({ state: "open", hasAccount: true });
    await expect(staff.acceptInvite(db, budi.token, { fullName: "Budi", password: "budi-rahasia-12" }, T0)).rejects.toThrow(
      /sudah punya akun/,
    );
    const andi = await db.selectFrom("users").select("id").where("email", "=", "andi@nostro.test").executeTakeFirstOrThrow();
    await expect(staff.acceptInvite(db, budi.token, { userId: andi.id }, T0)).rejects.toThrow(/budi@lain.test/);
    const budiUser = await db.selectFrom("users").select("id").where("email", "=", "budi@lain.test").executeTakeFirstOrThrow();
    await staff.acceptInvite(db, budi.token, { userId: budiUser.id }, T0);
    const merchants = await listMerchantAccess(db, {
      sessionId: "s",
      userId: budiUser.id,
      email: "budi@lain.test",
      fullName: "Budi",
      isPlatformAdmin: false,
    });
    expect(merchants.map((m) => m.roleName).sort()).toEqual(["Manajer toko", "Owner"]);
  });

  it("changes a member's role and stores and signs them out of the cashier", async () => {
    const rina = (await membershipOf("rina@nostro.test"))!;
    const device = await db
      .insertInto("ordering_devices")
      .values({ store_id: tebet, code: "KASIR-1", name: "Kasir depan", type: "console", status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const session = await db
      .insertInto("counter_sessions")
      .values({ device_id: device.id, membership_id: rina.id, token_hash: "rina-session", expires_at: new Date(Date.now() + 3_600_000) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await staff.updateMember(db, owner, rina.id, { roleId: role.Dapur, storeIds: [tebet, kemang, kemang] });
    const member = (await staff.listStaff(db, merchantId)).find((m) => m.email === "rina@nostro.test")!;
    expect(member).toMatchObject({ roleName: "Dapur", storeIds: [tebet, kemang].sort() });
    expect(
      (await db.selectFrom("counter_sessions").select("revoked_at").where("id", "=", session.id).executeTakeFirstOrThrow()).revoked_at,
    ).not.toBeNull();

    await staff.updateMember(db, owner, rina.id, { roleId: role.Kasir, storeIds: null });
    expect((await staff.listStaff(db, merchantId)).find((m) => m.email === "rina@nostro.test")!.storeIds).toBeNull();
    await expect(staff.updateMember(db, owner, owner.membershipId!, { roleId: role.Kasir, storeIds: null })).rejects.toThrow(
      /Anda sendiri/,
    );
  });

  it("keeps a store manager within their own reach", async () => {
    const budi = (await membershipOf("budi@lain.test"))!;
    // Give the Kemang manager staff.manage for this scenario.
    await db.insertInto("role_permissions").values({ role_id: role["Manajer toko"], permission_code: "staff.manage" }).execute();
    const manager = { merchantId, membershipId: budi.id };

    // Cannot hand out Owner, every store, or another store.
    await expect(
      staff.createInvite(db, manager, parseInviteInput({ email: "c@nostro.test", roleId: role.Owner, storeIds: [kemang] })),
    ).rejects.toThrow(/izin yang tidak Anda punya/);
    await expect(
      staff.createInvite(db, manager, parseInviteInput({ email: "c@nostro.test", roleId: role.Kasir, allStores: true })),
    ).rejects.toThrow(/toko yang Anda pegang/);
    await expect(
      staff.createInvite(db, manager, parseInviteInput({ email: "c@nostro.test", roleId: role.Kasir, storeIds: [tebet] })),
    ).rejects.toThrow(/toko yang Anda pegang/);
    const ok = await staff.createInvite(
      db,
      manager,
      parseInviteInput({ email: "citra@nostro.test", roleId: role.Kasir, storeIds: [kemang] }),
    );
    expect(ok.token).toBeTruthy();

    // Sees the people and invites of Kemang only.
    const kemangOnly = new Set([kemang]);
    const seen = await staff.listStaff(db, merchantId, kemangOnly);
    expect(seen.every((m) => m.storeIds?.includes(kemang))).toBe(true);
    expect(seen.some((m) => m.membershipId === owner.membershipId)).toBe(false);
    expect((await staff.listInvites(db, merchantId, new Date(), kemangOnly)).map((i) => i.email)).toContain("citra@nostro.test");
    // Cannot cancel an owner's invite for a role stronger than their own, even for Kemang.
    const strong = await staff.createInvite(db, owner, parseInviteInput({ email: "kuat@nostro.test", roleId: role.Owner, storeIds: [kemang] }));
    await expect(staff.revokeInvite(db, manager, strong.inviteId)).rejects.toThrow(/izin yang tidak Anda punya/);
    await staff.revokeInvite(db, owner, strong.inviteId);

    // Cannot touch the owner, or Rina who works in every store.
    await expect(staff.setMemberActive(db, manager, owner.membershipId!, false)).rejects.toThrow(/izin yang tidak Anda punya/);
    const rina = (await membershipOf("rina@nostro.test"))!;
    await expect(staff.setMemberActive(db, manager, rina.id, false)).rejects.toThrow(/toko yang tidak Anda pegang/);
    // A role applies in every store, so a store-limited manager edits or deletes none (#399).
    await expect(
      staff.updateRole(db, manager, role.Kasir, parseRoleInput({ name: "Kasir", permissions: ["menu.read"] })),
    ).rejects.toThrow(/semua cabang/);
    await expect(staff.deleteRole(db, manager, role.Kasir)).rejects.toThrow(/semua cabang/);
    await expect(
      staff.updateRole(db, manager, role["Manajer toko"], parseRoleInput({ name: "Manajer toko", permissions: ["menu.read"] })),
    ).rejects.toThrow(/semua cabang/);
    await expect(staff.createRole(db, manager, parseRoleInput({ name: "Kuat", permissions: ["menu.read"] }))).rejects.toThrow(/semua cabang/);
    // Rows that cover every store are not a limit: the manager edits roles, but still not the one they hold,
    // nor one stronger than theirs.
    await db.insertInto("membership_stores").values({ merchant_id: merchantId, membership_id: budi.id, store_id: tebet }).execute();
    await expect(
      staff.updateRole(db, manager, role["Manajer toko"], parseRoleInput({ name: "Manajer toko", permissions: ["menu.read"] })),
    ).rejects.toThrow(/peran yang Anda pegang/);
    await expect(staff.createRole(db, manager, parseRoleInput({ name: "Kuat", permissions: ["payment.config"] }))).rejects.toThrow(
      /izin yang tidak Anda punya/,
    );
    await staff.updateRole(db, manager, role.Kasir, parseRoleInput({ name: "Kasir", permissions: ["menu.read"] }));
    await db
      .deleteFrom("role_permissions")
      .where("role_id", "=", role["Manajer toko"])
      .where("permission_code", "=", "staff.manage")
      .execute();
    // Without staff.manage nothing goes through.
    await expect(
      staff.createInvite(db, manager, parseInviteInput({ email: "d@nostro.test", roleId: role.Kasir, storeIds: [kemang] })),
    ).rejects.toThrow(/tidak punya izin/);
  });

  it("disabling ends access at once and enabling brings it back", async () => {
    const dewi = (await membershipOf("dewi@nostro.test"))!;
    const user = { sessionId: "s", userId: dewi.userId, email: "dewi@nostro.test", fullName: "Dewi", isPlatformAdmin: false };
    const device = await db.selectFrom("ordering_devices").select("id").where("code", "=", "KASIR-1").executeTakeFirstOrThrow();
    const session = await db
      .insertInto("counter_sessions")
      .values({ device_id: device.id, membership_id: dewi.id, token_hash: "dewi-session", expires_at: new Date(Date.now() + 3_600_000) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await staff.setMemberActive(db, owner, dewi.id, false);
    expect(await listMerchantAccess(db, user)).toEqual([]);
    expect(
      (await db.selectFrom("counter_sessions").select("revoked_at").where("id", "=", session.id).executeTakeFirstOrThrow()).revoked_at,
    ).not.toBeNull();
    expect((await staff.listStaff(db, merchantId)).find((m) => m.email === "dewi@nostro.test")!.status).toBe("disabled");
    // A disabled member cannot be re-invited around the owner's decision either: the invite reactivates them.
    await staff.setMemberActive(db, owner, dewi.id, true);
    expect(await listMerchantAccess(db, user)).toHaveLength(1);
  });

  it("makes a one-time reset link for a staff member within the manager's reach (KSR-12)", async () => {
    const { redeemPasswordReset, readPasswordReset } = await import("@/server/platform/people");
    const { verifyPassword } = await import("@/server/auth/password");
    const rina = (await membershipOf("rina@nostro.test"))!;
    const budi = (await membershipOf("budi@lain.test"))!;
    const dewi = (await membershipOf("dewi@nostro.test"))!;
    const manager = { merchantId, membershipId: budi.id };
    const ownerUser = await db.selectFrom("memberships").select("user_id as id").where("id", "=", owner.membershipId!).executeTakeFirstOrThrow();
    const links = () => db.selectFrom("password_reset_links").selectAll().where("user_id", "=", rina.userId).execute();

    // A cashier, or a manager who lost staff.manage, makes none; nobody makes one for themselves or the owner (above their reach).
    await expect(staff.createStaffPasswordResetLink(db, { merchantId, membershipId: rina.id }, dewi.id, T0)).rejects.toThrow(/tidak punya izin/);
    await expect(staff.createStaffPasswordResetLink(db, owner, owner.membershipId!, T0)).rejects.toThrow(/Anda sendiri/);
    await db.insertInto("role_permissions").values({ role_id: role["Manajer toko"], permission_code: "staff.manage" }).execute();
    await expect(staff.createStaffPasswordResetLink(db, manager, owner.membershipId!, T0)).rejects.toThrow(/izin yang tidak Anda punya/);
    // Another merchant's member is not found for this merchant.
    await expect(staff.createStaffPasswordResetLink(db, manager, "11111111-1111-4111-8111-111111111111", T0)).rejects.toThrow(/tidak ditemukan/);
    await expect(staff.createStaffPasswordResetLink(db, manager, "bukan-uuid", T0)).rejects.toThrow(/tidak ditemukan/);
    expect(await links()).toHaveLength(0);

    // The manager works in a limited set of stores: Rina (every store) is out of reach, a Kemang-only cashier is not.
    await expect(staff.createStaffPasswordResetLink(db, manager, rina.id, T0)).rejects.toThrow(/toko yang tidak Anda pegang/);
    const invite = await staff.createInvite(db, owner, parseInviteInput({ email: "gita@nostro.test", roleId: role.Kasir, storeIds: [kemang] }), T0);
    await staff.acceptInvite(db, invite.token, { fullName: "Gita", password: "sandi-gita-awal-1" }, T0);
    const gita = (await membershipOf("gita@nostro.test"))!;
    const viaManager = await staff.createStaffPasswordResetLink(db, manager, gita.id, T0);
    expect(viaManager.email).toBe("gita@nostro.test");
    await db.deleteFrom("password_reset_links").where("token_hash", "=", hashSessionToken(viaManager.token)).execute();

    const first = await staff.createStaffPasswordResetLink(db, owner, rina.id, T0);
    expect(first).toMatchObject({ email: "rina@nostro.test", expiresAt: new Date(T0.getTime() + staff.STAFF_RESET_TTL_MS) });
    const stored = await links();
    expect(stored).toHaveLength(1);
    // Only the hash is stored, and the log never holds the token.
    expect(stored[0]).toMatchObject({ token_hash: hashSessionToken(first.token), created_by: ownerUser.id });
    const logged = await db
      .selectFrom("settings_audit_log")
      .select(["changed_by", "new_value"])
      .where("merchant_id", "=", merchantId)
      .where("table_name", "=", "password_reset_links")
      .where("changed_by", "=", owner.membershipId)
      .execute();
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain(first.token);

    // A new link replaces the open one.
    const second = await staff.createStaffPasswordResetLink(db, owner, rina.id, T0);
    expect((await readPasswordReset(db, first.token, T0)).state).toBe("used");
    expect((await readPasswordReset(db, second.token, T0)).state).toBe("open");

    // It works once, and not after it expires.
    await expect(redeemPasswordReset(db, second.token, "sandi-baru-rina-1", new Date(T0.getTime() + staff.STAFF_RESET_TTL_MS + 1))).rejects.toThrow(/kedaluwarsa/);
    await redeemPasswordReset(db, second.token, "sandi-baru-rina-1", T0);
    const rinaUser = await db.selectFrom("users").select("password_hash").where("id", "=", rina.userId).executeTakeFirstOrThrow();
    expect(await verifyPassword("sandi-baru-rina-1", rinaUser.password_hash!)).toBe(true);
    await expect(redeemPasswordReset(db, second.token, "sandi-lain-rina-22", T0)).rejects.toThrow(/tidak berlaku/);

    // Disabling the member stops a link that is still open.
    const third = await staff.createStaffPasswordResetLink(db, owner, rina.id, T0);
    await staff.setMemberActive(db, owner, rina.id, false, T0);
    await expect(redeemPasswordReset(db, third.token, "sandi-baru-rina-3", T0)).rejects.toThrow(/tidak berlaku/);
    await expect(staff.createStaffPasswordResetLink(db, owner, rina.id, T0)).rejects.toThrow(/yang aktif/);
    await staff.setMemberActive(db, owner, rina.id, true, T0);

    // An account that also works at another merchant, or is a platform admin, goes to a platform admin.
    const other = await createMerchantAccount(db, { businessName: "Kopi Lain", fullName: "Lain", email: "lain@lain.test", password: "pemilik-rahasia-2" });
    if (!other.ok) throw new Error("sign-up failed");
    const otherRole = await db.selectFrom("roles").select("id").where("merchant_id", "=", other.merchantId).where("name", "=", "Kasir").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: rina.userId, merchant_id: other.merchantId, role_id: otherRole.id, status: "active" }).execute();
    await expect(staff.createStaffPasswordResetLink(db, owner, rina.id, T0)).rejects.toThrow(/merchant lain/);
    await db.deleteFrom("memberships").where("user_id", "=", rina.userId).where("merchant_id", "=", other.merchantId).execute();
    await db.updateTable("users").set({ is_platform_admin: true }).where("id", "=", rina.userId).execute();
    await expect(staff.createStaffPasswordResetLink(db, owner, rina.id, T0)).rejects.toThrow(/admin platform/);
    await db.updateTable("users").set({ is_platform_admin: false }).where("id", "=", rina.userId).execute();

    // A manager makes at most 10 an hour; refused requests above did not spend the budget.
    const used = await db.selectFrom("rate_events").select((eb) => eb.fn.countAll<string>().as("n")).where("kind", "=", "staff_reset_link").where("subject", "=", budi.id).executeTakeFirstOrThrow();
    expect(Number(used.n)).toBe(1);
    for (let i = 0; i < 9; i++) await staff.createStaffPasswordResetLink(db, manager, gita.id, T0);
    await expect(staff.createStaffPasswordResetLink(db, manager, gita.id, T0)).rejects.toThrow(/Terlalu banyak/);

    await db.deleteFrom("role_permissions").where("role_id", "=", role["Manajer toko"]).where("permission_code", "=", "staff.manage").execute();
  });

  it("creates, edits and deletes custom roles, and never the Owner role", async () => {
    const barista = await staff.createRole(
      db,
      owner,
      parseRoleInput({ name: "Barista", description: "Bar kopi", permissions: ["counter.access", "order.kitchen"] }),
    );
    await expect(staff.createRole(db, owner, parseRoleInput({ name: "Barista", permissions: ["menu.read"] }))).rejects.toThrow(
      /sudah dipakai/,
    );
    await expect(staff.createRole(db, owner, parseRoleInput({ name: "Aneh", permissions: ["nuke.everything"] }))).rejects.toThrow(
      /tidak dikenal/,
    );
    await staff.updateRole(
      db,
      owner,
      barista,
      parseRoleInput({ name: "Barista senior", description: "", permissions: ["counter.access", "order.kitchen", "menu.availability"] }),
    );
    const edited = (await staff.listRoles(db, merchantId)).find((r) => r.id === barista)!;
    expect(edited).toMatchObject({
      name: "Barista senior",
      description: null,
      permissions: ["counter.access", "menu.availability", "order.kitchen"],
    });

    await expect(staff.updateRole(db, owner, role.Owner, parseRoleInput({ name: "Owner", permissions: ["menu.read"] }))).rejects.toThrow(
      /Owner/,
    );
    await expect(staff.deleteRole(db, owner, role.Owner)).rejects.toThrow(/Owner/);
    await expect(staff.deleteRole(db, owner, role.Kasir)).rejects.toThrow(/Masih ada staf/);
    await staff.deleteRole(db, owner, barista);
    expect((await staff.listRoles(db, merchantId)).some((r) => r.id === barista)).toBe(false);
    // A role used by an open invite stays until the invite is cancelled.
    const runner = await staff.createRole(db, owner, parseRoleInput({ name: "Runner", permissions: ["order.kitchen"] }));
    const invite = await staff.createInvite(db, owner, parseInviteInput({ email: "eko@nostro.test", roleId: runner, allStores: true }));
    await expect(staff.deleteRole(db, owner, runner)).rejects.toThrow(/Masih ada undangan/);
    await staff.revokeInvite(db, owner, invite.inviteId);
    expect(await staff.readInvite(db, invite.token)).toEqual({ state: "used" });
  });

  it("records every change in the audit log", async () => {
    const tables = await db
      .selectFrom("settings_audit_log")
      .select(["table_name", (eb) => eb.fn.countAll<string>().as("n")])
      .where("merchant_id", "=", merchantId)
      .where("table_name", "in", ["staff_invites", "memberships", "roles"])
      .groupBy("table_name")
      .execute();
    expect(Object.fromEntries(tables.map((t) => [t.table_name, Number(t.n) > 0]))).toEqual({
      staff_invites: true,
      memberships: true,
      roles: true,
    });
  });
});
