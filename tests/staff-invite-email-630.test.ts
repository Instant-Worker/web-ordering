/**
 * Kasus uji #630 bagian (c) — undangan staf Studio dikirim lewat email.
 *
 * K1-K8 mengunci pengiriman dasar (#738). N1-N8 melengkapinya (#630 bagian c, ADR-092): hasil kirim dicatat
 * dan ditampilkan ke pengundang, perpanjangan mengirim ke alamat undangan yang tersimpan (bukan isian
 * formulir), tanpa alamat https publik tidak ada email dengan tautan relatif, dan email yang sama untuk
 * tautan yang sama membawa id yang sama (kunci idempotensi penyedia).
 *
 * Kontrak yang dikunci di sini: undangan keluar lewat `configuredSender()` — pengirim yang sama dengan
 * seluruh aplikasi, jadi setelan email deployment (Resend) yang dipakai — ke alamat undangan yang sudah
 * dinormalkan, kanal email, tujuan "transactional": bukan kampanye CRM, jadi tanpa izin promo, tanpa
 * daftar suppressi promo dan tanpa hak berhenti. Tautan di email sama dengan tautan yang ditampilkan
 * Studio. Tanpa pengirim, undangan tetap dibuat dan tautannya tetap ditampilkan.
 *
 * Tidak ada email sungguhan: pengirimnya FakeMessageSender.
 */
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashSessionToken } from "@/server/auth/tokens";
import { buildInviteEmail, inviteEmailId, sendInviteEmail } from "@/server/staff/invite-email";
import { listInvites, readInvite, recordInviteEmail } from "@/server/staff/staff";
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
    access: { merchantId: state.merchantId, membershipId: state.membershipId, merchantName: "Nostro Cafe", permissions: state.permissions },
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
    vi.stubEnv("STUDIO_BASE_URL", "https://studio.servana.test");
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
  const statusOf = async (email: string) =>
    db.selectFrom("staff_invites").select(["email_status", "emailed_at"]).where("merchant_id", "=", merchantId).where("email", "=", email).executeTakeFirstOrThrow();

  it("N1 — email terkirim: hasil 'sent' dicatat, tampil di daftar, dan email memakai alamat https publik", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "n1@nostro.test" }));
    expect(res.emailed).toBe("sent");
    expect((await statusOf("n1@nostro.test")).email_status).toBe("sent");
    expect((await listInvites(db, merchantId)).find((i) => i.email === "n1@nostro.test")?.emailStatus).toBe("sent");
    expect(sender.sent[0].body).toContain(`https://studio.servana.test${res.link?.path}`);
    expect(sender.sent[0].subject).toContain("Nostro Cafe");
  });

  it("N2 — penyedia menolak: undangan dan tautan tetap ada, hasil 'failed' dicatat, tanpa error ke pengundang", async () => {
    sender.failNext = 1;
    const res = await actions.inviteAction(slug, {}, form({ email: "n2@nostro.test" }));
    expect(res.error).toBeUndefined();
    expect(res.emailed).toBe("failed");
    expect(res.link?.path).toMatch(/^\/admin\/invite\//);
    expect((await statusOf("n2@nostro.test")).email_status).toBe("failed");
  });

  it("N3 — tanpa alamat https publik: tidak ada email dengan tautan relatif, hasil 'off'", async () => {
    vi.stubEnv("STUDIO_BASE_URL", "");
    vi.stubEnv("SITE_URL", "");
    vi.stubEnv("ORDER_BASE_URL", "http://localhost:3000");
    const res = await actions.inviteAction(slug, {}, form({ email: "n3@nostro.test" }));
    expect(res.emailed).toBe("off");
    expect(sender.sent).toHaveLength(0);
    expect((await statusOf("n3@nostro.test")).email_status).toBe("off");
  });

  it("N4 — perpanjangan mengirim ke alamat undangan yang tersimpan, bukan ke isian formulir yang diubah", async () => {
    await actions.inviteAction(slug, {}, form({ email: "n4@nostro.test" }));
    const inviteId = (await invitesOf("n4@nostro.test"))[0].id;
    sender.sent.length = 0;
    await actions.renewInviteAction(slug, {}, form({ email: "penyerang@jahat.test", inviteId }));
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].to).toBe("n4@nostro.test");
    expect(await invitesOf("penyerang@jahat.test")).toHaveLength(0);
  });

  it("N5 — perpanjangan: status email direset lalu dicatat untuk tautan baru, tautan lama mati", async () => {
    const first = await actions.inviteAction(slug, {}, form({ email: "n5@nostro.test" }));
    const inviteId = (await invitesOf("n5@nostro.test"))[0].id;
    sender.failNext = 1;
    const renewed = await actions.renewInviteAction(slug, {}, form({ inviteId }));
    expect(renewed.emailed).toBe("failed");
    expect((await statusOf("n5@nostro.test")).email_status).toBe("failed");
    expect((await readInvite(db, tokenOf(first.link?.path ?? ""))).state).toBe("unknown");
    expect((await readInvite(db, tokenOf(renewed.link?.path ?? ""))).state).toBe("open");
  });

  it("N6 — mencatat hasil dibatasi merchant, undangan terbuka, dan tautan yang dikirim", async () => {
    const res = await actions.inviteAction(slug, {}, form({ email: "n6@nostro.test" }));
    const inviteId = (await invitesOf("n6@nostro.test"))[0].id;
    const hash = hashSessionToken(tokenOf(res.link?.path ?? ""));
    await recordInviteEmail(db, "00000000-0000-4000-8000-000000000000", inviteId, hash, "failed");
    await recordInviteEmail(db, merchantId, inviteId, hashSessionToken("tautan-lama-yang-sudah-diganti"), "failed");
    expect((await statusOf("n6@nostro.test")).email_status).toBe("sent");
  });

  it("N7 — id email deterministik per tautan dan berbeda untuk tautan baru; penyedia menerimanya sebagai kunci idempotensi", async () => {
    expect(inviteEmailId("i1", "h1")).toBe(inviteEmailId("i1", "h1"));
    expect(inviteEmailId("i1", "h1")).not.toBe(inviteEmailId("i1", "h2"));
    expect(inviteEmailId("i1", "h1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    const input = { inviteId: "i1", tokenHash: "h1", to: "N7@Nostro.test", merchantName: "Nostro Cafe", fullName: null, path: "/admin/invite/abc", expiresAt: new Date() };
    await sendInviteEmail(sender, input, "https://studio.servana.test");
    await sendInviteEmail(sender, input, "https://studio.servana.test");
    expect(sender.sent.map((m) => m.id)).toEqual([inviteEmailId("i1", "h1"), inviteEmailId("i1", "h1")]);
    expect(sender.sent[0].to).toBe("n7@nostro.test");
  });

  it("N8 — nama merchant di HTML di-escape dan email tidak memuat unsubscribe promo", () => {
    const email = buildInviteEmail({ merchantName: "Kedai <script>x</script>", fullName: null, link: "https://studio.servana.test/admin/invite/abc", expiresAt: new Date("2026-11-10T00:00:00Z") });
    expect(email.html).not.toContain("<script>x");
    expect(email.html).toContain("https://studio.servana.test/admin/invite/abc");
    expect(email.headers["List-Unsubscribe"]).toBeUndefined();
    expect(email.text).toContain("hanya bisa dipakai sekali");
  });
});
