import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { safeNext } from "@/server/auth/next";
import { authenticate, createSession, getSessionUser, listMerchantAccess, type SessionUser } from "@/server/auth/service";
import { hashSessionToken } from "@/server/auth/tokens";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { PlatformError, parseNewMerchant, parseSlug, ...merchants } = await import("@/server/platform/merchants");
const people = await import("@/server/platform/people");
const support = await import("@/server/platform/support");
const audit = await import("@/server/platform/audit");
const staff = await import("@/server/staff/staff");
const config = await import("@/server/stores/config");
const counter = await import("@/server/counter/auth");
const access = await import("@/server/stores/access");
const prices = await import("@/server/menu/store-prices");

describe("platform console input", () => {
  it("cleans a new merchant and defaults the first store", () => {
    expect(
      parseNewMerchant({ name: "  Kopi   Senja ", slug: "", storeName: "", storeCode: "", ownerEmail: " Rudi@Senja.TEST ", ownerName: " Rudi " }),
    ).toEqual({ name: "Kopi Senja", slug: null, storeName: null, storeCode: "UTAMA", ownerEmail: "rudi@senja.test", ownerName: "Rudi" });
    expect(parseNewMerchant({ name: "Kopi Senja", slug: "Kopi-Senja", storeCode: "kmg", ownerEmail: "a@b.co" })).toMatchObject({
      slug: "kopi-senja",
      storeCode: "KMG",
    });
  });

  it("refuses a bad or reserved link, and a bad owner email", () => {
    expect(() => parseSlug("-kopi")).toThrow(PlatformError);
    expect(() => parseSlug("kopi senja")).toThrow(PlatformError);
    expect(() => parseSlug("admin")).toThrow(/dipakai sistem/);
    expect(() => parseNewMerchant({ name: "", ownerEmail: "a@b.co" })).toThrow(/nama merchant/);
    expect(() => parseNewMerchant({ name: "Kopi", ownerEmail: "rudi" })).toThrow(/email pemilik/);
    expect(() => parseNewMerchant({ name: "Kopi", storeCode: "KODE TOKO", ownerEmail: "a@b.co" })).toThrow(/Kode toko/);
  });

  it("lets a platform admin invite page follow sign-in, and nothing else new", () => {
    const token = "abcdefghijklmnopqrstuvwxyz0123456789";
    expect(safeNext(`/admin/platform-invite/${token}`)).toBe(`/admin/platform-invite/${token}`);
    expect(safeNext(`/admin/reset/${token}`)).toBe("/admin");
    expect(safeNext("/admin/platform")).toBe("/admin");
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("platform admins across merchants and stores against PostgreSQL", () => {
  let db: Kysely<DB>;
  let nostro: { merchantId: string; slug: string; ownerUserId: string; ownerMembershipId: string; storeId: string };
  let admin: SessionUser;
  let admin2Id: string;
  const T0 = new Date("2026-09-28T09:00:00+07:00");
  const meta = { ip: "203.0.113.9", userAgent: "vitest" };

  const addUser = async (email: string, fullName: string, isPlatformAdmin = false) =>
    (
      await db
        .insertInto("users")
        .values({ email, full_name: fullName, password_hash: await hashPassword("rahasia-panjang-1"), is_platform_admin: isPlatformAdmin })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  const sessionUser = async (userId: string): Promise<SessionUser> => {
    const session = await createSession(db, userId, meta);
    return (await getSessionUser(db, session.token))!;
  };

  const platformLog = (action: string) =>
    db.selectFrom("platform_audit_log").selectAll().where("action", "=", action).orderBy("id", "desc").execute();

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
    const m = await db.selectFrom("memberships").select("id").where("user_id", "=", account.userId).executeTakeFirstOrThrow();
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", account.merchantId).executeTakeFirstOrThrow();
    nostro = { merchantId: account.merchantId, slug: account.merchantSlug, ownerUserId: account.userId, ownerMembershipId: m.id, storeId: store.id };

    admin = await sessionUser(await addUser("ops@servana.test", "Sari Ops", true));
    admin2Id = await addUser("dina@servana.test", "Dina Ops", true);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  // ---------------------------------------------------------------- entering a merchant

  it("shows a platform admin every merchant, with no membership until they open one", async () => {
    const access = await listMerchantAccess(db, admin);
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({ merchantSlug: "nostro-cafe", merchantStatus: "active", membershipId: null, viaPlatform: true, roleName: null });
    expect(access[0].permissions.has("staff.manage")).toBe(true);
  });

  let supportId: string;

  it("gives the platform admin one hidden support membership when they open the merchant", async () => {
    supportId = (await support.ensureSupportMembership(db, admin.userId, nostro.merchantId, T0))!;
    expect(supportId).toBeTruthy();
    expect(await support.ensureSupportMembership(db, admin.userId, nostro.merchantId, T0)).toBe(supportId);

    const row = await db
      .selectFrom("memberships as ms")
      .innerJoin("roles as r", "r.id", "ms.role_id")
      .select(["ms.is_platform_support", "ms.status", "r.is_platform", "r.name", "r.id as role_id"])
      .where("ms.id", "=", supportId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ is_platform_support: true, status: "active", is_platform: true, name: support.PLATFORM_ROLE_NAME });
    expect(await db.selectFrom("role_permissions").select("permission_code").where("role_id", "=", row.role_id).execute()).toEqual([]);
    expect((await listMerchantAccess(db, admin))[0].membershipId).toBe(supportId);
    expect(await platformLog("merchant_opened")).toHaveLength(1);

    // Staff never see it: not in the staff list, the roles, or the role counts.
    const members = await staff.listStaff(db, nostro.merchantId);
    expect(members.map((s) => s.email)).toEqual(["andi@nostro.test"]);
    const roles = await staff.listRoles(db, nostro.merchantId);
    expect(roles.map((r) => r.name)).not.toContain(support.PLATFORM_ROLE_NAME);
    // …and the owner cannot touch it.
    await expect(
      staff.setMemberActive(db, { merchantId: nostro.merchantId, membershipId: nostro.ownerMembershipId }, supportId, false),
    ).rejects.toThrow("Staf tidak ditemukan.");
    await expect(
      staff.updateMember(db, { merchantId: nostro.merchantId, membershipId: nostro.ownerMembershipId }, nostro.ownerMembershipId, {
        roleId: row.role_id,
        storeIds: null,
      }),
    ).rejects.toThrow(/sendiri|Peran tidak ditemukan/);
  });

  it("attributes the platform admin's Studio changes to them, with every permission", async () => {
    const actor = { merchantId: nostro.merchantId, membershipId: supportId };
    const kemang = await config.createStore(
      db,
      actor,
      config.parseStoreInput({ code: "KMG", name: "Nostro Kemang", address: "", phone: "", timezone: "", isActive: true }),
    );
    const logged = await db
      .selectFrom("settings_audit_log")
      .select(["changed_by"])
      .where("table_name", "=", "stores")
      .where("record_id", "=", kemang)
      .executeTakeFirstOrThrow();
    expect(logged.changed_by).toBe(supportId);

    // Staff management treats the support membership as holding every permission in every store.
    const kasir = (await staff.listRoles(db, nostro.merchantId)).find((r) => r.name === "Kasir")!;
    const link = await staff.createInvite(db, actor, staff.parseInviteInput({ email: "budi@nostro.test", roleId: kasir.id, allStores: true }), T0);
    expect(link.token).toBeTruthy();
  });

  it("turns the support membership into real staff when the platform admin accepts a staff invite", async () => {
    const other = await addUser("tomi@servana.test", "Tomi Ops", true);
    const otherSupport = (await support.ensureSupportMembership(db, other, nostro.merchantId, T0))!;
    const owner = { merchantId: nostro.merchantId, membershipId: nostro.ownerMembershipId };
    const manajer = (await staff.listRoles(db, nostro.merchantId)).find((r) => r.name === "Manajer toko")!;
    const link = await staff.createInvite(db, owner, staff.parseInviteInput({ email: "tomi@servana.test", roleId: manajer.id, allStores: true }), T0);
    const accepted = await staff.acceptInvite(db, link.token, { userId: other }, T0);
    expect(accepted.membershipId).toBe(otherSupport);
    const row = await db.selectFrom("memberships").select(["is_platform_support", "role_id", "status"]).where("id", "=", otherSupport).executeTakeFirstOrThrow();
    expect(row).toEqual({ is_platform_support: false, role_id: manajer.id, status: "active" });
    expect((await staff.listStaff(db, nostro.merchantId)).map((m) => m.email)).toContain("tomi@servana.test");
  });

  // ---------------------------------------------------------------- merchants

  let senjaId: string;
  let ownerToken: string;

  it("adds a merchant for a client with the sign-up defaults and an owner link", async () => {
    const created = await merchants.createMerchantForClient(
      db,
      admin.userId,
      parseNewMerchant({ name: "Kopi Senja", storeName: "Senja Blok M", storeCode: "BLM", ownerEmail: "rudi@senja.test", ownerName: "Rudi" }),
      T0,
    );
    senjaId = created.merchantId;
    ownerToken = created.ownerLink.token;
    expect(created.slug).toBe("kopi-senja");

    const stores = await db.selectFrom("stores").select(["id", "code", "name"]).where("merchant_id", "=", senjaId).execute();
    expect(stores).toMatchObject([{ code: "BLM", name: "Senja Blok M" }]);
    const channels = await db.selectFrom("store_channels").select("channel").where("store_id", "=", stores[0].id).orderBy("channel").execute();
    expect(channels.map((c) => c.channel)).toEqual(["dine_in", "takeaway"]);
    const methods = await db.selectFrom("merchant_payment_methods").select("payment_method_code").where("merchant_id", "=", senjaId).execute();
    expect(methods.map((m) => m.payment_method_code).sort()).toEqual(["cash_at_counter", "qris"]);
    const roles = await staff.listRoles(db, senjaId);
    expect(roles.map((r) => r.name)).toEqual(["Owner", "Dapur", "Kasir", "Manajer toko"]);

    // The admin can set it up at once; nobody else is a member yet.
    const access = (await listMerchantAccess(db, admin)).find((a) => a.merchantId === senjaId)!;
    expect(access.membershipId).toBeTruthy();
    expect(await staff.listStaff(db, senjaId)).toEqual([]);

    const invite = await staff.readInvite(db, ownerToken, T0);
    expect(invite).toMatchObject({ state: "open", merchantName: "Kopi Senja", email: "rudi@senja.test", roleName: "Owner", hasAccount: false });
    const joined = await staff.acceptInvite(db, ownerToken, { fullName: "Rudi Senja", password: "kopi-senja-rahasia" }, T0);
    expect(joined.merchantSlug).toBe("kopi-senja");
    const rudi = await sessionUser(joined.userId);
    const rudiAccess = await listMerchantAccess(db, rudi);
    expect(rudiAccess).toHaveLength(1);
    expect(rudiAccess[0]).toMatchObject({ merchantSlug: "kopi-senja", roleName: "Owner", viaPlatform: false });

    const [entry] = await platformLog("merchant_created");
    expect(entry).toMatchObject({ actor_user_id: admin.userId, merchant_id: senjaId });
    expect(JSON.stringify(entry.detail)).not.toContain(ownerToken);
  });

  it("refuses a taken link and a reserved one made from the name", async () => {
    await expect(
      merchants.createMerchantForClient(db, admin.userId, parseNewMerchant({ name: "Senja Lain", slug: "kopi-senja", ownerEmail: "x@y.co" }), T0),
    ).rejects.toThrow("Alamat link itu sudah dipakai merchant lain.");
    await expect(
      merchants.createMerchantForClient(db, admin.userId, parseNewMerchant({ name: "Admin", ownerEmail: "x@y.co" }), T0),
    ).rejects.toThrow(/dipakai sistem/);
    // Nothing was left half-made.
    expect(await db.selectFrom("merchants").select("slug").where("name", "in", ["Senja Lain", "Admin"]).execute()).toEqual([]);
  });

  it("names a merchant after the next free slug when the name is taken", async () => {
    const created = await merchants.createMerchantForClient(db, admin.userId, parseNewMerchant({ name: "Kopi Senja", ownerEmail: "lain@senja.test" }), T0);
    expect(created.slug).toBe("kopi-senja-2");
    await merchants.setMerchantStatus(db, admin.userId, created.merchantId, "closed", "Dibuat dobel", T0);
  });

  it("invites a new owner, but not someone already on staff", async () => {
    await expect(merchants.inviteOwner(db, admin.userId, senjaId, { email: "rudi@senja.test" }, T0)).rejects.toThrow(/sudah menjadi Owner/);
    const link = await merchants.inviteOwner(db, admin.userId, senjaId, { email: "Maya@Senja.test", fullName: "Maya" }, T0);
    const again = await merchants.inviteOwner(db, admin.userId, senjaId, { email: "maya@senja.test" }, T0);
    expect((await staff.readInvite(db, link.token, T0)).state).toBe("used");
    expect(await staff.readInvite(db, again.token, T0)).toMatchObject({ state: "open", roleName: "Owner" });
  });

  it("renames a merchant and keeps its link", async () => {
    await merchants.renameMerchant(db, admin.userId, senjaId, "  Kopi Senja  Indonesia ", T0);
    const row = await db.selectFrom("merchants").select(["name", "slug"]).where("id", "=", senjaId).executeTakeFirstOrThrow();
    expect(row).toEqual({ name: "Kopi Senja Indonesia", slug: "kopi-senja" });
    expect((await platformLog("merchant_updated"))[0].detail).toEqual({ from: "Kopi Senja", to: "Kopi Senja Indonesia" });
  });

  it("suspends a merchant with a reason: staff lose Studio and Counter, the admin keeps it", async () => {
    await expect(merchants.setMerchantStatus(db, admin.userId, nostro.merchantId, "suspended", " ", T0)).rejects.toThrow(/Tulis alasannya/);

    const device = await counter.registerCounterDevice(db, { merchantId: nostro.merchantId, storeId: nostro.storeId, code: "POS-01", name: "Kasir" }, T0);
    const paired = await counter.pairDevice(db, { pairingCode: device.pairingCode, appVersion: "1.0.0" }, T0);
    const andi = await counter.signIn(db, paired.device, { email: "andi@nostro.test", password: "pemilik-rahasia-1" }, meta, T0);

    await merchants.setMerchantStatus(db, admin.userId, nostro.merchantId, "suspended", "Tagihan belum dibayar", T0);
    const andiUser = await sessionUser(nostro.ownerUserId);
    expect(await listMerchantAccess(db, andiUser)).toEqual([]);
    const session = await db.selectFrom("counter_sessions").select("revoked_at").where("id", "=", andi.actor.sessionId!).executeTakeFirstOrThrow();
    expect(session.revoked_at).not.toBeNull();
    expect((await listMerchantAccess(db, admin)).find((a) => a.merchantId === nostro.merchantId)).toMatchObject({ merchantStatus: "suspended" });
    const listed = await merchants.listPlatformMerchants(db, { status: "suspended" }, T0);
    expect(listed.map((m) => [m.slug, m.statusReason])).toEqual([["nostro-cafe", "Tagihan belum dibayar"]]);

    await merchants.setMerchantStatus(db, admin.userId, nostro.merchantId, "active", "", T0);
    expect(await listMerchantAccess(db, andiUser)).toHaveLength(1);
    const row = await db.selectFrom("merchants").select(["status", "status_reason"]).where("id", "=", nostro.merchantId).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "active", status_reason: null });
    expect((await platformLog("merchant_status_changed")).map((e) => (e.detail as { to: string }).to)).toEqual(["active", "suspended", "closed"]);
  });

  // ---------------------------------------------------------------- stores

  it("adds a store to any merchant and keeps its last active store on", async () => {
    const storeId = await merchants.createPlatformStore(
      db,
      admin.userId,
      senjaId,
      merchants.parsePlatformStore({ name: "Senja Kemang", code: "kmg", timezone: "Asia/Jakarta" }),
      T0,
    );
    await expect(
      merchants.createPlatformStore(db, admin.userId, senjaId, merchants.parsePlatformStore({ name: "Dobel", code: "KMG" }), T0),
    ).rejects.toThrow("Kode toko sudah dipakai toko lain di merchant ini.");
    expect(() => merchants.parsePlatformStore({ name: "", code: "X" })).toThrow(PlatformError);

    const detail = (await merchants.getPlatformMerchant(db, "kopi-senja", T0))!;
    expect(detail.stores.map((s) => s.code).sort()).toEqual(["BLM", "KMG"]);
    expect(detail.members.map((m) => [m.email, m.roleName, m.isOwner])).toEqual([["rudi@senja.test", "Owner", true]]);

    await merchants.setPlatformStoreActive(db, admin.userId, senjaId, storeId, false, T0);
    const blm = detail.stores.find((s) => s.code === "BLM")!.id;
    await expect(merchants.setPlatformStoreActive(db, admin.userId, senjaId, blm, false, T0)).rejects.toThrow(/toko aktif terakhir/);
    await expect(merchants.setPlatformStoreActive(db, admin.userId, nostro.merchantId, blm, true, T0)).rejects.toThrow("Toko tidak ditemukan.");
    await merchants.setPlatformStoreActive(db, admin.userId, senjaId, storeId, true, T0);

    const studioLog = await db
      .selectFrom("settings_audit_log")
      .select("changed_by")
      .where("merchant_id", "=", senjaId)
      .where("table_name", "=", "stores")
      .execute();
    expect(studioLog.length).toBe(3);
    expect(new Set(studioLog.map((r) => r.changed_by)).size).toBe(1);
    expect(studioLog[0].changed_by).not.toBeNull();
  });

  it("counts stores, staff and sales per merchant for the console", async () => {
    const listed = await merchants.listPlatformMerchants(db, {}, T0);
    expect(listed.map((m) => m.slug)).toEqual(["kopi-senja", "nostro-cafe", "kopi-senja-2"]);
    expect(listed.find((m) => m.slug === "nostro-cafe")).toMatchObject({ storeCount: 2, activeStoreCount: 2, staffCount: 2, orders7d: 0, sales7d: 0 });
    expect(listed.find((m) => m.slug === "kopi-senja")).toMatchObject({ storeCount: 2, staffCount: 1 });
    // Search reaches store names and codes too.
    expect((await merchants.listPlatformMerchants(db, { q: "kemang" }, T0)).map((m) => m.slug)).toEqual(["kopi-senja", "nostro-cafe"]);
    expect((await merchants.listPlatformMerchants(db, { q: "100%_" }, T0))).toEqual([]);

    const overview = await merchants.platformOverview(db, T0);
    expect(overview.merchants).toEqual({ active: 2, suspended: 0, closed: 1 });
    expect(overview.stores).toEqual({ total: 5, active: 5 });
    expect(overview.platformAdmins).toBe(3);
  });

  // ---------------------------------------------------------------- Counter

  it("lets a platform admin sign in to Counter at any store with every permission", async () => {
    const senjaStore = (await merchants.getPlatformMerchant(db, "kopi-senja", T0))!.stores.find((s) => s.code === "BLM")!;
    const device = await counter.registerCounterDevice(db, { merchantId: senjaId, storeId: senjaStore.id, code: "POS-01", name: "Kasir" }, T0);
    const paired = await counter.pairDevice(db, { pairingCode: device.pairingCode, appVersion: "1.0.0" }, T0);
    const dina = await sessionUser(admin2Id);
    expect((await listMerchantAccess(db, dina)).find((a) => a.merchantId === senjaId)!.membershipId).toBeNull();

    const signed = await counter.signIn(db, paired.device, { email: "dina@servana.test", password: "rahasia-panjang-1" }, meta, T0);
    expect(signed.actor).toMatchObject({ roleName: "Admin platform", email: "dina@servana.test" });
    expect(signed.actor.permissions.has("counter.access")).toBe(true);
    expect(signed.actor.permissions.has("order.void")).toBe(true);
    const resolved = await counter.resolveSession(db, paired.device, signed.sessionToken, T0);
    expect(resolved.membershipId).toBe(signed.actor.membershipId);

    // Revoking platform admin ends it at once, in Counter and in Studio.
    await people.revokePlatformAdmin(db, admin.userId, admin2Id, T0);
    await expect(counter.resolveSession(db, paired.device, signed.sessionToken, T0)).rejects.toThrow(/Sesi kasir berakhir/);
    await expect(
      counter.signIn(db, paired.device, { email: "dina@servana.test", password: "rahasia-panjang-1" }, meta, T0),
    ).rejects.toThrow(/tidak punya akses kasir/);
    expect(await listMerchantAccess(db, (await getSessionUser(db, (await createSession(db, admin2Id, meta)).token))!)).toEqual([]);
    const ended = await db.selectFrom("memberships").select("status").where("user_id", "=", admin2Id).execute();
    expect(ended.map((m) => m.status)).toEqual(["disabled"]);
  });

  // ---------------------------------------------------------------- platform admins

  it("never leaves the platform without an admin, and nobody removes themselves", async () => {
    await expect(people.revokePlatformAdmin(db, admin.userId, admin.userId, T0)).rejects.toThrow(/sendiri/);
    await expect(people.revokePlatformAdmin(db, admin.userId, nostro.ownerUserId, T0)).rejects.toThrow("Akun ini bukan admin platform.");
    const tomi = (await db.selectFrom("users").select("id").where("email", "=", "tomi@servana.test").executeTakeFirstOrThrow()).id;
    await people.revokePlatformAdmin(db, admin.userId, tomi, T0);
    // Sari is now the only one; another admin could not remove her either.
    const { admins } = await people.listPlatformAdmins(db, T0);
    expect(admins.map((a) => a.email)).toEqual(["ops@servana.test"]);
    await expect(people.revokePlatformAdmin(db, tomi, admin.userId, T0)).rejects.toThrow(/minimal satu admin/);
    // Tomi's real staff membership at Nostro stays; only support access ends.
    expect((await staff.listStaff(db, nostro.merchantId)).find((m) => m.email === "tomi@servana.test")!.status).toBe("active");
  });

  it("invites a platform admin by link: a new person makes an account", async () => {
    await expect(people.invitePlatformAdmin(db, admin.userId, people.parsePlatformInvite({ email: "ops@servana.test" }), T0)).rejects.toThrow(
      /sudah menjadi admin platform/,
    );
    const first = await people.invitePlatformAdmin(db, admin.userId, people.parsePlatformInvite({ email: "Nia@Servana.test", fullName: "Nia" }), T0);
    const second = await people.invitePlatformAdmin(db, admin.userId, people.parsePlatformInvite({ email: "nia@servana.test" }), T0);
    expect((await people.readPlatformAdminInvite(db, first.token, T0)).state).toBe("used");
    expect(await people.readPlatformAdminInvite(db, second.token, T0)).toMatchObject({ state: "open", email: "nia@servana.test", invitedBy: "Sari Ops", hasAccount: false });
    const row = await db.selectFrom("platform_admin_invites").selectAll().where("email", "=", "nia@servana.test").where("revoked_at", "is", null).executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(hashSessionToken(second.token));
    expect(row.expires_at.getTime() - T0.getTime()).toBe(people.PLATFORM_INVITE_TTL_MS);

    await expect(people.acceptPlatformAdminInvite(db, second.token, { fullName: "Nia", password: "pendek" }, T0)).rejects.toThrow(PlatformError);
    const joined = await people.acceptPlatformAdminInvite(db, second.token, { fullName: "Nia Ops", password: "nia-rahasia-panjang" }, T0);
    const nia = await db.selectFrom("users").select(["is_platform_admin", "full_name"]).where("id", "=", joined.userId).executeTakeFirstOrThrow();
    expect(nia).toEqual({ is_platform_admin: true, full_name: "Nia Ops" });
    await expect(people.acceptPlatformAdminInvite(db, second.token, { userId: joined.userId }, T0)).rejects.toThrow("Link undangan tidak berlaku.");
    expect(await platformLog("platform_admin_granted")).toHaveLength(1);
  });

  it("invites someone with an account, who must accept signed in as that email", async () => {
    const link = await people.invitePlatformAdmin(db, admin.userId, people.parsePlatformInvite({ email: "andi@nostro.test" }), T0);
    expect(await people.readPlatformAdminInvite(db, link.token, T0)).toMatchObject({ state: "open", hasAccount: true });
    await expect(people.acceptPlatformAdminInvite(db, link.token, { fullName: "Andi", password: "andi-rahasia-panjang" }, T0)).rejects.toThrow(
      /sudah punya akun/,
    );
    const rudi = (await db.selectFrom("users").select("id").where("email", "=", "rudi@senja.test").executeTakeFirstOrThrow()).id;
    await expect(people.acceptPlatformAdminInvite(db, link.token, { userId: rudi }, T0)).rejects.toThrow(/Undangan ini untuk andi@nostro.test/);
    // Cancelled links stop working.
    const { invites } = await people.listPlatformAdmins(db, T0);
    await people.revokePlatformAdminInvite(db, admin.userId, invites.find((i) => i.email === "andi@nostro.test")!.id, T0);
    expect((await people.readPlatformAdminInvite(db, link.token, T0)).state).toBe("used");
    await expect(people.acceptPlatformAdminInvite(db, link.token, { userId: nostro.ownerUserId }, T0)).rejects.toThrow("Link undangan tidak berlaku.");
    expect((await people.readPlatformAdminInvite(db, "x".repeat(40), T0)).state).toBe("unknown");
  });

  it("refuses an expired platform admin invite", async () => {
    const link = await people.invitePlatformAdmin(db, admin.userId, people.parsePlatformInvite({ email: "lambat@servana.test" }), T0);
    const later = new Date(T0.getTime() + people.PLATFORM_INVITE_TTL_MS + 1);
    expect((await people.readPlatformAdminInvite(db, link.token, later)).state).toBe("expired");
    await expect(people.acceptPlatformAdminInvite(db, link.token, { fullName: "Lambat", password: "lambat-rahasia-1" }, later)).rejects.toThrow(
      /kedaluwarsa/,
    );
  });

  // ---------------------------------------------------------------- staff accounts

  it("finds staff across merchants without showing support access", async () => {
    expect(await people.searchUsers(db, "a", T0)).toEqual([]);
    const found = await people.searchUsers(db, "tomi", T0);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ email: "tomi@servana.test", isPlatformAdmin: false });
    expect(found[0].memberships.map((m) => [m.merchantSlug, m.roleName])).toEqual([["nostro-cafe", "Manajer toko"]]);
    const sari = (await people.searchUsers(db, "ops@servana", T0)).find((u) => u.email === "ops@servana.test")!;
    expect(sari.memberships).toEqual([]);
    expect(await people.searchUsers(db, "%", T0)).toEqual([]);
  });

  it("disables an account everywhere and brings it back", async () => {
    const rudi = (await db.selectFrom("users").select("id").where("email", "=", "rudi@senja.test").executeTakeFirstOrThrow()).id;
    const session = await createSession(db, rudi, meta);
    await expect(people.setUserDisabled(db, admin.userId, admin.userId, true, T0)).rejects.toThrow(/akun Anda sendiri/);
    const nia = (await db.selectFrom("users").select("id").where("email", "=", "nia@servana.test").executeTakeFirstOrThrow()).id;
    await expect(people.setUserDisabled(db, admin.userId, nia, true, T0)).rejects.toThrow(/Cabut dulu/);

    await people.setUserDisabled(db, admin.userId, rudi, true, T0);
    expect(await getSessionUser(db, session.token)).toBeNull();
    expect((await authenticate(db, "rudi@senja.test", "kopi-senja-rahasia", meta)).ok).toBe(false);
    await expect(people.createPasswordResetLink(db, admin.userId, rudi, T0)).rejects.toThrow(/nonaktif/);

    await people.setUserDisabled(db, admin.userId, rudi, false, T0);
    expect((await authenticate(db, "rudi@senja.test", "kopi-senja-rahasia", meta)).ok).toBe(true);
    expect((await platformLog("user_disabled")).length).toBe(1);
    expect((await platformLog("user_enabled")).length).toBe(1);
  });

  it("signs someone out of every Studio browser and Counter device", async () => {
    await createSession(db, nostro.ownerUserId, meta);
    const device = await counter.registerCounterDevice(db, { merchantId: nostro.merchantId, storeId: nostro.storeId, code: "POS-09", name: "Kasir depan" }, T0);
    const paired = await counter.pairDevice(db, { pairingCode: device.pairingCode, appVersion: "1.0.0" }, T0);
    const signed = await counter.signIn(db, paired.device, { email: "andi@nostro.test", password: "pemilik-rahasia-1" }, meta, T0);
    const openStudio = () =>
      db.selectFrom("user_sessions").select("id").where("user_id", "=", nostro.ownerUserId).where("revoked_at", "is", null).execute();
    const openCounter = () =>
      db
        .selectFrom("counter_sessions as cs")
        .innerJoin("memberships as ms", "ms.id", "cs.membership_id")
        .select("cs.id")
        .where("ms.user_id", "=", nostro.ownerUserId)
        .where("cs.revoked_at", "is", null)
        .execute();
    const studioBefore = (await openStudio()).length;
    expect(studioBefore).toBeGreaterThanOrEqual(1);
    expect(await openCounter()).toHaveLength(1);

    const ended = await people.revokeUserSessions(db, admin.userId, nostro.ownerUserId, T0);
    expect(ended).toBe(studioBefore + 1);
    expect(await openStudio()).toEqual([]);
    expect(await openCounter()).toEqual([]);
    await expect(counter.resolveSession(db, paired.device, signed.sessionToken, T0)).rejects.toThrow(/Sesi kasir berakhir/);
  });

  it("makes a one-time password link that signs the person out everywhere", async () => {
    const rudi = (await db.selectFrom("users").select("id").where("email", "=", "rudi@senja.test").executeTakeFirstOrThrow()).id;
    const oldSession = await createSession(db, rudi, meta);
    const first = await people.createPasswordResetLink(db, admin.userId, rudi, T0);
    const link = await people.createPasswordResetLink(db, admin.userId, rudi, T0);
    expect(link.email).toBe("rudi@senja.test");
    expect((await people.readPasswordReset(db, first.token, T0)).state).toBe("used");
    expect(await people.readPasswordReset(db, link.token, T0)).toEqual({ state: "open", email: "rudi@senja.test", fullName: "Rudi Senja" });
    const stored = await db.selectFrom("password_reset_links").select("token_hash").where("user_id", "=", rudi).execute();
    expect(stored.map((r) => r.token_hash)).toContain(hashSessionToken(link.token));

    await expect(people.redeemPasswordReset(db, link.token, "pendek", T0)).rejects.toThrow(PlatformError);
    const later = new Date(T0.getTime() + people.PASSWORD_RESET_TTL_MS + 1);
    await expect(people.redeemPasswordReset(db, link.token, "password-baru-rudi", later)).rejects.toThrow(/kedaluwarsa/);

    const done = await people.redeemPasswordReset(db, link.token, "password-baru-rudi", T0);
    expect(done.userId).toBe(rudi);
    const user = await db.selectFrom("users").select("password_hash").where("id", "=", rudi).executeTakeFirstOrThrow();
    expect(await verifyPassword("password-baru-rudi", user.password_hash!)).toBe(true);
    expect(await getSessionUser(db, oldSession.token)).toBeNull();
    await expect(people.redeemPasswordReset(db, link.token, "password-lain-rudi", T0)).rejects.toThrow("Link ganti password tidak berlaku.");
    expect((await people.readPasswordReset(db, link.token, T0)).state).toBe("used");
  });

  it("keeps a readable activity log, newest first, per merchant and by page", async () => {
    const all = await audit.listPlatformActivity(db);
    expect(all[0].action).toBe("password_reset_used");
    expect(all.every((a, i) => i === 0 || Number(all[i - 1].id) > Number(a.id))).toBe(true);
    const senja = await audit.listPlatformActivity(db, { merchantId: senjaId });
    expect(new Set(senja.map((a) => a.merchantName))).toEqual(new Set(["Kopi Senja Indonesia"]));
    expect(senja.map((a) => a.action)).toContain("store_active_changed");
    const page = await audit.listPlatformActivity(db, { limit: 2 });
    const next = await audit.listPlatformActivity(db, { limit: 2, before: page[1].id });
    expect(Number(next[0].id)).toBeLessThan(Number(page[1].id));
    expect(all.find((a) => a.action === "merchant_created")).toMatchObject({ actorName: "Sari Ops", label: "Menambah merchant" });
  });

  // ---------------------------------------------------------------- review follow-ups (PR #80)

  it("counts only sales in the console: placed to completed, inside the window, summed in rupiah", async () => {
    const account = await createMerchantAccount(db, { businessName: "Kopi Hitung", fullName: "Hana Hitung", email: "hana@hitung.test", password: "hitung-rahasia-1" });
    if (!account.ok) throw new Error("sign-up failed");
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", account.merchantId).executeTakeFirstOrThrow();
    const overviewBefore = await merchants.platformOverview(db, T0);
    const hoursAgo = (h: number) => new Date(T0.getTime() - h * 3_600_000);
    const orders: [string, number, Date][] = [
      ["placed", 50_000, hoursAgo(1)],
      ["completed", 25_000, hoursAgo(72)],
      ["pos_failed", 12_500, hoursAgo(30)],
      ["expired", 99_000, hoursAgo(1)],
      ["refunded", 77_000, hoursAgo(1)],
      ["cancelled", 11_000, hoursAgo(1)],
      ["pending_payment", 5_000, hoursAgo(1)],
      ["completed", 40_000, hoursAgo(24 * 8)],
    ];
    for (const [i, [status, total, placedAt]] of orders.entries()) {
      await db
        .insertInto("orders")
        .values({
          merchant_id: account.merchantId,
          store_id: store.id,
          source: "qr_table",
          channel: "dine_in",
          rounding_mode: "none",
          business_date: "2026-09-28",
          order_no: `H-${i}`,
          subtotal: total,
          grand_total: total,
          status,
          payment_status: status === "pending_payment" ? "pending" : "paid",
          placed_at: placedAt,
        })
        .execute();
    }
    const listed = (await merchants.listPlatformMerchants(db, { q: "kopi-hitung" }, T0)).find((m) => m.slug === account.merchantSlug)!;
    expect(listed).toMatchObject({ orders7d: 3, sales7d: 87_500 });
    expect(listed.lastOrderAt?.getTime()).toBe(hoursAgo(1).getTime());
    const detail = (await merchants.getPlatformMerchant(db, account.merchantSlug, T0))!;
    expect(detail.stores[0].orders7d).toBe(3);
    // The overview spans every merchant, so compare it with the same figures before these orders.
    const overview = await merchants.platformOverview(db, T0);
    expect({ orders: overview.ordersToday - overviewBefore.ordersToday, sales: overview.salesToday - overviewBefore.salesToday }).toEqual({
      orders: 1,
      sales: 50_000,
    });
  });

  it("shows a store as paused only until its pause ends", async () => {
    const paused = async (until: Date | null) => {
      await db
        .insertInto("store_settings")
        .values({ store_id: nostro.storeId, is_paused: true, paused_until: until })
        .onConflict((oc) => oc.column("store_id").doUpdateSet({ is_paused: true, paused_until: until }))
        .execute();
      return (await merchants.getPlatformMerchant(db, nostro.slug, T0))!.stores.find((st) => st.id === nostro.storeId)!.isPaused;
    };
    expect(await paused(new Date(T0.getTime() - 60_000))).toBe(false);
    expect(await paused(new Date(T0.getTime() + 3_600_000))).toBe(true);
    expect(await paused(null)).toBe(true);
    await db.updateTable("store_settings").set({ is_paused: false, paused_until: null }).where("store_id", "=", nostro.storeId).execute();
  });

  it("names the platform role around staff roles that already took its name", async () => {
    const account = await createMerchantAccount(db, { businessName: "Kopi Nama", fullName: "Nana Nama", email: "nana@nama.test", password: "nama-rahasia-1" });
    if (!account.ok) throw new Error("sign-up failed");
    for (const name of [support.PLATFORM_ROLE_NAME, `${support.PLATFORM_ROLE_NAME} (sistem)`]) {
      await db.insertInto("roles").values({ merchant_id: account.merchantId, name }).execute();
    }
    const membershipId = (await support.ensureSupportMembership(db, admin.userId, account.merchantId, T0))!;
    const role = await db
      .selectFrom("memberships as ms")
      .innerJoin("roles as r", "r.id", "ms.role_id")
      .select(["r.name", "r.is_platform"])
      .where("ms.id", "=", membershipId)
      .executeTakeFirstOrThrow();
    expect(role).toEqual({ name: `${support.PLATFORM_ROLE_NAME} (sistem 2)`, is_platform: true });
  });

  it("turns a platform admin's disabled staff membership into support access, so changes stay attributed", async () => {
    const tomi = (await db.selectFrom("users").select("id").where("email", "=", "tomi@servana.test").executeTakeFirstOrThrow()).id;
    await db.updateTable("users").set({ is_platform_admin: true }).where("id", "=", tomi).execute();
    const owner = { merchantId: nostro.merchantId, membershipId: nostro.ownerMembershipId };
    const tomiStaff = (await staff.listStaff(db, nostro.merchantId)).find((m) => m.email === "tomi@servana.test")!;
    await db.insertInto("membership_stores").values({ membership_id: tomiStaff.membershipId, merchant_id: nostro.merchantId, store_id: nostro.storeId }).execute();
    await staff.setMemberActive(db, owner, tomiStaff.membershipId, false, T0);

    const membershipId = await support.ensureSupportMembership(db, tomi, nostro.merchantId, T0);
    expect(membershipId).toBe(tomiStaff.membershipId);
    const row = await db
      .selectFrom("memberships as ms")
      .innerJoin("roles as r", "r.id", "ms.role_id")
      .select(["ms.status", "ms.is_platform_support", "r.name"])
      .where("ms.id", "=", membershipId!)
      .executeTakeFirstOrThrow();
    // The role the merchant gave stays; support access ignores it.
    expect(row).toEqual({ status: "active", is_platform_support: true, name: tomiStaff.roleName });
    const merchantLog = await db
      .selectFrom("settings_audit_log")
      .select(["changed_by", "changed_via", "old_value", "new_value"])
      .where("table_name", "=", "memberships")
      .where("record_id", "=", membershipId!)
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(merchantLog).toEqual({
      changed_by: membershipId,
      changed_via: "console",
      old_value: { status: "disabled", is_platform_support: false },
      new_value: { status: "active", is_platform_support: true },
    });
    // The merchant's store list stays too, but does not limit support access.
    expect(await db.selectFrom("membership_stores").select("store_id").where("membership_id", "=", membershipId!).execute()).toEqual([{ store_id: nostro.storeId }]);
    expect(await access.accessibleStoreIds(db, nostro.merchantId, membershipId!)).toBeNull();
    const dish = await db
      .insertInto("dishes")
      .values({ merchant_id: nostro.merchantId, name: "Es Kopi Susu", base_price: 25_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const priced = await prices.getDishStorePrices(db, nostro.merchantId, dish.id, membershipId!);
    const everyStore = await prices.getDishStorePrices(db, nostro.merchantId, dish.id, null);
    expect(new Set(priced.map((p) => p.storeId))).toEqual(new Set(everyStore.map((p) => p.storeId)));
    expect(new Set(everyStore.map((p) => p.storeId)).size).toBeGreaterThan(1);
    expect((await staff.listStaff(db, nostro.merchantId)).map((m) => m.email)).not.toContain("tomi@servana.test");
    expect((await platformLog("merchant_opened")).find((e) => e.actor_user_id === tomi)?.detail).toEqual({ from: "staff_disabled", to: "support" });

    // Support access only works while its user is a platform admin, even if the membership was left active.
    await db.updateTable("users").set({ is_platform_admin: false }).where("id", "=", tomi).execute();
    const kasir = (await staff.listRoles(db, nostro.merchantId)).find((r) => r.name === "Kasir")!;
    await expect(
      staff.createInvite(db, { merchantId: nostro.merchantId, membershipId: membershipId! }, staff.parseInviteInput({ email: "x@nostro.test", roleId: kasir.id, allStores: true }), T0),
    ).rejects.toThrow("Akun Anda tidak punya izin untuk perubahan ini.");
  });

  it("answers two invites for one email at the same moment with a message, and keeps one open link", async () => {
    const input = people.parsePlatformInvite({ email: "kembar@servana.test" });
    const results = await Promise.allSettled([
      people.invitePlatformAdmin(db, admin.userId, input, T0),
      people.invitePlatformAdmin(db, admin.userId, input, T0),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(PlatformError);
    const open = await db
      .selectFrom("platform_admin_invites")
      .select("id")
      .where("email", "=", "kembar@servana.test")
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    expect(open).toHaveLength(1);
  });
});
