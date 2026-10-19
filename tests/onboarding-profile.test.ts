import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { guestLinkChannels, resolveEntry } from "@/server/order/menu";
import { listGuestStores } from "@/server/order/stores";
import {
  ProfileError,
  channelStateFor,
  getBusinessProfile,
  hideSetupCardAs,
  setupCardHiddenAt,
  menuViewFor,
  parseBusinessProfile,
  saveBusinessProfile,
} from "@/server/onboarding/profile";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const answers = (patch: Partial<Record<string, unknown>> = {}) => ({
  businessType: "cafe",
  storeBand: "2-5",
  guestChannels: ["table_qr", "takeaway"],
  firstStoreName: "  Bogor   Pajajaran ",
  ...patch,
});

describe("parsing 'Ceritakan usaha'", () => {
  it("keeps known answers in a fixed order and tidies the store name", () => {
    expect(parseBusinessProfile(answers({ guestChannels: ["takeaway", "table_qr", "takeaway"] }))).toEqual({
      businessType: "cafe",
      storeBand: "2-5",
      guestChannels: ["table_qr", "takeaway"],
      noTakeaway: false,
      firstStoreName: "Bogor Pajajaran",
    });
  });

  it("reads 'Toko ini tidak melayani bawa pulang sama sekali', which cannot go with Bawa pulang", () => {
    expect(parseBusinessProfile(answers({ guestChannels: ["table_qr"], noTakeaway: "on" })).noTakeaway).toBe(true);
    expect(parseBusinessProfile(answers({ guestChannels: ["counter_only"], noTakeaway: true })).noTakeaway).toBe(true);
    expect(() => parseBusinessProfile(answers({ guestChannels: ["takeaway"], noTakeaway: "on" }))).toThrow(/tidak melayani bawa pulang/);
  });

  it.each([
    [{ businessType: "bar" }, /jenis usaha/],
    [{ storeBand: "100" }, /jumlah cabang/],
    [{ guestChannels: [] }, /minimal satu/],
    [{ guestChannels: ["drone"] }, /tidak dikenal/],
    [{ guestChannels: ["counter_only", "table_qr"] }, /kasir saja/],
    [{ firstStoreName: "   " }, /nama cabang/],
    [{ firstStoreName: "a".repeat(121) }, /maksimal 120/],
  ])("refuses %j", (patch, message) => {
    expect(() => parseBusinessProfile(answers(patch))).toThrow(ProfileError);
    expect(() => parseBusinessProfile(answers(patch))).toThrow(message);
  });

  // The answer decides what GUESTS can order; Counter keeps both channels unless the owner says the store
  // does no takeaway at all (PM decision on #355, after review 5566300215 of #206). The guest link is read
  // through the rule the guest page uses. Dine in by table QR is reached from the table's QR only.
  const on = (guestOrdering: boolean) => ({ isEnabled: true, guestOrdering });
  it.each([
    [["table_qr"], false, { dineIn: { ...on(true), dineInMode: "table_qr" }, takeaway: on(false) }, []],
    [["takeaway"], false, { dineIn: { ...on(false), dineInMode: "counter" }, takeaway: on(true) }, ["takeaway"]],
    [["table_qr", "takeaway"], false, { dineIn: { ...on(true), dineInMode: "table_qr" }, takeaway: on(true) }, ["takeaway"]],
    // Guests read the menu only (web_ordering_mode view_only); both stay as they were for when ordering opens.
    [["counter_only"], false, { dineIn: { ...on(true), dineInMode: "counter" }, takeaway: on(true) }, ["dine_in", "takeaway"]],
    // Only the explicit answer switches takeaway off for the whole store, Counter included.
    [["table_qr"], true, { dineIn: { ...on(true), dineInMode: "table_qr" }, takeaway: { isEnabled: false, guestOrdering: false } }, []],
    [["counter_only"], true, { dineIn: { ...on(true), dineInMode: "counter" }, takeaway: { isEnabled: false, guestOrdering: false } }, ["dine_in"]],
  ])("answer %j (no takeaway at all: %s) keeps Counter's channels and sets what guests order", (guestChannels, noTakeaway, state, link) => {
    expect(channelStateFor({ guestChannels: guestChannels as never, noTakeaway })).toEqual(state);
    const rows = [
      { channel: "dine_in", dine_in_mode: state.dineIn.dineInMode, ...state.dineIn },
      { channel: "takeaway", dine_in_mode: null, ...state.takeaway },
    ].filter((row) => row.isEnabled && row.guestOrdering);
    expect(guestLinkChannels(rows)).toEqual(link);
  });

  it("opens the menu editor as a table above 5 stores", () => {
    expect(["1", "2-5", "6-20", "21+"].map((band) => menuViewFor(band as never))).toEqual(["cards", "cards", "table", "table"]);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("saving 'Ceritakan usaha' against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let otherId: string;
  let membershipId: string;
  let limitedId: string;

  const storeRow = (id: string) =>
    db
      .selectFrom("stores as s")
      .innerJoin("store_channels as sc", (j) => j.onRef("sc.store_id", "=", "s.id").on("sc.channel", "=", "dine_in"))
      .select(["s.name", "s.code", "sc.dine_in_mode"])
      .where("s.merchant_id", "=", id)
      .executeTakeFirstOrThrow();
  /** Per channel: [on at the store (Counter), guests may order it]. */
  const channelsOn = async (id: string) =>
    Object.fromEntries(
      (
        await db
          .selectFrom("store_channels as sc")
          .innerJoin("stores as s", "s.id", "sc.store_id")
          .select(["sc.channel", "sc.is_enabled", "sc.guest_ordering"])
          .where("s.merchant_id", "=", id)
          .where("sc.channel", "in", ["dine_in", "takeaway"])
          .execute()
      ).map((row) => [row.channel, [row.is_enabled, row.guest_ordering]]),
    );
  const BOTH = { dine_in: [true, true], takeaway: [true, true] };
  const linkModes = async (id: string) => (await resolveEntry(db, id, { kind: "none" }))?.channels;
  /** The takeaway QR/link Studio hands out: it opens takeaway only while guests may order it. */
  const takeawayLink = async (id: string) => {
    const store = await db.selectFrom("stores").select("code").where("merchant_id", "=", id).executeTakeFirstOrThrow();
    return (await resolveEntry(db, id, { kind: "store", storeCode: store.code, channel: "takeaway" }))?.channels;
  };
  const mode = async (id: string) =>
    (await db.selectFrom("merchant_settings").select("web_ordering_mode").where("merchant_id", "=", id).executeTakeFirstOrThrow()).web_ordering_mode;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const signup = async (email: string, businessName: string) => {
      const result = await createMerchantAccount(db, { businessName, fullName: "Sari", email, password: "password-sari-1" });
      if (!result.ok) throw new Error("sign-up failed");
      return result.merchantId;
    };
    merchantId = await signup("sari@ayam.test", "Ayam Krispi Sari");
    otherId = await signup("lain@kopi.test", "Kopi Lain");
    membershipId = (await db.selectFrom("memberships").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).id;
    // A store manager of this merchant, for the reach checks; made here so each case stands alone (review 5566590589).
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "kasir@ayam.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Owner").executeTakeFirstOrThrow();
    const limited = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ membership_id: limited.id, merchant_id: merchantId, store_id: store.id }).execute();
    limitedId = limited.id;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("renames the first store, keeps the answers and changes only this merchant", async () => {
    expect(await getBusinessProfile(db, merchantId)).toBeNull();
    expect((await storeRow(merchantId)).name).toBe("Ayam Krispi Sari");
    const now = new Date("2026-10-17T03:00:00Z");
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ storeBand: "6-20" })), now);

    expect(await storeRow(merchantId)).toEqual({ name: "Bogor Pajajaran", code: "UTAMA", dine_in_mode: "table_qr" });
    expect(await getBusinessProfile(db, merchantId)).toEqual({
      businessType: "cafe",
      storeBand: "6-20",
      guestChannels: ["table_qr", "takeaway"],
      noTakeaway: false,
      menuView: "table",
      answeredAt: now.toISOString(),
    });
    expect(await mode(merchantId)).toBe("order");
    expect(await channelsOn(merchantId)).toEqual(BOTH);
    expect(await linkModes(merchantId)).toEqual(["takeaway"]);
    expect((await storeRow(otherId)).name).toBe("Kopi Lain");
    // A store nobody answered for: the migration's default, guests order as before (D9).
    expect(await channelsOn(otherId)).toEqual(BOTH);
    expect(await getBusinessProfile(db, otherId)).toBeNull();
  });

  it("saving again overwrites, keeps the first answer time and other settings", async () => {
    const before = (await getBusinessProfile(db, merchantId))!;
    await db
      .updateTable("merchant_settings")
      .set({ extra: JSON.stringify({ theme: { primary: "#123456" }, onboarding: before }) })
      .where("merchant_id", "=", merchantId)
      .execute();
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels: ["counter_only"], firstStoreName: "Bogor Pajajaran" })));
    const after = (await getBusinessProfile(db, merchantId))!;
    expect(after).toMatchObject({ guestChannels: ["counter_only"], answeredAt: before.answeredAt });
    // Counter-only: guests read the menu but cannot order, and dine-in is taken at the counter.
    expect(await mode(merchantId)).toBe("view_only");
    expect((await storeRow(merchantId)).dine_in_mode).toBe("counter");
    expect(await channelsOn(merchantId)).toEqual(BOTH);
    const extra = (await db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).extra as Record<string, unknown>;
    expect(extra.theme).toEqual({ primary: "#123456" });
    const audits = await db.selectFrom("settings_audit_log").select("table_name").where("merchant_id", "=", merchantId).execute();
    expect(audits.filter((a) => a.table_name === "stores")).toHaveLength(1);
  });

  // The store link and the takeaway link offer exactly what the owner answered for guests, while Counter
  // keeps both channels unless the store does no takeaway at all (PM decision on #355). Each save starts
  // from the previous answer's state, so a channel switched off is switched on again.
  it.each([
    [["takeaway"], false, { dine_in: [true, false], takeaway: [true, true] }, ["takeaway"], ["takeaway"], "order"],
    [["table_qr"], false, { dine_in: [true, true], takeaway: [true, false] }, [], [], "order"],
    [["table_qr"], true, { dine_in: [true, true], takeaway: [false, false] }, [], [], "order"],
    [["table_qr", "takeaway"], false, BOTH, ["takeaway"], ["takeaway"], "order"],
    [["counter_only"], false, BOTH, ["dine_in", "takeaway"], ["takeaway"], "view_only"],
  ])("answer %j (no takeaway at all: %s) sets the channels and the guest links", async (guestChannels, noTakeaway, channels, link, takeaway, webMode) => {
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels, noTakeaway, firstStoreName: "Bogor Pajajaran" })));
    expect(await channelsOn(merchantId)).toEqual(channels);
    expect(await linkModes(merchantId)).toEqual(link);
    expect(await takeawayLink(merchantId)).toEqual(takeaway);
    expect(await mode(merchantId)).toBe(webMode);
    expect((await getBusinessProfile(db, merchantId))?.noTakeaway).toBe(noTakeaway);
    expect(await channelsOn(otherId)).toEqual(BOTH);
  });

  it("shows a store whose guests can order nothing as a menu in the store picker", async () => {
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels: ["table_qr"], firstStoreName: "Bogor Pajajaran" })));
    expect((await listGuestStores(db, merchantId)).map((s) => s.state)).toEqual(["menu"]);
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels: ["takeaway"], firstStoreName: "Bogor Pajajaran" })));
    expect((await listGuestStores(db, merchantId)).map((s) => s.state)).not.toEqual(["menu"]);
  });

  // Review 5566590589: an unchanged answer saved again (back from step 3) keeps what the owner changed on
  // the store page since; only a changed answer sets the channels and the e-menu setting again.
  it("keeps the owner's later changes when the same answer is saved again", async () => {
    const save = (guestChannels: string[], noTakeaway = false) =>
      saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels, noTakeaway, firstStoreName: "Bogor Pajajaran" })));
    await save(["table_qr"], true);
    expect(await channelsOn(merchantId)).toEqual({ dine_in: [true, true], takeaway: [false, false] });
    // The owner turns takeaway back on at the store page, for the till and for guests, and opens it as an e-menu.
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    await db.updateTable("store_channels").set({ is_enabled: true, guest_ordering: true }).where("store_id", "=", store.id).where("channel", "=", "takeaway").execute();
    await db.updateTable("merchant_settings").set({ web_ordering_mode: "view_only" }).where("merchant_id", "=", merchantId).execute();
    await save(["table_qr"], true);
    expect(await channelsOn(merchantId)).toEqual(BOTH);
    expect(await mode(merchantId)).toBe("view_only");
    // A changed answer applies again.
    await save(["table_qr", "takeaway"]);
    expect(await mode(merchantId)).toBe("order");
    await save(["table_qr"]);
    expect(await channelsOn(merchantId)).toEqual({ dine_in: [true, true], takeaway: [true, false] });
  });

  it("records the channel change in the settings log", async () => {
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels: ["takeaway"], firstStoreName: "Bogor Pajajaran" })));
    const row = await db
      .selectFrom("settings_audit_log")
      .select("new_value")
      .where("merchant_id", "=", merchantId)
      .where("table_name", "=", "store_channels")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(row.new_value).toMatchObject({ dineIn: { isEnabled: true, guestOrdering: false }, takeaway: { isEnabled: true, guestOrdering: true } });
  });

  it("refuses staff limited to some stores", async () => {
    await expect(saveBusinessProfile(db, { merchantId, membershipId: limitedId }, parseBusinessProfile(answers({ firstStoreName: "Diganti" })))).rejects.toThrow(/cabang tertentu/);
    expect((await storeRow(merchantId)).name).toBe("Bogor Pajajaran");
  });

  it("hides the card once, with or without answers, and only for this merchant", async () => {
    // otherId never answered "Ceritakan usaha", like a merchant that signed up before it existed.
    expect(await getBusinessProfile(db, otherId)).toBeNull();
    const otherOwner = (await db.selectFrom("memberships").select("id").where("merchant_id", "=", otherId).executeTakeFirstOrThrow()).id;
    const at = new Date("2026-10-18T00:00:00Z");
    expect(await hideSetupCardAs(db, { merchantId: otherId, membershipId: otherOwner }, at)).toBe(true);
    expect(await hideSetupCardAs(db, { merchantId: otherId, membershipId: otherOwner }, new Date("2026-10-19T00:00:00Z"))).toBe(true);
    expect(await setupCardHiddenAt(db, otherId)).toBe(at.toISOString());
    expect(await setupCardHiddenAt(db, merchantId)).toBeNull();
    expect(await getBusinessProfile(db, otherId)).toBeNull();
  });

  // Review 5566300215 of #206: the reach rule lives in hideSetupCardAs, the Studio entry point.
  it("refuses to hide the card for staff limited to some stores", async () => {
    expect(await hideSetupCardAs(db, { merchantId, membershipId: limitedId }, new Date("2026-10-18T00:00:00Z"))).toBe(false);
    expect(await setupCardHiddenAt(db, merchantId)).toBeNull();
  });
});
