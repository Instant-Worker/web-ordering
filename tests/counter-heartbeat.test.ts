import { randomUUID } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/server/auth/password";
import { pairDevice, registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { DEVICE_ALIVE_SEC, LATE_TICKET_SEC, lateTickets, listConnectedDevices } from "@/server/counter/heartbeat";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

// The Counter routes use the shared rate limiter, which is marked server-only.
vi.mock("server-only", () => ({}));

/*
 * KSR-04: detak perangkat, status printer, tiket terlambat 10 menit, dan matriks izin.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const url = process.env.TEST_DATABASE_URL;
const PASSWORD = "kasir-heartbeat-2026";
const T0 = new Date("2026-11-08T10:00:00Z");
const after = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe.skipIf(!url)("Detak perangkat Servana Kasir (KSR-04)", () => {
  let raw: Client;
  let db: Kysely<DB>;
  const m = { a: "", b: "" };
  const store = { a: "", b: "" };
  const dev = { a: { id: "", token: "" }, a2: { id: "", token: "" }, b: { id: "", token: "" } };
  const session: Record<string, string> = {};
  const printer = { a: "", b: "" };

  const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await raw.query<T>(sql, params)).rows[0];

  const call = async (
    method: string,
    route: string,
    opts: { body?: unknown; device?: string | null; session?: string | null; now?: Date } = {},
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const device = opts.device === undefined ? dev.a.token : opts.device;
    const sess = opts.session === undefined ? session.kasir : opts.session;
    if (device) headers["x-device-token"] = device;
    if (sess) headers.authorization = `Bearer ${sess}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const response = await handleCounterRequest(
      db,
      new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
      route.split("/"),
      { now: opts.now ?? T0 },
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (await response.json()) as any };
  };

  const job = async (storeId: string, printerId: string, createdAt: Date, extra: { reprint?: boolean; status?: string; type?: string } = {}) =>
    (
      await one<{ id: string }>(
        `INSERT INTO print_jobs (store_id, printer_id, type, status, is_reprint, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [storeId, printerId, extra.type ?? "kitchen_ticket", extra.status ?? "queued", extra.reprint ?? false, createdAt],
      )
    ).id;

  const beat = (body: unknown, opts: Parameters<typeof call>[2] = {}) => call("POST", "devices/heartbeat", { body, ...opts });

  beforeAll(async () => {
    raw = new Client({ connectionString: url });
    await raw.connect();
    await raw.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(raw, path.join(process.cwd(), "db/migrations"));
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: url }) }) });

    m.a = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('A', 'a') RETURNING id")).id;
    m.b = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('B', 'b') RETURNING id")).id;
    store.a = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'A1') RETURNING id", [m.a])).id;
    store.b = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'B1') RETURNING id", [m.b])).id;
    for (const [key, merchant, storeId] of [["a", m.a, store.a], ["b", m.b, store.b]] as const) {
      printer[key] = (
        await one<{ id: string }>("INSERT INTO printers (store_id, name, role, driver, connection, address) VALUES ($1, 'Dapur', 'kitchen', 'escpos', 'lan', '10.0.0.2:9100') RETURNING id", [storeId])
      ).id;
      void merchant;
    }

    const hash = await hashPassword(PASSWORD);
    const roles: Record<string, string[]> = {
      kasir: ["counter.access", "order.create"],
      dapur: ["counter.access", "order.kitchen"],
      akses: ["counter.access"],
    };
    for (const [name, permissions] of Object.entries(roles)) {
      const role = await one<{ id: string }>("INSERT INTO roles (merchant_id, name) VALUES ($1, $2) RETURNING id", [m.a, name]);
      for (const code of permissions) await raw.query("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2)", [role.id, code]);
      const user = await one<{ id: string }>("INSERT INTO users (email, full_name, password_hash) VALUES ($1, $2, $3) RETURNING id", [`${name}@a.test`, name, hash]);
      await raw.query("INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES ($1, $2, $3, 'active')", [user.id, m.a, role.id]);
    }

    const pair = async (merchantId: string, storeId: string, code: string) => {
      const registered = await registerCounterDevice(db, { merchantId, storeId, code, name: code }, T0);
      const paired = await pairDevice(db, { pairingCode: registered.pairingCode, appVersion: "1.0.0" }, T0);
      return { id: registered.deviceId, token: paired.deviceToken };
    };
    dev.a = await pair(m.a, store.a, "POS-01");
    dev.a2 = await pair(m.a, store.a, "POS-02");
    dev.b = await pair(m.b, store.b, "POS-01");

    for (const name of Object.keys(roles)) {
      const r = await call("POST", "auth/login", { body: { email: `${name}@a.test`, password: PASSWORD }, session: null });
      expect(r.status).toBe(200);
      session[name] = r.body.data.sessionToken;
    }
  });

  afterAll(async () => {
    await db?.destroy();
    await raw?.end();
  });

  describe("detak", () => {
    it("menyimpan keadaan perangkat dan printernya, lalu menjawab dengan jadwal dan tiket terlambat", async () => {
      const r = await beat({ sentAt: T0.toISOString(), appVersion: "1.2.0", printers: [{ name: "Bawaan", state: "paper_out", detail: "Kertas habis" }] });
      expect(r.status).toBe(200);
      expect(r.body.data).toMatchObject({ intervalSeconds: 30, aliveSeconds: DEVICE_ALIVE_SEC, lateTickets: { count: 0, jobIds: [] } });
      const row = await one<{ heartbeat_at: Date; app_version: string; printer_status: unknown }>("SELECT heartbeat_at, app_version, printer_status FROM ordering_devices WHERE id = $1", [dev.a.id]);
      expect(row.heartbeat_at.getTime()).toBe(T0.getTime());
      expect(row.app_version).toBe("1.2.0");
      expect(row.printer_status).toEqual([{ name: "Bawaan", state: "paper_out", detail: "Kertas habis" }]);
    });

    it("idempoten: laporan yang sama dua kali memberi keadaan yang sama, dan laporan lama tidak menimpa yang baru", async () => {
      const newer = { sentAt: after(60).toISOString(), printers: [{ name: "Bawaan", state: "ok" }] };
      expect((await beat(newer, { now: after(60) })).status).toBe(200);
      expect((await beat(newer, { now: after(61) })).status).toBe(200);
      // Kirim ulang yang tiba telat membawa keadaan lama.
      await beat({ sentAt: after(30).toISOString(), printers: [{ name: "Bawaan", state: "offline" }] }, { now: after(62) });
      const row = await one<{ printer_status: { state: string }[] }>("SELECT printer_status FROM ordering_devices WHERE id = $1", [dev.a.id]);
      expect(row.printer_status).toEqual([{ name: "Bawaan", state: "ok", detail: null }]);
    });

    it("jam perangkat jauh di depan tidak membekukan laporan berikutnya", async () => {
      await beat({ sentAt: "2099-01-01T00:00:00Z" }, { now: after(100) });
      await beat({ sentAt: after(130).toISOString(), printers: [{ name: "Bawaan", state: "error" }] }, { now: after(130) });
      const row = await one<{ printer_status: { state: string }[] }>("SELECT printer_status FROM ordering_devices WHERE id = $1", [dev.a.id]);
      expect(row.printer_status[0].state).toBe("error");
    });

    it("hanya mengubah baris perangkat pemanggil", async () => {
      const other = await one<{ heartbeat_at: Date | null; printer_status: unknown }>("SELECT heartbeat_at, printer_status FROM ordering_devices WHERE id = ANY($1)", [[dev.a2.id, dev.b.id]]);
      expect(other).toEqual({ heartbeat_at: null, printer_status: null });
    });

    it.each([
      ["status printer tak dikenal", { sentAt: T0.toISOString(), printers: [{ name: "X", state: "meledak" }] }],
      ["nama printer kosong", { sentAt: T0.toISOString(), printers: [{ name: "", state: "ok" }] }],
      ["lebih dari 8 printer", { sentAt: T0.toISOString(), printers: Array.from({ length: 9 }, () => ({ name: "P", state: "ok" })) }],
      ["tanpa sentAt", { printers: [] }],
      ["sentAt bukan tanggal", { sentAt: "kemarin" }],
      ["versi aplikasi terlalu panjang", { sentAt: T0.toISOString(), appVersion: "x".repeat(41) }],
    ])("menolak %s", async (_label, body) => {
      const r = await beat(body);
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("invalid_input");
    });
  });

  describe("matriks izin", () => {
    it("tanpa token perangkat atau tanpa sesi kasir ditolak", async () => {
      expect((await beat({ sentAt: T0.toISOString() }, { device: null })).status).toBe(401);
      expect((await beat({ sentAt: T0.toISOString() }, { session: null })).status).toBe(401);
      expect((await call("GET", "print-jobs/late", { device: null })).status).toBe(401);
      expect((await call("GET", "print-jobs/late", { session: null })).status).toBe(401);
    });

    it("token perangkat cabang lain tidak dipakai dengan sesi kasir toko ini", async () => {
      const r = await beat({ sentAt: T0.toISOString() }, { device: dev.b.token });
      expect(r.status).toBe(401);
    });

    it.each(["kasir", "dapur", "akses"])("%s boleh mengirim detak dan melihat tiket terlambat", async (who) => {
      expect((await beat({ sentAt: after(200).toISOString() }, { session: session[who], now: after(200) })).status).toBe(200);
      expect((await call("GET", "print-jobs/late", { session: session[who] })).status).toBe(200);
    });
  });

  describe("tiket terlambat", () => {
    it("memakai batas tepat 10 menit, hanya tiket dapur pertama yang belum tercetak, dan hanya di cabang sendiri", async () => {
      const edge = after(0);
      const now = new Date(edge.getTime() + LATE_TICKET_SEC * 1000);
      const late = await job(store.a, printer.a, edge);
      const lateFailed = await job(store.a, printer.a, after(-1), { status: "failed" });
      await job(store.a, printer.a, after(2)); // belum 10 menit
      await job(store.a, printer.a, edge, { reprint: true }); // cetak ulang diminta orang
      await job(store.a, printer.a, edge, { status: "printed" });
      await job(store.a, printer.a, edge, { type: "receipt" });
      await job(store.b, printer.b, edge); // cabang lain
      const result = await lateTickets(db, store.a, now);
      expect(result.jobIds).toEqual([lateFailed, late]);
      expect(result.count).toBe(2);
      expect(result.oldestCreatedAt?.getTime()).toBe(edge.getTime() - 1000);
      expect((await lateTickets(db, store.a, new Date(now.getTime() - 500))).jobIds).toEqual([lateFailed]);
      expect((await lateTickets(db, store.a, new Date(now.getTime() - 3000))).jobIds).toEqual([]);
      const http = await call("GET", "print-jobs/late", { now });
      expect(http.body.data.count).toBe(2);
    });

    it("antrean menandai tiket terlambat", async () => {
      const id = await job(store.a, printer.a, after(0));
      const r = await call("GET", "print-jobs", { now: after(LATE_TICKET_SEC + 5) });
      const found = r.body.data.find((j: { id: string }) => j.id === id);
      expect(found.late).toBe(true);
      const fresh = await call("GET", "print-jobs", { now: after(30) });
      expect(fresh.body.data.find((j: { id: string }) => j.id === id).late).toBe(false);
    });

    it("tidak dicetak otomatis: klaim manual:false ditolak dengan alasan late, dan tiket tetap menunggu", async () => {
      const id = await job(store.a, printer.a, after(0));
      const r = await call("POST", `print-jobs/${id}/claim`, { body: { manual: false }, now: after(LATE_TICKET_SEC + 60) });
      expect(r.status).toBe(200);
      expect(r.body.data).toMatchObject({ claimed: false, reason: "late" });
      expect((await one<{ status: string }>("SELECT status FROM print_jobs WHERE id = $1", [id])).status).toBe("queued");
    });

    it("aplikasi lama tanpa field manual tetap bisa mengklaim tiket terlambat seperti sebelumnya", async () => {
      const id = await job(store.a, printer.a, after(0));
      const r = await call("POST", `print-jobs/${id}/claim`, { body: {}, now: after(LATE_TICKET_SEC + 60) });
      expect(r.body.data.claimed).toBe(true);
    });

    it("tiket yang belum terlambat tetap diklaim seperti biasa", async () => {
      const id = await job(store.a, printer.a, after(0));
      const r = await call("POST", `print-jobs/${id}/claim`, { body: {}, now: after(60) });
      expect(r.body.data.claimed).toBe(true);
    });

    it("cetak ulang tidak pernah dianggap terlambat", async () => {
      const id = await job(store.a, printer.a, after(0), { reprint: true });
      const r = await call("POST", `print-jobs/${id}/claim`, { body: {}, now: after(LATE_TICKET_SEC * 3) });
      expect(r.body.data.claimed).toBe(true);
    });

    it("staf boleh mencetak yang terlambat dengan manual: kasir dan dapur ya, akun hanya-akses tidak", async () => {
      const now = after(LATE_TICKET_SEC + 60);
      const denied = await job(store.a, printer.a, after(0));
      const refused = await call("POST", `print-jobs/${denied}/claim`, { body: { manual: true }, session: session.akses, now });
      expect(refused.status).toBe(403);
      expect((await one<{ status: string }>("SELECT status FROM print_jobs WHERE id = $1", [denied])).status).toBe("queued");

      for (const who of ["kasir", "dapur"]) {
        const id = await job(store.a, printer.a, after(0));
        const r = await call("POST", `print-jobs/${id}/claim`, { body: { manual: true }, session: session[who], now });
        expect(r.status, who).toBe(200);
        expect(r.body.data.claimed, who).toBe(true);
      }
    });

    it("menolak manual yang bukan boolean", async () => {
      const id = await job(store.a, printer.a, after(0));
      const r = await call("POST", `print-jobs/${id}/claim`, { body: { manual: "ya" } });
      expect(r.status).toBe(400);
    });

    it("tidak bisa mengklaim tiket cabang lain, dengan atau tanpa manual", async () => {
      const id = await job(store.b, printer.b, after(0));
      const r = await call("POST", `print-jobs/${id}/claim`, { body: { manual: true }, now: after(LATE_TICKET_SEC + 60) });
      expect(r.status).toBe(404);
    });
  });

  describe("Studio: perangkat terhubung", () => {
    it("terhubung bila detak kurang dari 90 detik, dan hanya menghitung printer perangkat yang terhubung", async () => {
      await raw.query("UPDATE ordering_devices SET heartbeat_at = NULL, printer_status = NULL WHERE store_id IN ($1, $2)", [store.a, store.b]);
      const now = after(1000);
      await beat({ sentAt: now.toISOString(), printers: [{ name: "Bawaan", state: "ok" }, { name: "LAN", state: "offline" }] }, { now });
      await beat({ sentAt: after(1000 - DEVICE_ALIVE_SEC - 1).toISOString(), printers: [{ name: "Bawaan", state: "ok" }] }, { device: dev.a2.token, now: after(1000 - DEVICE_ALIVE_SEC - 1) });
      const r = await listConnectedDevices(db, m.a, store.a, now);
      expect(r.devices.map((d) => [d.code, d.connected])).toEqual([["POS-01", true], ["POS-02", false]]);
      expect(r).toMatchObject({ connectedDevices: 1, readyPrinters: 1, problemPrinters: 1 });
      // Tepat 90 detik sudah tidak terhubung.
      expect((await listConnectedDevices(db, m.a, store.a, after(1000 + DEVICE_ALIVE_SEC))).connectedDevices).toBe(0);
    });

    it("tidak menampilkan perangkat merchant atau cabang lain", async () => {
      expect((await listConnectedDevices(db, m.b, store.a, after(1000))).devices).toEqual([]);
      expect((await listConnectedDevices(db, m.a, store.b, after(1000))).devices).toEqual([]);
    });
  });
});
