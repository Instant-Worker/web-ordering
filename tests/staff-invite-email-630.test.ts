/**
 * Kasus uji #630 bagian (c) — undangan staf Studio dikirim lewat email.
 *
 * Diukur di origin/main 9f247bae, 2 Nov 2026: `createInvite` menyimpan undangan dan `inviteAction`
 * mengembalikan tautannya untuk ditampilkan sekali, tetapi tidak satu pun email keluar
 * (`src/app/admin/(app)/m/[merchant]/staff/actions.ts` tidak memanggil pengirim mana pun), jadi pemilik
 * baru hanya menerima tautan kalau pengundang mengirimkannya sendiri. K1-K4 merah di main hari ini;
 * K5-K8 hijau dan harus tetap hijau.
 *
 * Kontrak yang dikunci di sini: undangan keluar lewat `configuredSender()` — pengirim yang sama dengan
 * seluruh aplikasi, jadi setelan email deployment (Resend) yang dipakai — ke alamat undangan yang sudah
 * dinormalkan, kanal email, tujuan "transactional": bukan kampanye CRM, jadi tanpa izin promo, tanpa
 * daftar suppressi promo dan tanpa hak berhenti. Tautan di email sama dengan tautan yang ditampilkan
 * Studio. Tanpa pengirim, undangan tetap dibuat dan tautannya tetap ditampilkan.
 *
 * Tidak ada kode produksi yang diubah.
 */
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashSessionToken } from "@/server/auth/tokens";
import { FakeMessageSender } from "@/server/crm/sender";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

const state = vi.hoisted(() => ({
  db: null as unknown,
  merchantId: "",
  membershipId: "",
  permissions: new Set<string>(),
  sender: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/db/client", () => ({ getDb: () => state.db }));
vi.mock("@/server/auth/session", () => ({
  requireMerchant: async () => ({
    access: { merchantId: state.merchantId, membershipId: state.membershipId, permissions: state.permissions },
  }),
}));
vi.mock("@/server/telemetry/staff", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  trackStaffAction: () => undefined,
  trackStaffActionDenied: () => undefined,
  trackStaffActionRejected: () => undefined,
}));
vi.mock("@/server/crm/providers", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  configuredSender: () => state.sender,
}));


