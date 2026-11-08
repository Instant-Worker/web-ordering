import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { ENROLL_TTL_MS, MAX_DEVICES_PER_STORE } from "@/server/counter/enroll";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

// The Counter routes use the shared rate limiter, which is marked server-only.
vi.mock("server-only", () => ({}));

/*
 * KSR-11: pairing a device inside the app. Permission matrix against the API, attempt limits and lockout,
 * the audit trail, and that no secret is stored or logged. Runs only with a disposable database:
 * TEST_DATABASE_URL=postgres://... npm test
 */
const url = process.env.TEST_DATABASE_URL;
const PASSWORD = "pasang-perangkat-2026";
const T0 = new Date("2026-11-08T10:00:00Z");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe.skipIf(!url)("Pasang perangkat lewat login (KSR-11)", () => {
  let raw: Client;
  let db: Kysely<DB>;
  const ids = { a: "", b: "", a1: "", a2: "", b1: "" };
  const roles: Record<string, string> = {};
  let ipCounter = 0;
  const freshIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

  const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await raw.query<T>(sql, params)).rows[0];
  const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await raw.query<T>(sql, params)).rows;

  const call = async (
    method: string,
    route: string,
    opts: { body?: unknown; bearer?: string; device?: string; ip?: string; key?: string; now?: Date } = {},
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? freshIp() };
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    if (opts.device) headers["x-device-token"] = opts.device;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const response = await handleCounterRequest(
      db,
      new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
      route.split("/"),
      { now: opts.now ?? T0 },
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (await response.json()) as any };
  };

  const login = (email: string, password = PASSWORD, opts: { ip?: string; now?: Date } = {}) => call("POST", "enroll/session", { body: { email, password }, ...opts });
  const enroll = (token: string, body: unknown, opts: { key?: string; now?: Date } = {}) => call("POST", "enroll/device", { body, bearer: token, ...opts });

  const account: Record<string, { userId: string; membershipId: string }> = {};

  beforeAll(async () => {
    raw = new Client({ connectionString: url });
    await raw.connect();
    await raw.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(raw, path.join(process.cwd(), "db/migrations"));
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: url }) }) });

    ids.a = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Kedai A', 'a') RETURNING id")).id;
    ids.b = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Kedai B', 'b') RETURNING id")).id;
    ids.a1 = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'Cabang A1') RETURNING id", [ids.a])).id;
    ids.a2 = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S2', 'Cabang A2') RETURNING id", [ids.a])).id;
    ids.b1 = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'Cabang B1') RETURNING id", [ids.b])).id;

    const defs: [string, string, string[]][] = [
      ["manajer", ids.a, ["counter.access", "device.manage", "order.create"]],
      ["kasir", ids.a, ["counter.access", "order.create"]],
      ["tanpa-counter", ids.a, ["device.manage"]],
      ["manajer", ids.b, ["counter.access", "device.manage"]],
      ["kasir-b", ids.b, ["counter.access"]],
    ];
    for (const [name, merchant, permissions] of defs) {
      const role = await one<{ id: string }>("INSERT INTO roles (merchant_id, name) VALUES ($1, $2) RETURNING id", [merchant, name]);
      roles[`${merchant === ids.a ? "a" : "b"}:${name}`] = role.id;
      for (const code of permissions) await raw.query("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2)", [role.id, code]);
    }
    const addTo = async (key: string, email: string, merchant: string, role: string, stores: string[] = []) => {
      const side = merchant === ids.a ? "a" : "b";
      const user = await one<{ id: string }>("INSERT INTO users (email, full_name, password_hash) VALUES ($1, $2, $3) RETURNING id", [email, key, await hashPassword(PASSWORD)]);
      const membership = await one<{ id: string }>("INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES ($1, $2, $3, 'active') RETURNING id", [user.id, merchant, roles[`${side}:${role}`]]);
      for (const store of stores) await raw.query("INSERT INTO membership_stores (membership_id, merchant_id, store_id) VALUES ($1, $2, $3)", [membership.id, merchant, store]);
      account[key] = { userId: user.id, membershipId: membership.id };
      return user.id;
    };
    await addTo("manajer", "manajer@a.test", ids.a, "manajer");
    await addTo("kasir", "kasir@a.test", ids.a, "kasir");
    await addTo("scoped", "scoped@a.test", ids.a, "manajer", [ids.a1]);
    await addTo("nocounter", "nocounter@a.test", ids.a, "tanpa-counter");
    await addTo("owner-b", "manajer@b.test", ids.b, "manajer");
    await addTo("kasir-b", "kasir@b.test", ids.b, "kasir-b");
    // A person who is a manager at A and only a cashier at B.
    const both = await addTo("both", "both@a.test", ids.a, "manajer");
    await raw.query("INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES ($1, $2, $3, 'active')", [both, ids.b, roles["b:kasir-b"]]);
    // A cap test account and one that gets disabled.
    await addTo("capped", "capped@a.test", ids.a, "manajer");
    await addTo("leaver", "leaver@a.test", ids.a, "manajer");
  });

  afterAll(async () => {
    await db?.destroy();
    await raw?.end();
  });

  describe("masuk untuk memasang", () => {
    it("mendaftar hanya cabang yang boleh dipasangi akun itu", async () => {
      const manajer = await login("manajer@a.test");
      expect(manajer.status).toBe(200);
      expect(manajer.body.data.stores.map((s: { id: string }) => s.id).sort()).toEqual([ids.a1, ids.a2].sort());
      expect(manajer.body.data.stores[0]).toMatchObject({ merchantName: "Kedai A" });

      // The membership's store list narrows it.
      const scoped = await login("scoped@a.test");
      expect(scoped.body.data.stores.map((s: { id: string }) => s.id)).toEqual([ids.a1]);

      // Another merchant's manager sees only their own store.
      const other = await login("manajer@b.test");
      expect(other.body.data.stores.map((s: { id: string }) => s.id)).toEqual([ids.b1]);

      // Manager at A, cashier at B: B's store is not offered.
      const both = await login("both@a.test");
      expect(both.body.data.stores.map((s: { id: string }) => s.id).sort()).toEqual([ids.a1, ids.a2].sort());
    });

    it("kasir tanpa izin kelola perangkat diminta menghubungi manajer, tanpa token", async () => {
      for (const email of ["kasir@a.test", "kasir@b.test"]) {
        const r = await login(email);
        expect(r.status).toBe(403);
        expect(r.body.error).toMatchObject({ code: "forbidden", details: { reason: "manager_required", permission: "device.manage" } });
        expect(r.body.error.message).toContain("Minta manajer");
        expect(r.body.data).toBeUndefined();
      }
      const denied = await rows<{ status: string; token_hash: string | null }>("SELECT status, token_hash FROM counter_enrollments WHERE status = 'denied'");
      expect(denied).toHaveLength(2);
      expect(denied.every((d) => d.token_hash === null)).toBe(true);
    });

    it("menjawab sama untuk email yang tidak ada dan kata sandi yang salah", async () => {
      const wrong = await login("manajer@a.test", "salah-salah-salah");
      const unknown = await login("tidak-ada@a.test", "salah-salah-salah");
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.error).toMatchObject({ code: "unauthorized", message: "Email atau kata sandi salah.", details: { reason: "invalid" } });
    });

    it("mengunci akun sementara setelah lima kali salah dari alamat yang sama, dan memakai kalimat kunci yang sama dengan masuk kasir", async () => {
      const { LOCKOUT_MESSAGE } = await import("@/server/auth/policy");
      const ip = freshIp();
      for (let i = 0; i < 5; i++) expect((await login("scoped@a.test", "salah-salah-salah", { ip })).body.error.details.reason).toBe("invalid");
      // Even the right password waits.
      const locked = await login("scoped@a.test", PASSWORD, { ip });
      expect(locked.status).toBe(401);
      expect(locked.body.error).toMatchObject({ message: LOCKOUT_MESSAGE, details: { reason: "locked" } });
      // A stranger on another network cannot lock the owner out.
      expect((await login("scoped@a.test", PASSWORD, { ip: freshIp() })).status).toBe(200);
      // After the window it opens again.
      expect((await login("scoped@a.test", PASSWORD, { ip, now: new Date(T0.getTime() + 16 * 60 * 1000) })).status).toBe(200);
    });

    it("membatasi percobaan gagal per alamat jaringan, lintas akun, lalu menolak juga yang benar", async () => {
      const ip = freshIp();
      for (let i = 0; i < 10; i++) expect((await login(`tebakan-${i}@a.test`, "salah-salah-salah", { ip })).status).toBe(401);
      const blocked = await login("manajer@a.test", PASSWORD, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("rate_limited");
      // Another address is not held back, and the window ends.
      expect((await login("manajer@a.test", PASSWORD, { ip: freshIp() })).status).toBe(200);
      expect((await login("manajer@a.test", PASSWORD, { ip, now: new Date(T0.getTime() + 16 * 60 * 1000) })).status).toBe(200);
    });

    it("tidak menghitung masuk yang benar terhadap batas alamat", async () => {
      const ip = freshIp();
      for (let i = 0; i < 12; i++) expect((await login("manajer@a.test", PASSWORD, { ip })).status).toBe(200);
    });

    it("menyimpan hanya hash token pemasangan, dan token itu tidak membuka rute lain", async () => {
      const r = await login("manajer@a.test");
      const token: string = r.body.data.enrollToken;
      const stored = await one<{ token_hash: string; status: string; expires_at: Date }>("SELECT token_hash, status, expires_at FROM counter_enrollments WHERE token_hash = $1", [sha256(token)]);
      expect(stored.status).toBe("open");
      expect(stored.expires_at.getTime() - T0.getTime()).toBe(ENROLL_TTL_MS);
      expect(await rows("SELECT 1 FROM counter_enrollments WHERE token_hash = $1", [token])).toHaveLength(0);
      // Not a cashier session and not a device token.
      expect((await call("GET", "me", { bearer: token })).status).toBe(401);
      expect((await call("GET", "me", { bearer: token, device: token })).status).toBe(401);
      expect((await call("GET", "sync/pull", { bearer: token, device: token })).status).toBe(401);
    });

    it("pemasangan yang ditutup tidak bisa dipakai lagi", async () => {
      const token: string = (await login("manajer@a.test")).body.data.enrollToken;
      expect((await call("DELETE", "enroll/session", { bearer: token })).status).toBe(200);
      const r = await enroll(token, { storeId: ids.a1 });
      expect(r.status).toBe(401);
      expect(await one("SELECT 1 FROM ordering_devices WHERE store_id = $1 AND code = 'POS-99'", [ids.a1])).toBeUndefined();
    });
  });

  describe("memasang perangkat", () => {
    let first: { deviceToken: string; device: { id: string; code: string; name: string }; session: { sessionToken: string } | null };

    it("membuat perangkat milik cabang itu, memberi token sekali, dan langsung memasukkan akun yang punya akses kasir", async () => {
      const token: string = (await login("manajer@a.test")).body.data.enrollToken;
      const r = await enroll(token, { storeId: ids.a1, name: "  Kasir   depan ", appVersion: "2.0.0" });
      expect(r.status).toBe(200);
      first = r.body.data;
      expect(first.device).toMatchObject({ code: "POS-01", name: "Kasir depan" });
      expect(r.body.data.store).toMatchObject({ id: ids.a1, name: "Cabang A1" });

      const row = await one<{ store_id: string; type: string; status: string; device_token_hash: string; paired_at: Date; last_seen_at: Date | null; app_version: string }>(
        "SELECT store_id, type, status, device_token_hash, paired_at, last_seen_at, app_version FROM ordering_devices WHERE id = $1",
        [first.device.id],
      );
      expect(row).toMatchObject({ store_id: ids.a1, type: "console", status: "active", app_version: "2.0.0" });
      expect(row.device_token_hash).toBe(sha256(first.deviceToken));
      expect(row.last_seen_at).toBeNull();

      // The device token and the session the answer carries open the app.
      expect(first.session).not.toBeNull();
      const me = await call("GET", "me", { device: first.deviceToken, bearer: first.session!.sessionToken });
      expect(me.status).toBe(200);
      expect(me.body.data).toMatchObject({ device: { id: first.device.id, code: "POS-01" }, store: { id: ids.a1 }, merchant: { slug: "a" } });
      // A fresh device holds no station until the manager picks them.
      expect(await rows("SELECT 1 FROM device_print_stations WHERE device_id = $1", [first.device.id])).toHaveLength(0);
    });

    it("pemasang bisa langsung memilih station untuk perangkat barunya, kasir biasa tidak", async () => {
      const station = await one<{ id: string }>("SELECT id FROM print_stations WHERE store_id = $1 AND is_cashier", [ids.a1]);
      const put = await call("PUT", "device/stations", { device: first.deviceToken, bearer: first.session!.sessionToken, body: { stationIds: [station.id] } });
      expect(put.status).toBe(200);
      expect(put.body.data.heldStationIds).toEqual([station.id]);

      // A cashier of the store signs in on the same device and may not change the stations.
      const cashier = await call("POST", "auth/login", { device: first.deviceToken, body: { email: "kasir@a.test", password: PASSWORD } });
      expect(cashier.status).toBe(200);
      const denied = await call("PUT", "device/stations", { device: first.deviceToken, bearer: cashier.body.data.sessionToken, body: { stationIds: [] } });
      expect(denied.status).toBe(403);
      expect(denied.body.error.details).toMatchObject({ permission: "device.manage" });
    });

    it("memberi nomor kode berikutnya yang kosong di cabang, dan kode yang sama boleh ada di cabang lain", async () => {
      const second = await enroll((await login("manajer@a.test")).body.data.enrollToken, { storeId: ids.a1 });
      expect(second.body.data.device).toMatchObject({ code: "POS-02", name: "POS-02" });
      const other = await enroll((await login("manajer@a.test")).body.data.enrollToken, { storeId: ids.a2 });
      expect(other.body.data.device.code).toBe("POS-01");
      const b = await enroll((await login("manajer@b.test")).body.data.enrollToken, { storeId: ids.b1 });
      expect(b.body.data.device.code).toBe("POS-01");
    });

    it("satu token pemasangan membuat satu perangkat; yang kedua dengan kunci lain ditolak", async () => {
      const token: string = (await login("manajer@a.test")).body.data.enrollToken;
      const before = Number((await one<{ n: string }>("SELECT count(*) AS n FROM ordering_devices WHERE store_id = $1", [ids.a2])).n);
      expect((await enroll(token, { storeId: ids.a2 })).status).toBe(200);
      const again = await enroll(token, { storeId: ids.a2 });
      expect(again.status).toBe(401);
      expect(Number((await one<{ n: string }>("SELECT count(*) AS n FROM ordering_devices WHERE store_id = $1", [ids.a2])).n)).toBe(before + 1);
    });

    it("jawaban yang hilang: kunci yang sama memberi perangkat yang sama dengan token baru, selama token pertama belum dipakai", async () => {
      const token: string = (await login("manajer@a.test")).body.data.enrollToken;
      const key = randomUUID();
      const lost = await enroll(token, { storeId: ids.a2 }, { key });
      const again = await enroll(token, { storeId: ids.a2 }, { key });
      expect(again.status).toBe(200);
      expect(again.body.data.device.id).toBe(lost.body.data.device.id);
      expect(again.body.data.deviceToken).not.toBe(lost.body.data.deviceToken);
      // The token that never reached the app is dead; the new one works.
      expect((await call("POST", "auth/login", { device: lost.body.data.deviceToken, body: { email: "manajer@a.test", password: PASSWORD } })).status).toBe(401);
      expect((await call("GET", "me", { device: again.body.data.deviceToken, bearer: again.body.data.session.sessionToken })).status).toBe(200);
      // Once the app has used the device, the same key gives nothing.
      const third = await enroll(token, { storeId: ids.a2 }, { key });
      expect(third.status).toBe(401);
      // And a different key never does.
      expect((await enroll(token, { storeId: ids.a2 })).status).toBe(401);
      expect(await rows("SELECT 1 FROM ordering_devices WHERE store_id = $1 AND id = $2", [ids.a2, lost.body.data.device.id])).toHaveLength(1);
    });

    it("memeriksa izin dan cabang lagi saat memasang, dengan jawaban yang sama untuk cabang yang tidak ada", async () => {
      const token: string = (await login("scoped@a.test")).body.data.enrollToken;
      const outOfScope = await enroll(token, { storeId: ids.a2 });
      const otherMerchant = await enroll(token, { storeId: ids.b1 });
      const missing = await enroll(token, { storeId: randomUUID() });
      for (const r of [outOfScope, otherMerchant, missing]) expect(r.status).toBe(403);
      expect(outOfScope.body).toEqual(otherMerchant.body);
      expect(outOfScope.body).toEqual(missing.body);
      expect(await rows("SELECT 1 FROM ordering_devices WHERE store_id IN ($1, $2) AND created_at >= $3", [ids.b1, ids.a2, new Date()])).toHaveLength(0);
      // The token is still good for the store the account may use.
      expect((await enroll(token, { storeId: ids.a1 })).status).toBe(200);
    });

    it("izin yang dicabut sesudah masuk menutup pemasangan", async () => {
      const token: string = (await login("both@a.test")).body.data.enrollToken;
      await raw.query("DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'device.manage'", [roles["a:manajer"]]);
      try {
        const r = await enroll(token, { storeId: ids.a1 });
        expect(r.status).toBe(403);
        expect(r.body.error.details.reason).toBe("manager_required");
      } finally {
        await raw.query("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, 'device.manage')", [roles["a:manajer"]]);
      }
    });

    it("tidak memasang untuk akun yang dinonaktifkan sesudah masuk, atau sesudah token berlaku 10 menit", async () => {
      const token: string = (await login("leaver@a.test")).body.data.enrollToken;
      await raw.query("UPDATE users SET disabled_at = now() WHERE id = $1", [account.leaver.userId]);
      expect((await enroll(token, { storeId: ids.a1 })).status).toBe(401);

      const late: string = (await login("manajer@a.test")).body.data.enrollToken;
      const r = await enroll(late, { storeId: ids.a1 }, { now: new Date(T0.getTime() + ENROLL_TTL_MS + 1000) });
      expect(r.status).toBe(401);
      expect(r.body.error.message).toContain("Masuk lagi");
    });

    it("tidak menerima token perangkat atau sesi kasir sebagai token pemasangan", async () => {
      expect((await enroll(first.deviceToken, { storeId: ids.a1 })).status).toBe(401);
      expect((await enroll(first.session!.sessionToken, { storeId: ids.a1 })).status).toBe(401);
      expect((await call("POST", "enroll/device", { body: { storeId: ids.a1 } })).status).toBe(401);
    });

    it("memeriksa isi: cabang harus UUID, nama paling banyak 60 huruf, kunci permintaan wajib", async () => {
      const token: string = (await login("manajer@a.test")).body.data.enrollToken;
      expect((await enroll(token, { storeId: "bukan-uuid" })).status).toBe(400);
      expect((await enroll(token, { storeId: ids.a1, name: "x".repeat(61) })).body.error.details).toMatchObject({ field: "name" });
      const noKey = await handleCounterRequest(
        db,
        new Request("http://counter.test/api/counter/v1/enroll/device", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-forwarded-for": freshIp() },
          body: JSON.stringify({ storeId: ids.a1 }),
        }),
        ["enroll", "device"],
        { now: T0 },
      );
      expect(noKey.status).toBe(400);
      // Nothing was spent by the refusals.
      expect((await enroll(token, { storeId: ids.a1 })).status).toBe(200);
    });

    it("perangkat tanpa akses kasir bagi pemasangnya tidak mendapat sesi, dan Studio bisa mencabutnya seketika", async () => {
      const token: string = (await login("nocounter@a.test")).body.data.enrollToken;
      const r = await enroll(token, { storeId: ids.a2, name: "Tablet gudang" });
      expect(r.status).toBe(200);
      expect(r.body.data.session).toBeNull();
      // Studio disables the device: its token is refused on the next call, offline devices included.
      await raw.query("UPDATE ordering_devices SET status = 'disabled' WHERE id = $1", [r.body.data.device.id]);
      expect((await call("POST", "auth/login", { device: r.body.data.deviceToken, body: { email: "kasir@a.test", password: PASSWORD } })).status).toBe(401);
    });

    it("membatasi perangkat yang dipasang satu akun per jam", async () => {
      let refused = 0;
      let made = 0;
      for (let i = 0; i < 12; i++) {
        const token: string = (await login("capped@a.test")).body.data.enrollToken;
        const r = await enroll(token, { storeId: ids.a2 });
        if (r.status === 429) refused++;
        else if (r.status === 200) made++;
        else throw new Error(`unexpected ${r.status} ${JSON.stringify(r.body)}`);
      }
      expect(made).toBe(10);
      expect(refused).toBe(2);
      // An hour later the account may pair again.
      const token: string = (await login("capped@a.test", PASSWORD, { now: new Date(T0.getTime() + 61 * 60 * 1000) })).body.data.enrollToken;
      expect((await enroll(token, { storeId: ids.a1 }, { now: new Date(T0.getTime() + 61 * 60 * 1000) })).status).toBe(200);
    });

    it("membatasi jumlah perangkat satu cabang", async () => {
      const store = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S9', 'Cabang penuh') RETURNING id", [ids.a])).id;
      for (let n = 1; n <= MAX_DEVICES_PER_STORE; n++) {
        await raw.query("INSERT INTO ordering_devices (store_id, type, code, name, status) VALUES ($1, 'console', $2, $2, 'pending')", [store, `POS-${String(n).padStart(2, "0")}`]);
      }
      const token: string = (await login("manajer@a.test", PASSWORD, { now: new Date(T0.getTime() + 2 * 60 * 60 * 1000) })).body.data.enrollToken;
      const r = await enroll(token, { storeId: store }, { now: new Date(T0.getTime() + 2 * 60 * 60 * 1000) });
      expect(r.status).toBe(422);
      expect(r.body.error.details.reason).toBe("device_limit");
      // A disabled device frees its place.
      await raw.query("UPDATE ordering_devices SET status = 'disabled' WHERE store_id = $1 AND code = 'POS-01'", [store]);
      const again = await enroll(token, { storeId: store }, { now: new Date(T0.getTime() + 2 * 60 * 60 * 1000) });
      expect(again.status).toBe(200);
      expect(again.body.data.device.code).toBe("POS-21");
    });
  });

  describe("catatan audit", () => {
    it("mencatat siapa memasang apa, dan percobaan yang ditolak, tanpa kata sandi atau token", async () => {
      const enrolled = await rows<{ merchant_id: string; store_id: string; changed_by: string; changed_via: string; device_id: string; record_id: string; new_value: { event: string; code: string } }>(
        "SELECT merchant_id, store_id, changed_by, changed_via, device_id, record_id, new_value FROM settings_audit_log WHERE table_name = 'ordering_devices' AND new_value->>'event' = 'enrolled'",
      );
      expect(enrolled.length).toBeGreaterThanOrEqual(4);
      const mine = enrolled.find((r) => r.changed_by === account.manajer.membershipId && r.new_value.code === "POS-01" && r.store_id === ids.a1)!;
      expect(mine).toMatchObject({ merchant_id: ids.a, changed_via: "counter" });
      expect(mine.device_id).toBe(mine.record_id);

      const refused = await rows<{ merchant_id: string; changed_by: string; new_value: { reason: string } }>(
        "SELECT merchant_id, changed_by, new_value FROM settings_audit_log WHERE new_value->>'event' = 'enroll_refused'",
      );
      expect(refused.some((r) => r.changed_by === account.kasir.membershipId && r.merchant_id === ids.a && r.new_value.reason === "manager_required")).toBe(true);
      // The store scope refusal is there too.
      expect(refused.some((r) => r.changed_by === account.scoped.membershipId && r.new_value.reason === "store_not_allowed")).toBe(true);
      expect((await rows("SELECT 1 FROM settings_audit_log WHERE new_value->>'event' = 'token_reissued'")).length).toBe(1);

      // No secret anywhere the attempts are recorded.
      const tokens = (await rows<{ token_hash: string }>("SELECT token_hash FROM counter_enrollments WHERE token_hash IS NOT NULL")).map((r) => r.token_hash);
      expect(tokens.every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
      const text = JSON.stringify([
        await rows("SELECT * FROM settings_audit_log"),
        await rows("SELECT * FROM counter_enrollments"),
        await rows("SELECT * FROM login_attempts"),
        await rows("SELECT * FROM rate_events"),
      ]);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain("salah-salah-salah");
      // A device token is 43 base64url characters; none of the stored hashes is one in the clear.
      for (const device of await rows<{ device_token_hash: string }>("SELECT device_token_hash FROM ordering_devices WHERE device_token_hash IS NOT NULL")) {
        expect(device.device_token_hash).toMatch(/^[0-9a-f]{64}$/);
      }
    });
  });
});
