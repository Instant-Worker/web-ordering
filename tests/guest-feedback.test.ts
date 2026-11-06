import { randomUUID } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { NextRequest } from "next/server";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const {
  FeedbackError,
  NEEDS_ACTION,
  contactLink,
  feedbackContact,
  feedbackCsvLines,
  feedbackSummary,
  getFeedbackSettings,
  guestFeedbackState,
  listFeedback,
  parseFeedbackQuery,
  parseGuestFeedback,
  parseReviewUrl,
  saveFeedbackSettings,
  submitGuestFeedback,
} = await import("@/server/feedback/feedback");

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FeedbackError) return error.code;
    throw error;
  }
  throw new Error("expected a FeedbackError");
};
const parseError = (body: unknown) => {
  try {
    parseGuestFeedback(body);
  } catch (error) {
    if (error instanceof FeedbackError) return error.field;
    throw error;
  }
  return "accepted";
};

describe("guest feedback input", () => {
  it("takes a whole rating from 1 to 5 and nothing else", () => {
    for (const rating of [1, 3, 5]) expect(parseGuestFeedback({ rating }).rating).toBe(rating);
    for (const rating of [0, 6, 4.5, "5", null, Number.NaN]) expect(parseError({ rating })).toBe("rating");
    expect(parseError(null)).toBeUndefined();
    expect(parseError([5])).toBeUndefined();
  });

  it("trims the comment and refuses one over 500 characters, counting an emoji as one", () => {
    expect(parseGuestFeedback({ rating: 5, comment: "  Kopinya pas.  " }).comment).toBe("Kopinya pas.");
    expect(parseGuestFeedback({ rating: 5, comment: "   " }).comment).toBeNull();
    expect(parseGuestFeedback({ rating: 5, comment: "a".repeat(500) }).comment).toHaveLength(500);
    expect(parseGuestFeedback({ rating: 5, comment: "☕".repeat(500) }).comment).toBe("☕".repeat(500));
    expect(parseGuestFeedback({ rating: 5, comment: "🙂".repeat(500) }).comment).toBe("🙂".repeat(500));
    expect(parseError({ rating: 5, comment: "a".repeat(501) })).toBe("comment");
    expect(parseError({ rating: 5, comment: 12 })).toBe("comment");
  });

  it("keeps a contact only with a low rating and only when it is a real number or email", () => {
    expect(parseGuestFeedback({ rating: 2, contact: { channel: "whatsapp", value: "0812-3456-7890" } }).contact).toEqual({ channel: "whatsapp", value: "+6281234567890" });
    expect(parseGuestFeedback({ rating: 3, contact: { channel: "email", value: " Rina@Example.com " } }).contact).toEqual({ channel: "email", value: "rina@example.com" });
    expect(parseGuestFeedback({ rating: 2, contact: { channel: "whatsapp", value: "" } }).contact).toBeNull();
    expect(parseGuestFeedback({ rating: 5, contact: { channel: "whatsapp", value: "0812-3456-7890" } }).contact).toBeNull();
    expect(parseError({ rating: 1, contact: { channel: "whatsapp", value: "12" } })).toBe("contact");
    expect(parseError({ rating: 1, contact: { channel: "email", value: "bukan-email" } })).toBe("contact");
    expect(parseError({ rating: 1, contact: { channel: "sms", value: "0812" } })).toBe("contact");
  });

  it("accepts only an https review link", () => {
    expect(parseReviewUrl("")).toBeNull();
    expect(parseReviewUrl(" https://g.page/r/nostro-cafe/review ")).toBe("https://g.page/r/nostro-cafe/review");
    for (const bad of ["http://g.page/r/x", "javascript:alert(1)", "g.page/r/x", "https://localhost/x", "https://user:pw@g.page/x", `https://g.page/${"a".repeat(500)}`]) {
      expect(() => parseReviewUrl(bad), bad).toThrow(FeedbackError);
    }
  });
});

