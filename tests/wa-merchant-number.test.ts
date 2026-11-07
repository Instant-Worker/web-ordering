import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { OpenWaSessionDown } from "@/server/crm/providers/openwa";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { BLOCKED_TITLE, NUMBER_STATUSES, NUMBER_MOVES, STATUS_TEXT, canMove } from "@/server/whatsapp/number-status";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { chooseSender, numberView } = await import("@/server/whatsapp/choose-sender");
const { cancelOwnNumber, getMerchantNumber, moveNumber, NUMBER_TAKEN, requestOwnNumber } = await import("@/server/whatsapp/merchant-number");
const { StubSessionProvider, syncNumberStatus } = await import("@/server/whatsapp/session-provider");

const SHARED = "servana";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED };
const NOW = new Date("2026-11-05T03:00:00Z");

class Scripted implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: "s" };
  }
}

describe("status machine (pure)", () => {
  it("has seven statuses, each with a sentence and a next step", () => {
    expect(NUMBER_STATUSES).toHaveLength(7);
    for (const s of NUMBER_STATUSES) {
      expect(STATUS_TEXT[s].label).toBeTruthy();
      expect(STATUS_TEXT[s].sentence).toBeTruthy();
      expect(STATUS_TEXT[s].next).toBeTruthy();
    }
  });
  it("blocked uses the PM's wording: it falls to Servana's number", () => {
    expect(BLOCKED_TITLE).toBe("Nomor diblokir WhatsApp");
    expect(STATUS_TEXT.blocked.sentence).toBe("Pesan sementara dikirim lewat nomor Servana. Pakai nomor lain atau hubungi tim Servana.");
  });
  it("allows only the listed moves", () => {
    expect(canMove("not_requested", "active")).toBe(false);
    expect(canMove("requested", "active")).toBe(false);
    expect(canMove("active", "requested")).toBe(false);
    expect(canMove("blocked", "active")).toBe(false);
    expect(canMove("awaiting_scan", "active")).toBe(true);
    expect(canMove("disconnected", "awaiting_scan")).toBe(true);
    for (const from of NUMBER_STATUSES) for (const to of NUMBER_MOVES[from]) expect(to).not.toBe(from);
  });
});

