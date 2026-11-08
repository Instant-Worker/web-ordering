import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { crmDb } from "@/server/crm/db";
import { normalizePhone } from "@/lib/contact";
import type { DB } from "@/server/db/types";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type LineSpec, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { applyOrderSnapshot } = await import("@/server/crm/orders");
const { endGuestSession, startGuestSession } = await import("@/server/crm/guest");
const { armFor, SPLIT_PRESETS } = await import("@/server/robot/arms");
const { offerForWa, offerForWeb, subjectHash } = await import("@/server/robot/offer-service");
const { guestDishes, verifiedCustomerOfPhone, verifiedCustomerOfSession } = await import("@/server/robot/guest-history");
const { saveOfferRules, saveWaEnabled, saveWebSwitches } = await import("@/server/robot/settings");

/* Favourite and "coba menu baru" (ROB-05f, ADR-107, ADR-091): read only from the order history of a guest whose number a code proved. Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("favourite and new dish against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const now = new Date("2026-11-08T03:00:00Z");
  const day = 86_400_000;
  const ago = (days: number) => new Date(now.getTime() - days * day);
  const id = (m: Menu, name: string) => m.dishes[name]!.id;
  let phoneSeq = 0;
  const newPhone = () => `08120000${String(++phoneSeq).padStart(4, "0")}`;

  /** A guest with orders, and the cookie token of a session a code verified (`verified`) or a number only typed. */
  async function guest(m: Menu, orders: { lines: LineSpec[]; daysAgo: number; storeIndex?: number }[], verified = true) {
    const typed = newPhone();
    let customerId: string | null = null;
    for (const order of orders) {
      const r = await applyOrderSnapshot(
        crmDb(db),
        orderSnapshot(m, { phone: typed, lines: order.lines, at: ago(order.daysAgo), storeIndex: order.storeIndex, identifiedBy: verified ? "phone_otp" : "phone_typed" }),
        ago(order.daysAgo),
        { rewardOnSale: ALWAYS_ON_SALE },
      );
      customerId = r.customerId;
    }
    const phone = normalizePhone(typed)!;
    const session = await startGuestSession(crmDb(db), verified ? { merchantId: m.merchantId, phone, now, verified: true, rewardOnSale: ALWAYS_ON_SALE } : { merchantId: m.merchantId, phone, now, verified: false, rewardOnSale: null });
    return { phone, token: session.token, customerId: customerId! };
  }
  const ask = (m: Menu, token: string | null, over: Partial<Parameters<typeof offerForWeb>[1]> = {}) =>
    offerForWeb(db, {
      merchantId: m.merchantId,
      storeId: m.storeIds[0]!,
      channel: "dine_in",
      sessionId: randomUUID(),
      cartDishIds: [id(m, "Es Teh Lemon")],
      cartLines: [{ dishId: id(m, "Es Teh Lemon"), options: [], quantity: 1 }],
      shown: [],
      stopped: false,
      notFit: [],
      lang: "id",
      verifiedCustomer: () => verifiedCustomerOfSession(db, m.merchantId, token, now),
      now,
      ...over,
    });
  const rules = (m: Menu, ways: string[], level = "active", split?: string) => saveOfferRules(db, m.merchantId, level, [], ways, split);
  const logRows = (offerId: string) => db.selectFrom("robot_offer_log").selectAll().where("offer_id", "=", offerId).execute();
  const setCreated = (m: Menu, name: string, at: Date) => db.updateTable("dishes").set({ created_at: at }).where("id", "=", id(m, name)).execute();

  let regular: Awaited<ReturnType<typeof guest>>;

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "fav-a");
    b = await seedMerchant(db, "fav-b");
    for (const m of [a, b]) await saveWebSwitches(db, m.merchantId, new Set(m.storeIds), new Set());
    // The seeded menu is old; single tests make a dish new.
    await db.updateTable("dishes").set({ created_at: ago(400) }).execute();
    // A regular at Tebet: Americano in three orders, Cappuccino in two, Kopi Susu once; Croissant twice but long ago; Cappuccino three more times at Blok M.
    regular = await guest(a, [
      { lines: [{ dish: "Americano" }, { dish: "Kopi Susu" }], daysAgo: 60 },
      { lines: [{ dish: "Americano" }, { dish: "Cappuccino" }], daysAgo: 40 },
      { lines: [{ dish: "Americano" }, { dish: "Cappuccino" }], daysAgo: 10 },
      { lines: [{ dish: "Croissant" }], daysAgo: 300 },
      { lines: [{ dish: "Croissant" }], daysAgo: 290 },
      { lines: [{ dish: "Banana Bread" }], daysAgo: 5, storeIndex: 1 },
      { lines: [{ dish: "Banana Bread" }], daysAgo: 4, storeIndex: 1 },
    ]);
  });
  afterAll(async () => {
    await db.destroy();
  });

  describe("who may be read", () => {
    it("reads history for a session a code verified, and for nobody else", async () => {
      expect(await verifiedCustomerOfSession(db, a.merchantId, regular.token, now)).toBe(regular.customerId);
      const typed = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 3 }], false);
      expect(await verifiedCustomerOfSession(db, a.merchantId, typed.token, now)).toBeNull();
      expect(await verifiedCustomerOfSession(db, a.merchantId, null, now)).toBeNull();
      expect(await verifiedCustomerOfSession(db, a.merchantId, "svg_nonsense", now)).toBeNull();
      // The same token at another merchant is no session there.
      expect(await verifiedCustomerOfSession(db, b.merchantId, regular.token, now)).toBeNull();
    });

    it("stops after «Bukan saya» (the session is ended) and after the session's 14 days", async () => {
      const other = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 3 }]);
      expect(await verifiedCustomerOfSession(db, a.merchantId, other.token, now)).toBe(other.customerId);
      expect(await verifiedCustomerOfSession(db, a.merchantId, other.token, new Date(now.getTime() + 15 * day))).toBeNull();
      await endGuestSession(crmDb(db), a.merchantId, other.token, now);
      expect(await verifiedCustomerOfSession(db, a.merchantId, other.token, now)).toBeNull();
    });

    it("on WhatsApp, a number counts only when a code proved it", async () => {
      expect(await verifiedCustomerOfPhone(db, a.merchantId, regular.phone)).toBe(regular.customerId);
      const typed = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 3 }], false);
      expect(await verifiedCustomerOfPhone(db, a.merchantId, typed.phone)).toBeNull();
      expect(await verifiedCustomerOfPhone(db, b.merchantId, regular.phone)).toBeNull();
      expect(await verifiedCustomerOfPhone(db, a.merchantId, "+6281999999999")).toBeNull();
    });
  });

  describe("guestDishes", () => {
    it("lists dishes ordered at least twice at this branch in the last 180 days, most orders first", async () => {
      const dishes = await guestDishes(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, customerId: regular.customerId, now, wantFavourites: true, wantNew: false });
      // Kopi Susu once and Croissant too long ago are out; Banana Bread was ordered at Blok M.
      expect(dishes.favourites).toEqual([id(a, "Americano"), id(a, "Cappuccino")]);
      const blokM = await guestDishes(db, { merchantId: a.merchantId, storeId: a.storeIds[1]!, customerId: regular.customerId, now, wantFavourites: true, wantNew: false });
      expect(blokM.favourites).toEqual([id(a, "Banana Bread")]);
    });

    it("never reads another merchant's orders for the same customer id", async () => {
      const dishes = await guestDishes(db, { merchantId: b.merchantId, storeId: b.storeIds[0]!, customerId: regular.customerId, now, wantFavourites: true, wantNew: true });
      expect(dishes).toEqual({ favourites: [], newDishes: [] });
    });
  });

  describe("menu favorit", () => {
    it("offers the strongest favourite of a verified guest, price from the database, and logs it with the keyed hash only", async () => {
      await rules(a, ["favourite"]);
      const offer = await ask(a, regular.token);
      expect(offer).toMatchObject({ dishId: id(a, "Americano"), way: "favourite", name: "Americano", priceRupiah: 25_000, reason: null });
      expect(offer!.text).toBe("Kakak sering pesan Americano (Rp25.000). Tambah lagi, Kak? Kalau tidak, lanjut saja.");
      const [row] = await logRows(offer!.offerId);
      expect(row).toMatchObject({ merchant_id: a.merchantId, store_id: a.storeIds[0], way: "favourite", dish_id: id(a, "Americano"), channel: "web", event: "shown", price_rupiah: 25_000 });
      // The row holds neither the number nor the customer.
      const text = JSON.stringify(row);
      expect(text).not.toContain(regular.customerId);
      expect(text).not.toContain(regular.phone.slice(1));
    });

    it("says the same in the other tones", async () => {
      expect((await ask(a, regular.token, { lang: "en" }))!.text).toBe("You often order Americano (Rp25.000). Add it? If not, just carry on.");
      expect((await ask(a, regular.token, { tone: "formal" }))!.text).toBe("Anda sering memesan Americano (Rp25.000). Apakah ingin menambahkannya? Jika tidak, abaikan saja.");
    });

    it("offers nothing without a verified session: nobody, a typed number, a signed-out guest, or a table-mate on the same chat session", async () => {
      expect(await ask(a, null)).toBeNull();
      const typed = await guest(a, [{ lines: [{ dish: "Americano" }, { dish: "Americano" }], daysAgo: 3 }, { lines: [{ dish: "Americano" }], daysAgo: 2 }], false);
      expect(await ask(a, typed.token)).toBeNull();
      // Another guest at the table has no history to show, and the regular's chat session id opens nothing without the regular's member cookie.
      const tableMate = await guest(a, [{ lines: [{ dish: "Matcha Latte" }], daysAgo: 3 }]);
      const sharedSession = randomUUID();
      expect(await ask(a, tableMate.token, { sessionId: sharedSession })).toBeNull();
      expect(await ask(a, null, { sessionId: sharedSession })).toBeNull();
      // Without the resolver the ways do not run at all (the request cannot name a guest).
      expect(await ask(a, regular.token, { verifiedCustomer: undefined })).toBeNull();
    });

    it("follows the hard rules: not what is in the cart, not what was shown, not what is sold out, off schedule or excluded, and then the next favourite", async () => {
      const inCart = await ask(a, regular.token, { cartDishIds: [id(a, "Americano")], cartLines: [{ dishId: id(a, "Americano"), options: [], quantity: 1 }] });
      expect(inCart?.dishId).toBe(id(a, "Cappuccino"));
      expect((await ask(a, regular.token, { shown: [id(a, "Americano")] }))?.dishId).toBe(id(a, "Cappuccino"));
      expect(await ask(a, regular.token, { shown: [id(a, "Americano"), id(a, "Cappuccino")] })).toBeNull();
      expect(await ask(a, regular.token, { stopped: true })).toBeNull();

      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", id(a, "Americano")).execute();
      expect((await ask(a, regular.token))?.dishId).toBe(id(a, "Cappuccino"));
      await db.updateTable("dishes").set({ is_active: true }).where("id", "=", id(a, "Americano")).execute();

      await saveOfferRules(db, a.merchantId, "active", [a.dishes["Americano"]!.categoryId], ["favourite"]);
      expect(await ask(a, regular.token)).toBeNull();
      await rules(a, ["favourite"]);
    });

    it("counts toward the cap of two like any offer", async () => {
      const first = await ask(a, regular.token, { sessionId: "11111111-1111-4111-8111-111111111111" });
      const second = await ask(a, regular.token, { sessionId: "11111111-1111-4111-8111-111111111111" });
      expect([first?.dishId, second?.dishId]).toEqual([id(a, "Americano"), id(a, "Cappuccino")]);
      expect(await ask(a, regular.token, { sessionId: "11111111-1111-4111-8111-111111111111" })).toBeNull();
    });

    it("runs only at the active level, only while its switch is on, and only in the full arm", async () => {
      await rules(a, ["favourite"], "soft");
      expect(await ask(a, regular.token)).toBeNull();
      await rules(a, ["complement", "together", "context", "bundle", "upsize", "threshold", "newdish"]);
      expect(await ask(a, regular.token)).toBeNull();
      await rules(a, ["favourite"], "active", "proof");
      for (const arm of ["control", "core"] as const) {
        let sessionId = randomUUID();
        while (armFor(subjectHash("web", a.merchantId, sessionId)!, SPLIT_PRESETS.proof) !== arm) sessionId = randomUUID();
        expect(await ask(a, regular.token, { sessionId })).toBeNull();
      }
      let full = randomUUID();
      while (armFor(subjectHash("web", a.merchantId, full)!, SPLIT_PRESETS.proof) !== "full") full = randomUUID();
      expect((await ask(a, regular.token, { sessionId: full }))?.way).toBe("favourite");
      await rules(a, ["favourite"], "active", "none");
    });

    it("on WhatsApp ends with YA or TIDAK, logs channel wa, and leaves out a dish that needs a choice", async () => {
      await saveWaEnabled(db, a.merchantId, true);
      const nasi = await guest(a, [{ lines: [{ dish: "Kopi Susu" }, { dish: "Nasi Ayam Sambal Matah" }], daysAgo: 20 }, { lines: [{ dish: "Kopi Susu" }, { dish: "Nasi Ayam Sambal Matah" }], daysAgo: 9 }]);
      const waAsk = (phone: string) =>
        offerForWa(db, {
          merchantId: a.merchantId,
          storeId: a.storeIds[0]!,
          channel: "dine_in",
          sessionId: phone,
          cartDishIds: [id(a, "Es Teh Lemon")],
          cartLines: [{ dishId: id(a, "Es Teh Lemon"), options: [], quantity: 1 }],
          lang: "id",
          verifiedCustomer: () => verifiedCustomerOfPhone(db, a.merchantId, phone),
          now,
        });
      const offer = await waAsk(nasi.phone);
      // Kopi Susu has a required size group, so only the plain dish is offered.
      expect(offer).toMatchObject({ dishId: id(a, "Nasi Ayam Sambal Matah"), way: "favourite" });
      expect(offer!.text).toBe("Kakak sering pesan Nasi Ayam Sambal Matah (Rp48.000). Tambah lagi, Kak? Balas *YA* kalau mau, atau *TIDAK*.");
      expect((await logRows(offer!.offerId))[0]).toMatchObject({ channel: "wa", way: "favourite" });
      // A number only typed gets nothing.
      const typed = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 3 }, { lines: [{ dish: "Americano" }], daysAgo: 2 }], false);
      expect(await waAsk(typed.phone)).toBeNull();
      await saveWaEnabled(db, a.merchantId, false);
    });
  });

  describe("coba menu baru", () => {
    it("offers a dish added since the guest's first order, within 30 days, that they never ordered", async () => {
      await rules(a, ["newdish"]);
      // Banana Bread (ordered by the guest) and Pain au Chocolat (older than 30 days) are not new to the guest; Matcha Latte is.
      await setCreated(a, "Banana Bread", ago(3));
      await setCreated(a, "Pain au Chocolat", ago(45));
      await setCreated(a, "Matcha Latte", ago(6));
      await setCreated(a, "Rice Bowl Beef Teriyaki", ago(2));
      const offer = await ask(a, regular.token);
      expect(offer).toMatchObject({ dishId: id(a, "Rice Bowl Beef Teriyaki"), way: "newdish", priceRupiah: 55_000, reason: null });
      expect(offer!.text).toBe("Ada menu baru: Rice Bowl Beef Teriyaki (Rp55.000). Mau coba, Kak? Kalau tidak, lanjut saja.");
      expect((await logRows(offer!.offerId))[0]).toMatchObject({ way: "newdish", dish_id: id(a, "Rice Bowl Beef Teriyaki"), channel: "web" });
      expect((await ask(a, regular.token, { shown: [id(a, "Rice Bowl Beef Teriyaki")] }))?.dishId).toBe(id(a, "Matcha Latte"));
      expect((await ask(a, regular.token, { lang: "en" }))!.text).toBe("New on the menu: Rice Bowl Beef Teriyaki (Rp55.000). Want to try it? If not, just carry on.");
      expect((await ask(a, regular.token, { tone: "formal" }))!.text).toBe("Menu baru: Rice Bowl Beef Teriyaki (Rp55.000). Apakah Anda ingin mencobanya? Jika tidak, abaikan saja.");
    });

    it("is not new when the dish came before the guest's first order, and a guest with no order has no new dish", async () => {
      const recent = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 1 }]);
      // Rice Bowl (2 days) and Matcha Latte (6 days) were added before this guest's only order, yesterday, so neither is news to them.
      const dishes = await guestDishes(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, customerId: recent.customerId, now, wantFavourites: false, wantNew: true });
      expect(dishes.newDishes).toEqual([]);
      const none = await guestDishes(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, customerId: randomUUID(), now, wantFavourites: false, wantNew: true });
      expect(none.newDishes).toEqual([]);
    });

    it("offers nothing to a guest who is not verified, and not a dish that is sold out", async () => {
      const typed = await guest(a, [{ lines: [{ dish: "Americano" }], daysAgo: 20 }], false);
      expect(await ask(a, typed.token)).toBeNull();
      await db.updateTable("dishes").set({ is_active: false }).where("id", "in", [id(a, "Rice Bowl Beef Teriyaki"), id(a, "Matcha Latte")]).execute();
      expect(await ask(a, regular.token)).toBeNull();
      await db.updateTable("dishes").set({ is_active: true }).where("id", "in", [id(a, "Rice Bowl Beef Teriyaki"), id(a, "Matcha Latte")]).execute();
    });

    it("comes after a favourite when both are on", async () => {
      await rules(a, ["favourite", "newdish"]);
      expect((await ask(a, regular.token))?.way).toBe("favourite");
      // With both favourites already in the cart, a new dish is what is left.
      const both = [id(a, "Americano"), id(a, "Cappuccino")];
      expect((await ask(a, regular.token, { cartDishIds: both, cartLines: both.map((dishId) => ({ dishId, options: [], quantity: 1 })) }))?.way).toBe("newdish");
    });
  });
});
