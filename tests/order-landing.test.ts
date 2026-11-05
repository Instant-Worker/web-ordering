import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { backLink } from "@/lib/ordering/back-link";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { pickLanding, loadGuestLayout, toOrderUiVersion } = await import("@/server/order/landing");
const { entryLanding, loadOrderPage } = await import("@/server/order/menu");

describe("where a guest link lands", () => {
  const table = { kind: "table", qrToken: "table-7" } as const;
  const takeaway = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
  const chosen = { kind: "chosen", storeCode: "TBT" } as const;
  const plain = { kind: "none" } as const;

  it("opens the menu by default, as every link did before", () => {
    for (const request of [table, takeaway, chosen, plain]) {
      expect(pickLanding({ request, viaPicker: false, landing: "menu" })).toBe("menu");
    }
  });

  it("opens the welcome page for merchant and store links when the store asks for it", () => {
    expect(pickLanding({ request: plain, viaPicker: false, landing: "welcome" })).toBe("welcome");
    expect(pickLanding({ request: chosen, viaPicker: false, landing: "welcome" })).toBe("welcome");
    expect(pickLanding({ request: takeaway, viaPicker: false, landing: "welcome" })).toBe("welcome");
  });

  it("always sends a table QR, and a store just picked in the picker, straight to the menu", () => {
    expect(pickLanding({ request: table, viaPicker: false, landing: "welcome" })).toBe("menu");
    expect(pickLanding({ request: chosen, viaPicker: true, landing: "welcome" })).toBe("menu");
  });
});

describe("which guest UI a merchant runs", () => {
  it("is classic unless the stored value is exactly v2", () => {
    expect(toOrderUiVersion("v2")).toBe("v2");
    for (const value of ["classic", "V2", "v3", "", null, undefined, 2]) expect(toOrderUiVersion(value)).toBe("classic");
  });
});