const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("undangan staf dikirim lewat email (#630 bagian c)", () => {
  let db: Kysely<DB>;
  let actions: typeof import("@/app/admin/(app)/m/[merchant]/staff/actions");
  let slug: string;
  let merchantId: string;
  let roleId: string;
  let sender: FakeMessageSender;
  const INVITED = "Rina.Baru@Nostro.test";
  const NORMALISED = "rina.baru@nostro.test";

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
    if (!account.ok) throw new Error("sign-up gagal");
    slug = account.merchantSlug;
    const membership = await db
      .selectFrom("memberships")
      .select(["id", "merchant_id"])
      .where("user_id", "=", account.userId)
      .executeTakeFirstOrThrow();
    merchantId = membership.merchant_id;
    roleId = (
      await db
        .selectFrom("roles")
        .select("id")
        .where("merchant_id", "=", merchantId)
        .where("name", "=", "Kasir")
        .executeTakeFirstOrThrow()
    ).id;

    state.db = db;
    state.merchantId = merchantId;
    state.membershipId = membership.id;
    actions = await import("@/app/admin/(app)/m/[merchant]/staff/actions");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  beforeEach(() => {
    sender = new FakeMessageSender();
    state.sender = sender;
    state.permissions = new Set(["staff.manage"]);
  });

  const form = (over: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("email", INVITED);
    fd.set("fullName", "Rina Baru");
    fd.set("roleId", roleId);
    fd.set("allStores", "on");
    for (const [key, value] of Object.entries(over)) fd.set(key, value);
    return fd;
  };
  const invitesOf = (email: string) =>
    db.selectFrom("staff_invites").select(["id", "token_hash"]).where("merchant_id", "=", merchantId).where("email", "=", email).execute();
  const tokenOf = (link: string) => link.split("/").pop() ?? "";
  const crmRows = async (table: "crm_consents" | "crm_messages") =>
    db.selectFrom(table).select("id").where("merchant_id", "=", merchantId).execute();

  it("K1 merah — undangan mengirim tepat satu email, kanal email, tujuan transaksional, ke alamat yang dinormalkan", async () => {
    const res = await actions.inviteAction(slug, {}, form());
    expect(res.error).toBeUndefined();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ channel: "email", to: NORMALISED, purpose: "transactional" });
  });

  it("K2 merah — badan email memuat tautan yang sama dengan yang ditampilkan Studio", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "sama@nostro.test" }));
    const link = res.link?.path ?? "";
    expect(link).toMatch(/^\/admin\/invite\/[A-Za-z0-9_-]{40,}$/);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].body).toContain(link);
  });

  it("K3 merah — perpanjangan mengirim email baru dengan tautan baru, dan menyebut tautan lama tidak lagi", async () => {
    const first = await actions.inviteAction(slug, {}, form({ email: "perpanjang@nostro.test" }));
    const inviteId = (await invitesOf("perpanjang@nostro.test"))[0].id;
    const renewed = await actions.renewInviteAction(slug, {}, form({ email: "perpanjang@nostro.test", inviteId }));
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[0].body).toContain(first.link?.path ?? "x");
    expect(sender.sent[1].body).toContain(renewed.link?.path ?? "y");
    expect(sender.sent[1].body).not.toContain(first.link?.path ?? "z");
  });

  it("K4 merah — undangan transaksional, bukan kampanye CRM: alamat tanpa izin promo tetap diundang dan tidak ada baris CRM ditulis", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "tanpa-izin@nostro.test" }));
    expect(res.error).toBeUndefined();
    expect(sender.sent).toHaveLength(1);
    expect(await crmRows("crm_consents")).toHaveLength(0);
    expect(await crmRows("crm_messages")).toHaveLength(0);
  });

  it("K5 hijau — tanpa izin staff.manage: pesan izin, nol email, nol undangan", async () => {
    state.permissions = new Set();
    const res = await actions.inviteAction(slug, {}, form({ email: "ditolak@nostro.test" }));
    expect(res.error).toMatch(/izin/);
    expect(sender.sent).toHaveLength(0);
    expect(await invitesOf("ditolak@nostro.test")).toHaveLength(0);
  });

  it("K6 hijau — alamat tidak sah: pesan format, nol email, nol undangan", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "rina" }));
    expect(res.error).toMatch(/email/i);
    expect(sender.sent).toHaveLength(0);
    expect(await invitesOf("rina")).toHaveLength(0);
  });

  it("K7 hijau — tidak ada pengirim email yang bisa dipakai: undangan tetap dibuat dan tautannya tetap ditampilkan", async () => {
    state.sender = null;
    const res = await actions.inviteAction(slug, {}, form({ email: "tanpa-pengirim@nostro.test" }));
    expect(res.error).toBeUndefined();
    expect(res.link?.path).toMatch(/^\/admin\/invite\//);
    expect(await invitesOf("tanpa-pengirim@nostro.test")).toHaveLength(1);
  });

  it("K8 hijau — tidak ada yang lain berubah: satu undangan (hash saja), satu baris audit, tanpa anggota baru", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "utuh@nostro.test" }));
    const token = tokenOf(res.link?.path ?? "");
    const invite = await db
      .selectFrom("staff_invites")
      .selectAll()
      .where("merchant_id", "=", merchantId)
      .where("email", "=", "utuh@nostro.test")
      .executeTakeFirstOrThrow();
    expect(invite.token_hash).toBe(hashSessionToken(token));
    expect(JSON.stringify(invite)).not.toContain(token);
    expect(
      await db
        .selectFrom("settings_audit_log")
        .select("id")
        .where("merchant_id", "=", merchantId)
        .where("table_name", "=", "staff_invites")
        .where("record_id", "=", invite.id)
        .execute(),
    ).toHaveLength(1);
    expect(await db.selectFrom("memberships").select("id").where("merchant_id", "=", merchantId).execute()).toHaveLength(1);
  });
});