describe.skipIf(!testDatabaseUrl)("merchant WhatsApp number", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const guard = () => ({ config: waGuardConfig({}), senderKey: SHARED, random: () => 0.5 });
  const pick = (m: Menu, kind: "promo" | "otp" | "receipt" = "promo") =>
    chooseSender(db, { merchantId: m.merchantId, purpose: kind === "promo" ? "marketing" : "transactional", kind, now: NOW }, { shared: { sender: new Scripted(), guard: guard() }, env: ENV, transport: (async () => ({ status: 201, body: "{}", headers: {} })) as never });
  const channel = (m: Menu, session: string, state: string) => db.insertInto("whatsapp_channels").values({ merchant_id: m.merchantId, session_id: session, state, phone: null }).returning("id").executeTakeFirstOrThrow();
  const setStatus = (m: Menu, status: string) => db.updateTable("merchant_wa_numbers").set({ status, mode: status === "not_requested" ? "shared" : "own" }).where("merchant_id", "=", m.merchantId).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "wa-num-a");
    b = await seedMerchant(db, "wa-num-b");
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("a merchant without a row uses the shared number", async () => {
    expect(await getMerchantNumber(db, a.merchantId)).toMatchObject({ mode: "shared", status: "not_requested", phone: null });
  });

  it("rejects a number that is not a phone number", async () => {
    await expect(requestOwnNumber(db, a.merchantId, "abc")).rejects.toThrow(/tidak dikenali/);
  });

  it("one number, one merchant: a taken number is refused with a clear message that names nothing", async () => {
    await requestOwnNumber(db, a.merchantId, "0812 3456 7890", NOW);
    expect(await getMerchantNumber(db, a.merchantId)).toMatchObject({ mode: "own", status: "requested", phone: "+6281234567890" });
    const error = await requestOwnNumber(db, b.merchantId, "+62 812-3456-7890", NOW).catch((e: Error) => e);
    expect((error as Error).message).toBe(NUMBER_TAKEN);
    expect((error as Error).message).not.toMatch(/wa-num|nostro|merchant/i);
    expect(await getMerchantNumber(db, b.merchantId)).toMatchObject({ status: "not_requested" });
  });

  it("refuses the shared Servana number and another merchant's channel number", async () => {
    await db.insertInto("whatsapp_channels").values({ session_id: "own-x", merchant_id: null, state: "connected", phone: "+6287897747283" }).execute();
    await expect(requestOwnNumber(db, b.merchantId, "087897747283")).rejects.toThrow(NUMBER_TAKEN);
  });

  it("the database refuses two merchants on one number even when the check is raced", async () => {
    await expect(
      db.insertInto("merchant_wa_numbers").values({ merchant_id: b.merchantId, mode: "own", status: "requested", phone: "+6281234567890" }).execute(),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("the merchant may correct the number while still requested, and the same merchant may save its own number again", async () => {
    await requestOwnNumber(db, a.merchantId, "0812 3456 7890", NOW);
    await requestOwnNumber(db, a.merchantId, "0813 1111 2222", NOW);
    expect((await getMerchantNumber(db, a.merchantId)).phone).toBe("+6281311112222");
  });

  it("moves only along the machine, and a stale move does nothing", async () => {
    expect(await moveNumber(db, a.merchantId, "active", NOW)).toBe(false);
    expect(await moveNumber(db, a.merchantId, "session_created", NOW)).toBe(true);
    expect(await moveNumber(db, a.merchantId, "session_created", NOW)).toBe(false);
    expect(await moveNumber(db, a.merchantId, "awaiting_scan", NOW)).toBe(true);
    expect(await moveNumber(db, a.merchantId, "active", NOW)).toBe(true);
    await expect(cancelOwnNumber(db, a.merchantId)).rejects.toThrow(/aktif/);
    expect(await moveNumber(db, a.merchantId, "blocked", NOW)).toBe(true);
    expect(await moveNumber(db, a.merchantId, "active", NOW)).toBe(false);
  });

  it("an active number is told to contact Servana, not to cancel; a non-release move keeps mode own", async () => {
    const c = await seedMerchant(db, "wa-num-active");
    await requestOwnNumber(db, c.merchantId, "0831 0000 0001", NOW);
    for (const to of ["session_created", "awaiting_scan", "active"] as const) {
      expect(await moveNumber(db, c.merchantId, to, NOW)).toBe(true);
      expect((await getMerchantNumber(db, c.merchantId)).mode).toBe("own");
    }
    const error = (await requestOwnNumber(db, c.merchantId, "0831 0000 0002", NOW).catch((e: Error) => e)) as Error;
    expect(error.message).toMatch(/hubungi tim Servana/);
    expect(error.message).not.toMatch(/Batalkan/);
    expect((await getMerchantNumber(db, c.merchantId)).phone).toBe("+6283100000001");
  });

  it("a double tap by the same merchant is not read as a taken number", async () => {
    const d = await seedMerchant(db, "wa-num-double");
    const results = await Promise.allSettled([requestOwnNumber(db, d.merchantId, "0832 0000 0001", NOW), requestOwnNumber(db, d.merchantId, "0832 0000 0001", NOW)]);
    for (const r of results) expect(r.status).toBe("fulfilled");
    expect(await getMerchantNumber(db, d.merchantId)).toMatchObject({ status: "requested", phone: "+6283200000001" });
    // Two different numbers at once: the loser is told a request exists, never "taken".
    const e = await seedMerchant(db, "wa-num-double2");
    const mixed = await Promise.allSettled([requestOwnNumber(db, e.merchantId, "0832 0000 0002", NOW), requestOwnNumber(db, e.merchantId, "0832 0000 0003", NOW)]);
    for (const r of mixed) if (r.status === "rejected") expect((r.reason as Error).message).not.toBe(NUMBER_TAKEN);
  });

  it("giving up releases the number so another merchant can take it", async () => {
    await cancelOwnNumber(db, a.merchantId, NOW);
    expect(await getMerchantNumber(db, a.merchantId)).toMatchObject({ mode: "shared", status: "not_requested", phone: null });
    await requestOwnNumber(db, b.merchantId, "0813 1111 2222", NOW);
    expect((await getMerchantNumber(db, b.merchantId)).phone).toBe("+6281311112222");
    await cancelOwnNumber(db, b.merchantId, NOW);
  });

  describe("chooseSender reads the status", () => {
    it("uses the merchant's number only while it is active; promos fall to Servana otherwise", async () => {
      await channel(a, "own-a", "connected");
      // A merchant with no row at all: the channel alone decides, as before the table existed.
      const legacy = await seedMerchant(db, "wa-num-legacy");
      await channel(legacy, "own-legacy", "connected");
      expect(await pick(legacy)).toMatchObject({ ok: true, via: "merchant" });
      // A "not requested" row means the shared number, even with a connected channel left over.
      expect(await pick(a)).toMatchObject({ ok: true, via: "shared" });
      await requestOwnNumber(db, a.merchantId, "0821 0000 0001", NOW);
      for (const status of ["requested", "session_created", "awaiting_scan", "disconnected", "blocked"]) {
        await setStatus(a, status);
        const chosen = await pick(a);
        expect(chosen).toMatchObject({ ok: true, via: "shared" });
        expect((await numberView(db, a.merchantId, NOW, ENV)).fellBack).toBe(status === "disconnected" || status === "blocked");
      }
      await setStatus(a, "active");
      expect(await pick(a)).toMatchObject({ ok: true, via: "merchant", reason: "merchant_connected" });
      expect((await numberView(db, a.merchantId, NOW, ENV)).fellBack).toBe(false);
    });

    it("OTP and receipt always go through Servana's number when the merchant's is down, and promo is not held", async () => {
      await setStatus(a, "disconnected");
      for (const kind of ["otp", "receipt", "promo"] as const) expect(await pick(a, kind)).toMatchObject({ ok: true, via: "shared", reason: "merchant_disconnected" });
      await setStatus(a, "blocked");
      expect(await pick(a)).toMatchObject({ ok: true, via: "shared", reason: "merchant_blocked" });
    });

    it("a reply on the merchant's channel goes back through Servana when its status is not active", async () => {
      const ch = await db.selectFrom("whatsapp_channels").select("id").where("session_id", "=", "own-a").executeTakeFirstOrThrow();
      await setStatus(a, "disconnected");
      const chosen = await chooseSender(db, { merchantId: a.merchantId, purpose: "transactional", kind: "order_reply", now: NOW, replyTo: ch.id }, { shared: { sender: new Scripted(), guard: guard() }, env: ENV, transport: (async () => ({ status: 201, body: "{}", headers: {} })) as never });
      expect(chosen).toMatchObject({ ok: true, via: "shared" });
    });

    it("one merchant's status never changes another's sender", async () => {
      const other = await seedMerchant(db, "wa-num-other");
      await channel(other, "own-other", "connected");
      for (const status of ["disconnected", "blocked", "active"]) {
        await setStatus(a, status);
        expect(await pick(other)).toMatchObject({ ok: true, via: "merchant" });
      }
      expect(await getMerchantNumber(db, other.merchantId)).toMatchObject({ status: "not_requested" });
    });
  });

  describe("session seam (stub, never OpenWA)", () => {
    it("refreshes the status from the session and keeps the session id out of the result", async () => {
      const provider = new StubSessionProvider();
      const { sessionId } = await provider.createSession();
      const row = await channel(b, sessionId, "connected");
      await db.deleteFrom("merchant_wa_numbers").where("merchant_id", "=", b.merchantId).execute();
      await db.insertInto("merchant_wa_numbers").values({ merchant_id: b.merchantId, mode: "own", status: "awaiting_scan", phone: "+6281300000009", channel_id: row.id }).execute();
      provider.sessions.set(sessionId, "connected");
      expect(await syncNumberStatus(db, b.merchantId, provider, NOW)).toBe(true);
      expect((await getMerchantNumber(db, b.merchantId)).status).toBe("active");
      expect(JSON.stringify(await getMerchantNumber(db, b.merchantId))).not.toContain(sessionId);
      provider.sessions.set(sessionId, "disconnected");
      expect(await syncNumberStatus(db, b.merchantId, provider, NOW)).toBe(true);
      expect((await getMerchantNumber(db, b.merchantId)).status).toBe("disconnected");
      // A provider that fails changes nothing and leaks nothing.
      const failing = { createSession: provider.createSession, state: async () => { throw new OpenWaSessionDown(`down ${sessionId}`); } };
      expect(await syncNumberStatus(db, b.merchantId, failing, NOW)).toBe(false);
      expect((await getMerchantNumber(db, b.merchantId)).status).toBe("disconnected");
    });
  });
});

describe("guards", () => {
  const read = async (path: string) => (await import("node:fs")).readFileSync(path, "utf8");
  it("Studio files never read the session behind the number (R-WA-17)", async () => {
    for (const file of ["src/app/admin/(app)/m/[merchant]/kak-servi/NumberCard.tsx", "src/app/admin/(app)/m/[merchant]/kak-servi/page.tsx", "src/app/admin/(app)/m/[merchant]/kak-servi/actions.ts"]) {
      expect(await read(file), file).not.toMatch(/session_id|sessionId|channel_id|OPENWA_API_KEY/);
    }
  });
  it("every merchant_wa_numbers query in the service is scoped by merchant_id", async () => {
    const source = await read("src/server/whatsapp/merchant-number.ts");
    const queries = source.split(/(?=selectFrom\("merchant_wa_numbers|updateTable\("merchant_wa_numbers|insertInto\("merchant_wa_numbers)/).slice(1);
    expect(queries.length).toBeGreaterThan(3);
    for (const q of queries) {
      if (q.startsWith("insertInto")) expect(q.slice(0, 200)).toContain("merchant_id");
      else expect(q.slice(0, 450)).toContain('"merchant_id"');
    }
  });
});
