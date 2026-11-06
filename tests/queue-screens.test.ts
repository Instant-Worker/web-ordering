import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const screens = await import("@/server/order/queue-screens");
const config = await import("@/server/stores/config");
const { hashSessionToken } = await import("@/server/auth/tokens");
const { QueueScreenError, QUEUE_SCREENS_MAX } = screens;

describe("queue screen link", () => {
  it("puts the token in the query, and the slug and store code in the path", () => {
    expect(screens.queueScreenPath("nostro-cafe", "TBT", "abc")).toBe("/order/nostro-cafe/antrean/TBT?k=abc");
  });
  it("builds the full link on ORDER_BASE_URL, not on the request host, with or without a trailing slash", async () => {
    const { resolveOrderBaseUrl } = await import("@/server/stores/qr");
    const env = { ORDER_BASE_URL: "https://pesan.nostro.id/", NODE_ENV: "production" };
    const base = resolveOrderBaseUrl(env, "https://studio.servana.id")!;
    expect(screens.queueScreenUrl(base, "nostro-cafe", "TBT", "abc")).toBe("https://pesan.nostro.id/order/nostro-cafe/antrean/TBT?k=abc");
    expect(screens.queueScreenUrl("https://pesan.nostro.id", "nostro-cafe", "TBT", "abc")).toBe("https://pesan.nostro.id/order/nostro-cafe/antrean/TBT?k=abc");
    // Production without ORDER_BASE_URL has no address: the action refuses instead of using the Studio host.
    expect(resolveOrderBaseUrl({ NODE_ENV: "production" }, "https://studio.servana.id")).toBeNull();
  });
  it("cleans a screen's name and refuses an empty or long one", () => {
    expect(screens.parseScreenName("  Layar   kasir ")).toBe("Layar kasir");
    expect(() => screens.parseScreenName("  ")).toThrow(QueueScreenError);
    expect(() => screens.parseScreenName("x".repeat(61))).toThrow(QueueScreenError);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("queue screen tokens against PostgreSQL (ORD2-13c)", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;
  let lain: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Nostro Tebet"));
    kemang = await config.createStore(db, owner, store("KMG", "Nostro Kemang"));
    lain = await config.createStore(db, other, store("LN1", "Kopi Lain"));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const open = (slug: string, code: string, token: string | null | undefined) => screens.authenticateQueueScreen(db, slug, code, token);

  it("pairs a screen: the token opens its own store, and only its hash is stored", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: tebet, name: "Layar kasir" });
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(made.storeCode).toBe("TBT");
    const rows = await db.selectFrom("queue_display_screens").selectAll().where("id", "=", made.id).execute();
    expect(rows[0].token_hash).toBe(hashSessionToken(made.token));
    expect(JSON.stringify(rows)).not.toContain(made.token);
    expect(await open("nostro-cafe", "TBT", made.token)).toMatchObject({ merchant_id: owner.merchantId, store_id: tebet });
  });

  it("refuses a wrong, empty, malformed or missing token, and tells them all apart from an unknown store by nothing", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: tebet, name: "Layar 2" });
    const wrong = made.token.slice(0, -1) + (made.token.endsWith("A") ? "B" : "A");
    for (const token of [wrong, "", "short", undefined, null, `${made.token}x`]) expect(await open("nostro-cafe", "TBT", token), String(token)).toBeNull();
    expect(await open("nostro-cafe", "NOPE", made.token)).toBeNull();
    expect(await open("tidak-ada", "TBT", made.token)).toBeNull();
  });

  it("keeps stores and merchants apart: a token opens nothing but its own store", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: kemang, name: "Layar Kemang" });
    expect(await open("nostro-cafe", "KMG", made.token)).toMatchObject({ store_id: kemang });
    expect(await open("nostro-cafe", "TBT", made.token)).toBeNull();
    expect(await open("kopi-lain", "LN1", made.token)).toBeNull();
    expect(await open("kopi-lain", "KMG", made.token)).toBeNull();
    const foreign = await screens.createQueueScreen(db, other, { storeId: lain, name: "Layar lain" });
    expect(await open("nostro-cafe", "TBT", foreign.token)).toBeNull();
    // Another merchant cannot pair a screen to this merchant's store, nor re-key or revoke this merchant's screen.
    await expect(screens.createQueueScreen(db, other, { storeId: tebet, name: "Curang" })).rejects.toThrow(QueueScreenError);
    await expect(screens.rotateQueueScreen(db, other, made.id)).rejects.toThrow(QueueScreenError);
    await expect(screens.revokeQueueScreen(db, other, made.id)).rejects.toThrow(QueueScreenError);
    expect(await open("nostro-cafe", "KMG", made.token)).not.toBeNull();
  });

  it("rotating gives a new token and stops the old one at once", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: kemang, name: "Layar putar" });
    const rotated = await screens.rotateQueueScreen(db, owner, made.id);
    expect(rotated.id).toBe(made.id);
    expect(rotated.token).not.toBe(made.token);
    expect(await open("nostro-cafe", "KMG", made.token)).toBeNull();
    expect(await open("nostro-cafe", "KMG", rotated.token)).not.toBeNull();
  });

  it("revoking stops the screen for good and frees its place", async () => {
    const made = await screens.createQueueScreen(db, other, { storeId: lain, name: "Layar cabut" });
    await screens.revokeQueueScreen(db, other, made.id);
    expect(await open("kopi-lain", "LN1", made.token)).toBeNull();
    await expect(screens.rotateQueueScreen(db, other, made.id)).rejects.toThrow(QueueScreenError);
    expect((await screens.listQueueScreens(db, other.merchantId, lain)).map((s) => s.id)).not.toContain(made.id);
  });

  it("allows five screens per store and lists only this store's own", async () => {
    const count = async () => (await screens.listQueueScreens(db, other.merchantId, lain)).length;
    while ((await count()) < QUEUE_SCREENS_MAX) await screens.createQueueScreen(db, other, { storeId: lain, name: `Layar ${await count()}` });
    await expect(screens.createQueueScreen(db, other, { storeId: lain, name: "Keenam" })).rejects.toThrow(/paling banyak 5/);
    expect(await screens.listQueueScreens(db, owner.merchantId, lain)).toEqual([]);
  });

  it("shuts a store's screens out when the store or merchant is not live", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: tebet, name: "Layar tutup" });
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", tebet).execute();
    expect(await open("nostro-cafe", "TBT", made.token)).toBeNull();
    await db.updateTable("stores").set({ is_active: true }).where("id", "=", tebet).execute();
    expect(await open("nostro-cafe", "TBT", made.token)).not.toBeNull();
  });

  it("answers with the rate limits: a wrong token counts against the address, a right one does not", async () => {
    const made = await screens.createQueueScreen(db, owner, { storeId: tebet, name: "Layar batas" });
    expect(await screens.openQueueScreen(db, "203.0.113.9", "nostro-cafe", "TBT", made.token)).toMatchObject({ status: "ok" });
    for (let i = 0; i < 60; i++) expect((await screens.openQueueScreen(db, "203.0.113.9", "nostro-cafe", "TBT", "x")).status).toBe("denied");
    // The address is now held, even for the right token.
    expect((await screens.openQueueScreen(db, "203.0.113.9", "nostro-cafe", "TBT", made.token)).status).toBe("limited");
    expect((await screens.openQueueScreen(db, "203.0.113.10", "nostro-cafe", "TBT", made.token)).status).toBe("ok");
  });
});
