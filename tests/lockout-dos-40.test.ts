import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { LOCKOUT_MAX_FAILURES } from "@/server/auth/policy";
import { authenticate } from "@/server/auth/service";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

/*
 * Kasus uji #40 — kunci login per email bisa dipakai mengunci pemilik (DoS).
 *
 * Diukur di origin/main e506942d, 1 Nov 2026: `authenticate` menghitung kegagalan dengan
 * `where("email", "=", email)` saja (src/server/auth/service.ts:40-51), jadi lima sandi salah dari
 * IP mana pun mengunci email itu untuk semua orang. Kasus 1, 2 dan 3 merah di main hari ini;
 * kasus 4-7 hijau di main dan harus tetap hijau (sisi lain aturan + "tidak ada yang lain berubah").
 *
 * Aturan yang dikunci di sini: kunci dihitung per (email + IP) — kegagalan dari jaringan lain tidak
 * mengunci pemilik. Batas IP 30 gagal/15 menit (rateRule "login_ip") tidak diuji di sini dan tidak
 * boleh berubah.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const meta = (ip: string) => ({ ip, userAgent: "vitest" });
const ATTACKER = "203.0.113.9";
const OWNER = "198.51.100.7";

describe.skipIf(!testDatabaseUrl)("kunci login tidak bisa dipakai mengunci pemilik (#40)", () => {
  let db: Kysely<DB>;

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

  /** Pemilik baru per kasus, supaya kegagalan di satu kasus tidak mengunci kasus berikutnya. */
  async function victim(slug: string, password = "password-pemilik-1") {
    const email = `pemilik-${slug}@test.id`;
    await db.insertInto("users").values({ email, full_name: "Pemilik", password_hash: await hashPassword(password) }).execute();
    const wrong = (ip: string) => authenticate(db, email, "sandi-salah", meta(ip));
    const right = (ip: string) => authenticate(db, email, password, meta(ip));
    return { email, wrong, right };
  }

  it("kegagalan dari IP penyerang tidak mengunci pemilik yang masuk dari IP-nya sendiri", async () => {
    const { wrong, right } = await victim("serang");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) await wrong(ATTACKER);
    expect(await right(OWNER)).toMatchObject({ ok: true });
  });

  it("batas atas: kegagalan tersebar dari lima IP berbeda pun tidak mengunci pemilik", async () => {
    const { wrong, right } = await victim("sebar");
    const ips = ["203.0.113.11", "203.0.113.12", "203.0.113.13", "203.0.113.14", "203.0.113.15"];
    for (const ip of ips) await wrong(ip);
    expect(await right(OWNER)).toMatchObject({ ok: true });
  });

  it("batas bawah: satu kegagalan kurang dari batas, pemilik tetap bisa masuk", async () => {
    const { wrong, right } = await victim("kurang");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES - 1; i += 1) await wrong(ATTACKER);
    expect(await right(OWNER)).toMatchObject({ ok: true });
  });

  it("sisi lain aturan: lima gagal dari IP itu sendiri tetap menolak percobaan berikutnya dari IP itu", async () => {
    const { wrong, right } = await victim("sendiri");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) await wrong(OWNER);
    // Opsi A menjawab "locked", opsi B menahan dengan jeda; keduanya berarti tidak boleh masuk.
    expect(await right(OWNER)).not.toMatchObject({ ok: true });
  });

  it("tanpa IP sama sekali (TRUSTED_PROXY_HOPS=0), kegagalan orang lain tetap tidak mengunci pemilik", async () => {
    // Jebakan implementasi: `where("ip", "=", null)` di Kysely tidak cocok dengan baris mana pun,
    // jadi kunci per (email+IP) yang naif menghapus kunci itu sendiri saat IP tidak diketahui.
    const { wrong, right } = await victim("tanpa-ip");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) await wrong(null as unknown as string);
    expect(await right(OWNER)).toMatchObject({ ok: true });
  });

  it("tidak ada yang lain berubah: tanpa IP, lima gagal dari alamat yang sama tetap menahan", async () => {
    const { wrong, right } = await victim("tanpa-ip-sendiri");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) await wrong(null as unknown as string);
    expect(await right(null as unknown as string)).not.toMatchObject({ ok: true });
  });

  it("tidak ada yang lain berubah: sandi salah biasa tetap dijawab \"invalid\", bukan \"locked\"", async () => {
    const { wrong, right } = await victim("invalid");
    expect(await wrong(OWNER)).toEqual({ ok: false, reason: "invalid" });
    expect(await right(OWNER)).toMatchObject({ ok: true });
  });

  it("tidak ada yang lain berubah: email tak dikenal tetap dijawab sama dari IP mana pun", async () => {
    expect(await authenticate(db, "tidak-ada@test.id", "sandi-salah", meta(ATTACKER))).toEqual({ ok: false, reason: "invalid" });
    expect(await authenticate(db, "tidak-ada@test.id", "sandi-salah", meta(OWNER))).toEqual({ ok: false, reason: "invalid" });
  });

  it("tidak ada yang lain berubah: kegagalan orang lain tetap tercatat dengan IP-nya", async () => {
    const { email, wrong } = await victim("catat");
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i += 1) await wrong(ATTACKER);
    const rows = await db
      .selectFrom("login_attempts")
      .select(["ip", "succeeded"])
      .where("email", "=", email)
      .execute();
    expect(rows).toHaveLength(LOCKOUT_MAX_FAILURES);
    expect(rows.every((row) => row.ip === ATTACKER && !row.succeeded)).toBe(true);
  });
});