describe("the Studio feedback filter", () => {
  const stores = new Set(["store-a", "store-b"]);

  it("keeps known stores, ratings 1–5 and real Jakarta days, the end day included", () => {
    const { filter, values } = parseFeedbackQuery({ store: "store-b", rating: "2", from: "2026-10-01", to: "2026-10-05" }, stores);
    expect(values).toEqual({ store: "store-b", rating: "2", from: "2026-10-01", to: "2026-10-05", invite: "" });
    expect(filter).toEqual({
      storeId: "store-b",
      rating: 2,
      from: new Date("2026-10-01T00:00:00+07:00"),
      to: new Date("2026-10-06T00:00:00+07:00"),
      invite: null,
    });
  });

  it("drops a store it does not know, a rating outside 1–5 and days that do not exist", () => {
    const { filter, values } = parseFeedbackQuery({ store: "someone-else", rating: "6", from: "2026-02-31", to: "kemarin" }, stores);
    expect(filter).toEqual({ storeId: null, rating: null, from: null, to: null, invite: null });
    expect(values).toEqual({ store: "", rating: "", from: "", to: "", invite: "" });
    expect(parseFeedbackQuery({ rating: "0" }, stores).filter.rating).toBeNull();
    expect(parseFeedbackQuery({ rating: ["5", "1"] }, stores).filter.rating).toBe(5);
  });

  it("reads Studio's default view, ratings 1-3, and still means every rating when the rating is empty (#400)", () => {
    const { filter, values } = parseFeedbackQuery({ rating: NEEDS_ACTION }, stores);
    expect(filter).toMatchObject({ rating: null, maxRating: 3 });
    expect(values.rating).toBe(NEEDS_ACTION);
    expect(parseFeedbackQuery({ rating: "" }, stores).filter).not.toHaveProperty("maxRating");
  });

  it("links Hubungi to a WhatsApp chat or an email, and to nothing it cannot read", () => {
    expect(contactLink("whatsapp", "0812-3456-7801")).toBe("https://wa.me/6281234567801");
    expect(contactLink("whatsapp", "+62 812 3456 7801")).toBe("https://wa.me/6281234567801");
    expect(contactLink("whatsapp", "12")).toBeNull();
    expect(contactLink("email", " rani@example.com ")).toBe("mailto:rani@example.com");
    expect(contactLink("email", "bukan email")).toBeNull();
    expect(contactLink("sms", "0812345678")).toBeNull();
  });

  it("shows a guest's feedback contact in full to crm.read staff only for their own branch (#550, PM on #544)", () => {
    const row = { storeId: "tebet", contactChannel: "whatsapp", contactValue: "+6281234565678" };
    // Staff who see contacts in full, whatever the branch.
    expect(feedbackContact(row, "full", null)).toEqual({ value: "+6281234565678", masked: false });
    // A manager of Tebet reading Tebet's feedback: the guest asked that branch to call.
    expect(feedbackContact(row, "masked", ["tebet"])).toEqual({ value: "+6281234565678", masked: false });
    // crm.read with no branch limit manages every branch, this one too (review and QA of #559).
    expect(feedbackContact(row, "masked", null)).toEqual({ value: "+6281234565678", masked: false });
    // Another branch's feedback: masked.
    expect(feedbackContact(row, "masked", ["kemang"])).toEqual({ value: "0812****5678", masked: true });
    expect(feedbackContact({ storeId: "kemang", contactChannel: "email", contactValue: "rina@example.com" }, "masked", ["tebet"])).toEqual({
      value: "r***@example.com",
      masked: true,
    });
    expect(feedbackContact({ ...row, contactChannel: null, contactValue: null }, "masked", null)).toEqual({ value: null, masked: false });
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("guest feedback against PostgreSQL", () => {
  let db: Kysely<DB>;
  let route: typeof import("@/app/order/[tenantSlug]/orders/[orderId]/feedback/route");
  const ids = { nostro: "", tebet: "", kemang: "", other: "", otherStore: "" };
  let orderSeq = 0;

  const addOrder = async (merchantId: string, storeId: string, status = "completed", source = "web") => {
    orderSeq += 1;
    const row = await db
      .insertInto("orders")
      .values({
        merchant_id: merchantId,
        store_id: storeId,
        source,
        channel: "takeaway",
        business_date: "2026-10-06",
        order_no: `W-${String(orderSeq).padStart(4, "0")}`,
        status,
        payment_status: "paid",
        subtotal: 38000,
        grand_total: 42000,
        rounding_mode: "none",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    process.env.DATABASE_URL = testDatabaseUrl;
    route = await import("@/app/order/[tenantSlug]/orders/[orderId]/feedback/route");

    ids.nostro = (await db.insertInto("merchants").values({ name: "Nostro Cafe", slug: "nostro-cafe" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.other = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow()).id;
    const store = async (merchantId: string, code: string, name: string) =>
      (await db.insertInto("stores").values({ merchant_id: merchantId, code, name }).returning("id").executeTakeFirstOrThrow()).id;
    ids.tebet = await store(ids.nostro, "TBT", "Nostro Cafe Tebet");
    ids.kemang = await store(ids.nostro, "KMG", "Nostro Cafe Kemang");
    ids.otherStore = await store(ids.other, "LN1", "Kopi Lain Senopati");
  });

  beforeEach(async () => {
    await db.deleteFrom("order_feedback").execute();
    await db.deleteFrom("merchant_feedback_settings").execute();
    await db.deleteFrom("rate_events").execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("takes one rating per completed order and refuses a second, even sent at the same moment", async () => {
    const order = await addOrder(ids.nostro, ids.tebet);
    expect(await guestFeedbackState(db, "nostro-cafe", order)).toEqual({ canSubmit: true, submitted: false, rating: null, reviewUrl: null });
    const results = await Promise.allSettled([
      submitGuestFeedback(db, "nostro-cafe", order, { rating: 5, comment: "Cepat.", contact: null }),
      submitGuestFeedback(db, "nostro-cafe", order, { rating: 1, comment: null, contact: null }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // The loser is refused as a duplicate, not by a raw unique violation.
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(lost?.reason).toBeInstanceOf(FeedbackError);
    expect((lost?.reason as InstanceType<typeof FeedbackError>).code).toBe("already_submitted");
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", order, { rating: 4, comment: null, contact: null }))).toBe("already_submitted");
    const rows = await db.selectFrom("order_feedback").selectAll().where("order_id", "=", order).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].merchant_id).toBe(ids.nostro);
    expect(rows[0].store_id).toBe(ids.tebet);
    expect((await guestFeedbackState(db, "nostro-cafe", order))?.canSubmit).toBe(false);
  });

  it("refuses an order that is not completed yet, or that ended without being served", async () => {
    for (const status of ["pending_payment", "placed", "preparing", "ready", "cancelled"]) {
      const order = await addOrder(ids.nostro, ids.tebet, status);
      expect((await guestFeedbackState(db, "nostro-cafe", order))?.canSubmit, status).toBe(false);
      expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", order, { rating: 5, comment: null, contact: null })), status).toBe("not_completed");
    }
    expect(await db.selectFrom("order_feedback").select("id").execute()).toEqual([]);
  });

  it("finds the order only through its own merchant's link, and never a cashier order", async () => {
    const theirs = await addOrder(ids.other, ids.otherStore);
    const counter = await addOrder(ids.nostro, ids.tebet, "completed", "pos");
    // Another merchant's order id under Nostro's address, an unknown id, a Counter order.
    expect(await guestFeedbackState(db, "nostro-cafe", theirs)).toBeNull();
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", theirs, { rating: 5, comment: null, contact: null }))).toBe("not_found");
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", randomUUID(), { rating: 5, comment: null, contact: null }))).toBe("not_found");
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", counter, { rating: 5, comment: null, contact: null }))).toBe("not_found");
    // A suspended merchant's links stop working.
    await db.updateTable("merchants").set({ status: "suspended" }).where("id", "=", ids.other).execute();
    expect(await guestFeedbackState(db, "kopi-lain", theirs)).toBeNull();
    await db.updateTable("merchants").set({ status: "active" }).where("id", "=", ids.other).execute();
    expect(await guestFeedbackState(db, "kopi-lain", theirs)).not.toBeNull();
  });

  it("offers the public review link after a high rating only, and refuses everything when switched off", async () => {
    await saveFeedbackSettings(db, ids.nostro, { enabled: true, reviewUrl: "https://g.page/r/nostro-cafe/review" });
    const high = await addOrder(ids.nostro, ids.tebet);
    const low = await addOrder(ids.nostro, ids.tebet);
    expect((await submitGuestFeedback(db, "nostro-cafe", high, { rating: 4, comment: null, contact: null })).reviewUrl).toBe("https://g.page/r/nostro-cafe/review");
    const lowState = await submitGuestFeedback(db, "nostro-cafe", low, { rating: 2, comment: "Es kopinya cair.", contact: { channel: "whatsapp", value: "+6281234567890" } });
    expect(lowState).toEqual({ canSubmit: false, submitted: true, rating: 2, reviewUrl: null });
    // The other merchant keeps its own defaults.
    expect(await getFeedbackSettings(db, ids.other)).toEqual({ enabled: true, reviewUrl: null });

    await saveFeedbackSettings(db, ids.nostro, { enabled: false, reviewUrl: null });
    const later = await addOrder(ids.nostro, ids.tebet);
    expect((await guestFeedbackState(db, "nostro-cafe", later))?.canSubmit).toBe(false);
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", later, { rating: 5, comment: null, contact: null }))).toBe("disabled");
    // What a guest already sent still shows as sent.
    expect((await guestFeedbackState(db, "nostro-cafe", high))?.submitted).toBe(true);
  });

  it("stops offering the public review link once feedback is switched off, even for an order rated before", async () => {
    const link = "https://g.page/r/nostro-cafe/review";
    await saveFeedbackSettings(db, ids.nostro, { enabled: true, reviewUrl: link });
    const order = await addOrder(ids.nostro, ids.tebet);
    expect((await submitGuestFeedback(db, "nostro-cafe", order, { rating: 5, comment: null, contact: null })).reviewUrl).toBe(link);
    await saveFeedbackSettings(db, ids.nostro, { enabled: false, reviewUrl: link });
    expect(await guestFeedbackState(db, "nostro-cafe", order)).toEqual({ canSubmit: false, submitted: true, rating: 5, reviewUrl: null });
  });

  it("refuses a contact with a high rating as bad input, whoever the caller is", async () => {
    const order = await addOrder(ids.nostro, ids.tebet);
    const contact = { channel: "whatsapp" as const, value: "+6281234567890" };
    expect(await codeOf(submitGuestFeedback(db, "nostro-cafe", order, { rating: 4, comment: null, contact }))).toBe("invalid");
    expect(await db.selectFrom("order_feedback").select("id").where("order_id", "=", order).execute()).toEqual([]);
    expect((await submitGuestFeedback(db, "nostro-cafe", order, { rating: 3, comment: null, contact })).submitted).toBe(true);
  });

  it("keeps the database rules even if a caller skips the parser", async () => {
    const order = await addOrder(ids.nostro, ids.tebet);
    const insert = (values: { rating: number; comment?: string; contact_channel?: string; contact_value?: string }) =>
      db.insertInto("order_feedback").values({ merchant_id: ids.nostro, store_id: ids.tebet, order_id: order, ...values }).execute();
    await expect(insert({ rating: 6 })).rejects.toThrow();
    await expect(insert({ rating: 0 })).rejects.toThrow();
    await expect(insert({ rating: 5, comment: "a".repeat(501) })).rejects.toThrow();
    await expect(insert({ rating: 5, contact_channel: "whatsapp", contact_value: "+6281234567890" })).rejects.toThrow();
    await expect(insert({ rating: 2, contact_channel: "whatsapp" })).rejects.toThrow();
    // A store of another merchant cannot carry this merchant's feedback.
    await expect(db.insertInto("order_feedback").values({ merchant_id: ids.nostro, store_id: ids.otherStore, order_id: order, rating: 5 }).execute()).rejects.toThrow();
    await expect(sql`INSERT INTO merchant_feedback_settings (merchant_id, public_review_url) VALUES (${ids.nostro}, 'http://g.page/x')`.execute(db)).rejects.toThrow();
  });

  it("summarizes, lists and exports only the merchant's feedback, narrowed to a limited staff member's stores", async () => {
    const at = (day: number) => new Date(`2026-10-0${day}T10:00:00+07:00`);
    const rate = async (merchantId: string, storeId: string, slug: string, rating: number, day: number, comment: string | null = null) =>
      submitGuestFeedback(db, slug, await addOrder(merchantId, storeId), { rating, comment, contact: null }, at(day));
    await rate(ids.nostro, ids.tebet, "nostro-cafe", 5, 1, "Kopi susu gula arennya pas.");
    await rate(ids.nostro, ids.tebet, "nostro-cafe", 4, 2);
    await rate(ids.nostro, ids.kemang, "nostro-cafe", 2, 3, "=HYPERLINK(\"http://x\")");
    await rate(ids.other, ids.otherStore, "kopi-lain", 1, 3, "Punya merchant lain");

    const all = await feedbackSummary(db, ids.nostro, {}, null);
    expect(all.count).toBe(3);
    expect(all.average).toBe(3.7);
    expect(all.perRating).toEqual([
      { rating: 5, count: 1 },
      { rating: 4, count: 1 },
      { rating: 3, count: 0 },
      { rating: 2, count: 1 },
      { rating: 1, count: 0 },
    ]);
    expect(await feedbackSummary(db, ids.other, {}, null)).toMatchObject({ count: 1, average: 1 });

    const listed = await listFeedback(db, ids.nostro, {}, null, { page: 1, pageSize: 25 });
    expect(listed.total).toBe(3);
    expect(listed.items.map((row) => row.rating)).toEqual([2, 4, 5]);
    expect(listed.items[0]).toMatchObject({ storeName: "Nostro Cafe Kemang", channel: "takeaway" });
    expect(listed.items.some((row) => row.comment === "Punya merchant lain")).toBe(false);

    // Filters: rating, store, date range (to is exclusive).
    expect((await listFeedback(db, ids.nostro, { rating: 5 }, null, { page: 1, pageSize: 25 })).total).toBe(1);
    // "Perlu ditindak": ratings 1-3 only.
    expect((await listFeedback(db, ids.nostro, { maxRating: 3 }, null, { page: 1, pageSize: 25 })).items.map((row) => row.rating)).toEqual([2]);
    expect((await listFeedback(db, ids.nostro, { storeId: ids.kemang }, null, { page: 1, pageSize: 25 })).total).toBe(1);
    expect((await listFeedback(db, ids.nostro, { from: at(2), to: at(3) }, null, { page: 1, pageSize: 25 })).total).toBe(1);
    // Asking for another merchant's store under this merchant finds nothing.
    expect((await listFeedback(db, ids.nostro, { storeId: ids.otherStore }, null, { page: 1, pageSize: 25 })).total).toBe(0);
    // The summary ignores the rating filter so the spread stays visible.
    expect((await feedbackSummary(db, ids.nostro, { rating: 5 }, null)).count).toBe(3);

    // A member limited to Tebet sees Tebet only, even when asking for Kemang.
    expect((await feedbackSummary(db, ids.nostro, {}, [ids.tebet])).count).toBe(2);
    expect((await listFeedback(db, ids.nostro, { storeId: ids.kemang }, [ids.tebet], { page: 1, pageSize: 25 })).total).toBe(0);
    // ...and the store they do manage still returns its rows.
    const tebetOnly = await listFeedback(db, ids.nostro, { storeId: ids.tebet }, [ids.tebet], { page: 1, pageSize: 25 });
    expect(tebetOnly.total).toBe(2);
    expect(tebetOnly.items.map((row) => row.storeName)).toEqual(["Nostro Cafe Tebet", "Nostro Cafe Tebet"]);
    expect((await listFeedback(db, ids.nostro, {}, [ids.tebet], { page: 1, pageSize: 25 })).items.map((row) => row.rating)).toEqual([4, 5]);
    expect((await feedbackSummary(db, ids.nostro, {}, [])).count).toBe(0);

    const csv = (await feedbackCsvLines(db, ids.nostro, {}, null)).join("");
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("Waktu (WIB),Cabang,No. pesanan,Cara pesan,Nilai,Komentar,Kontak lewat,Kontak");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("2026-10-03 10:00,Nostro Cafe Kemang,");
    expect(lines[1]).toContain(`,Bawa pulang,2,"'=HYPERLINK(""http://x"")",,`);
    expect(csv).not.toContain("Punya merchant lain");
    expect((await feedbackCsvLines(db, ids.nostro, {}, [ids.tebet])).join("")).not.toContain("Kemang");
  });

  it("unmasks a feedback contact for crm.read staff only on the branches they manage, in the list and the file (#550)", async () => {
    const at = new Date("2026-10-03T10:00:00+07:00");
    await submitGuestFeedback(db, "nostro-cafe", await addOrder(ids.nostro, ids.tebet), { rating: 2, comment: null, contact: { channel: "whatsapp", value: "+6281234561111" } }, at);
    await submitGuestFeedback(db, "nostro-cafe", await addOrder(ids.nostro, ids.kemang), { rating: 1, comment: null, contact: { channel: "whatsapp", value: "+6281234562222" } }, at);
    const page = { page: 1, pageSize: 25 };

    // Tebet's manager: their own guest in full; Kemang's rows never reach them.
    const tebet = await listFeedback(db, ids.nostro, {}, [ids.tebet], page, "masked");
    expect(tebet.items.map((row) => [row.contactValue, row.contactMasked])).toEqual([["+6281234561111", false]]);
    expect((await feedbackCsvLines(db, ids.nostro, {}, [ids.tebet], "masked")).join("")).toContain("+6281234561111");

    // A Kemang-only manager asking for Tebet's rows gets none; a row outside their branches is masked
    // even if it reached them (the rule, not only the query, keeps it out).
    expect((await listFeedback(db, ids.nostro, { storeId: ids.tebet }, [ids.kemang], page, "masked")).total).toBe(0);
    const kemang = await listFeedback(db, ids.nostro, {}, [ids.kemang], page, "masked");
    expect(kemang.items.map((row) => [row.contactValue, row.contactMasked])).toEqual([["+6281234562222", false]]);
    expect(JSON.stringify(kemang)).not.toContain("81234561111");

    // crm.read with no branch limit manages every branch: both in full, list and file.
    const everyBranch = await listFeedback(db, ids.nostro, {}, null, page, "masked");
    expect(everyBranch.items.every((row) => !row.contactMasked)).toBe(true);
    expect((await feedbackCsvLines(db, ids.nostro, {}, null, "masked")).join("")).toMatch(/81234561111[\s\S]*81234562222|81234562222[\s\S]*81234561111/);

    // The owner sees both.
    const owner = await listFeedback(db, ids.nostro, {}, null, page, "full");
    expect(owner.items.map((row) => row.contactValue).sort()).toEqual(["+6281234561111", "+6281234562222"]);
  });

  describe("the guest route", () => {
    const call = (method: "GET" | "POST", slug: string, orderId: string, body?: unknown, ip = "10.1.2.3") =>
      route[method](
        new NextRequest(`http://localhost/order/${slug}/orders/${orderId}/feedback`, {
          method,
          headers: { "content-type": "application/json", "x-forwarded-for": ip },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        { params: Promise.resolve({ tenantSlug: slug, orderId }) },
      );

    it("stores a rating from the order's own link and answers with the thank-you state", async () => {
      await saveFeedbackSettings(db, ids.nostro, { enabled: true, reviewUrl: "https://g.page/r/nostro-cafe/review" });
      const order = await addOrder(ids.nostro, ids.tebet);
      const before = await call("GET", "nostro-cafe", order.toUpperCase());
      expect(await before.json()).toEqual({ feedback: { canSubmit: true, submitted: false, rating: null, reviewUrl: null } });
      const sent = await call("POST", "nostro-cafe", order, { rating: 5, comment: "Ramah." });
      expect(sent.status).toBe(200);
      expect(await sent.json()).toEqual({ feedback: { canSubmit: false, submitted: true, rating: 5, reviewUrl: "https://g.page/r/nostro-cafe/review" } });
      expect((await call("POST", "nostro-cafe", order, { rating: 5 })).status).toBe(409);
    });

    it("refuses a wrong link, a bad body and a flood from one address", async () => {
      const order = await addOrder(ids.nostro, ids.tebet);
      const theirs = await addOrder(ids.other, ids.otherStore);
      expect((await call("POST", "nostro-cafe", "not-a-uuid", { rating: 5 })).status).toBe(404);
      expect((await call("POST", "nostro-cafe", theirs, { rating: 5 })).status).toBe(404);
      expect((await call("GET", "nostro-cafe", theirs)).status).toBe(404);
      const bad = await call("POST", "nostro-cafe", order, { rating: 9 });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toMatchObject({ code: "invalid", field: "rating" });
      expect((await call("POST", "nostro-cafe", order, { rating: 5, comment: "x".repeat(501) })).status).toBe(400);

      await db
        .insertInto("rate_events")
        .values(Array.from({ length: 120 }, () => ({ kind: "guest_feedback_ip", subject: "10.9.9.9", occurred_at: new Date() })))
        .execute();
      expect((await call("POST", "nostro-cafe", order, { rating: 5 }, "10.9.9.9")).status).toBe(429);
      expect(await db.selectFrom("order_feedback").select("id").execute()).toEqual([]);
    });
  });
});