describe("the Back URL on the guest page", () => {
  it("shows the host and drops anything that is not a safe https link", () => {
    expect(backLink("https://www.nostro.co.id/menu")).toEqual({ href: "https://www.nostro.co.id/menu", host: "nostro.co.id" });
    expect(backLink(null)).toBeNull();
    expect(backLink("http://nostro.co.id")).toBeNull();
    expect(backLink("javascript:alert(1)")).toBeNull();
    expect(backLink(`https://nostro.co.id/${"a".repeat(300)}`)).toBeNull();
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("guest page layout against PostgreSQL", () => {
  let db: Kysely<DB>;
  let nostro: string;
  let lain: string;
  let tebet: string;
  let bintaro: string;
  let lainStore: string;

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
        { name: "Nostro Cafe", slug: "nostro" },
        { name: "Warung Lain", slug: "warung-lain" },
      ])
      .returning("id")
      .execute();
    [nostro, lain] = [a.id, b.id];
    await db
      .insertInto("merchant_settings")
      .values([
        { merchant_id: nostro, guest_landing: "welcome", back_url: "https://nostro.co.id", order_ui_version: "v2" },
        { merchant_id: lain, back_url: "https://warunglain.id" },
      ])
      .execute();
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: nostro, code: "TBT", name: "Nostro Tebet" },
        { merchant_id: nostro, code: "BTR", name: "Cafe Indy Bintaro" },
        // Same code at another merchant: never mixed up with Nostro's.
        { merchant_id: lain, code: "TBT", name: "Warung Lain Tebet" },
      ])
      .returning("id")
      .execute();
    [tebet, bintaro, lainStore] = stores.map((store) => store.id);
    await db
      .insertInto("store_channels")
      .values([
        { store_id: tebet, channel: "dine_in", dine_in_mode: "table_qr" },
        { store_id: tebet, channel: "takeaway" },
        { store_id: bintaro, channel: "takeaway" },
        { store_id: lainStore, channel: "takeaway" },
      ])
      .execute();
    await db.insertInto("dining_tables").values({ store_id: tebet, code: "7", qr_token: "nostro-meja-7" }).execute();
    // Bintaro opens on the menu and links back to its own page.
    await db.insertInto("store_settings").values({ store_id: bintaro, guest_landing: "menu", back_url: "https://nostro.co.id/bintaro" }).execute();
    // The other merchant's store has its own values, so reading it for Nostro would show.
    await db.insertInto("store_settings").values({ store_id: lainStore, guest_landing: "menu", back_url: "https://warunglain.id/toko" }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("reads the store's own value over the merchant's, and the merchant's before a store is picked", async () => {
    expect(await loadGuestLayout(db, nostro, tebet)).toEqual({ landing: "welcome", backUrl: "https://nostro.co.id/", uiVersion: "v2" });
    expect(await loadGuestLayout(db, nostro, bintaro)).toEqual({ landing: "menu", backUrl: "https://nostro.co.id/bintaro", uiVersion: "v2" });
    expect(await loadGuestLayout(db, nostro, null)).toEqual({ landing: "welcome", backUrl: "https://nostro.co.id/", uiVersion: "v2" });
  });

  it("never reads another merchant's store or settings", async () => {
    // Nostro asking for the other merchant's store gets its own defaults, not that store's "menu" and link.
    expect(await loadGuestLayout(db, nostro, lainStore)).toEqual({ landing: "welcome", backUrl: "https://nostro.co.id/", uiVersion: "v2" });
    expect(await loadGuestLayout(db, lain, bintaro)).toEqual({ landing: "menu", backUrl: "https://warunglain.id/", uiVersion: "classic" });
    expect(await loadGuestLayout(db, lain, lainStore)).toEqual({ landing: "menu", backUrl: "https://warunglain.id/toko", uiVersion: "classic" });
  });

  it("defaults to classic, runs v2 only when set, and reads only the asked merchant's value", async () => {
    // Nostro was set to v2 above; Warung Lain never was, so it keeps the column default.
    expect((await loadGuestLayout(db, nostro, tebet)).uiVersion).toBe("v2");
    expect((await loadGuestLayout(db, lain, lainStore)).uiVersion).toBe("classic");
    expect((await loadGuestLayout(db, nostro, lainStore)).uiVersion).toBe("v2");
    expect((await loadGuestLayout(db, lain, tebet)).uiVersion).toBe("classic");
    // Every store link of one merchant shares one UI, and so does the brand link before a store is picked.
    expect((await loadOrderPage(db, "nostro", { kind: "chosen", storeCode: "TBT" }))?.uiVersion).toBe("v2");
    expect((await loadOrderPage(db, "nostro", { kind: "chosen", storeCode: "BTR" }))?.uiVersion).toBe("v2");
    expect((await loadOrderPage(db, "nostro", { kind: "none" }))?.uiVersion).toBe("v2");
    expect((await loadOrderPage(db, "warung-lain", { kind: "none" }))?.uiVersion).toBe("classic");
    // The database refuses any other value.
    await expect(
      db.updateTable("merchant_settings").set({ order_ui_version: "v3" }).where("merchant_id", "=", lain).execute(),
    ).rejects.toThrow(/order_ui_version_check/);
  });

  it("decides each link of a merchant from the store it opens", async () => {
    expect(await entryLanding(db, "nostro", { kind: "none" }, false)).toBe("welcome");
    expect(await entryLanding(db, "nostro", { kind: "chosen", storeCode: "TBT" }, false)).toBe("welcome");
    expect(await entryLanding(db, "nostro", { kind: "store", storeCode: "TBT", channel: "takeaway" }, false)).toBe("welcome");
    expect(await entryLanding(db, "nostro", { kind: "chosen", storeCode: "BTR" }, false)).toBe("menu");
    expect(await entryLanding(db, "nostro", { kind: "chosen", storeCode: "TBT" }, true)).toBe("menu");
    expect(await entryLanding(db, "nostro", { kind: "table", qrToken: "nostro-meja-7" }, false)).toBe("menu");
    expect(await entryLanding(db, "warung-lain", { kind: "chosen", storeCode: "TBT" }, false)).toBe("menu");
    expect(await entryLanding(db, "tidak-ada", { kind: "none" }, false)).toBe("menu");
  });

  it("hands the guest pages the landing and a Back URL that is safe to link", async () => {
    const page = await loadOrderPage(db, "nostro", { kind: "chosen", storeCode: "BTR" });
    expect(page?.landing).toBe("menu");
    expect(page?.tenant.backUrl).toBe("https://nostro.co.id/bintaro");
    const brandLink = await loadOrderPage(db, "nostro", { kind: "none" });
    expect(brandLink).toMatchObject({ needsStoreChoice: true, landing: "welcome", tenant: { backUrl: "https://nostro.co.id/" } });
    const tableLink = await loadOrderPage(db, "nostro", { kind: "table", qrToken: "nostro-meja-7" });
    expect(tableLink?.landing).toBe("menu");
    // The database refuses a host-less address outright.
    await expect(
      db.updateTable("store_settings").set({ back_url: "https://localhost" }).where("store_id", "=", lainStore).execute(),
    ).rejects.toThrow(/store_settings_back_url_check/);
    // What a pattern cannot judge (a port out of range) can still be written by hand, and still never
    // reaches a guest as a link.
    await db.updateTable("store_settings").set({ back_url: "https://warunglain.id:99999/" }).where("store_id", "=", lainStore).execute();
    expect((await loadOrderPage(db, "warung-lain", { kind: "none" }))?.tenant.backUrl).toBeNull();
  });
});
