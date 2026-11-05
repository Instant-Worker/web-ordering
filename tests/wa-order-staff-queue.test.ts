import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { WAITING_LIMIT, handBackToAgent, listWaitingGuests } = await import("@/server/order/wa/staff-queue");

/*
 * Order by WhatsApp, part d3 (ADR-090, #764): guests waiting for staff and "Kembalikan ke agen".
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
describe.skipIf(!testDatabaseUrl)("guests waiting for staff against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  let channel: string;
  const NOW = new Date("2026-11-05T04:00:00Z");
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
  let seq = 0;

  async function conversation(m: Menu, store: number, state: "active" | "needs_staff", minutesAgo = 5, snippet: string | null = "STAF", lastInboundMinutesAgo = minutesAgo) {
    seq++;
    const since = state === "needs_staff" ? ago(minutesAgo) : null;
    return (
      await db
        .insertInto("wa_order_conversations")
        .values({
          channel_id: channel,
          peer: `+62812000${String(seq).padStart(4, "0")}`,
          merchant_id: m.merchantId,
          store_id: m.storeIds[store],
          agent_state: state,
          needs_staff_reason: state === "needs_staff" ? "guest" : null,
          needs_staff_since: since,
          staff_notified_at: since,
          last_guest_snippet: snippet,
          last_inbound_at: ago(lastInboundMinutesAgo),
          unclear_streak: 2,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }
  const row = (id: string) => db.selectFrom("wa_order_conversations").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "tunggu-a");
    b = await seedMerchant(db, "tunggu-b");
    channel = (await db.insertInto("whatsapp_channels").values({ session_id: "servana", phone: "+6287897747283", state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("lists who waits, newest first, and nobody else", async () => {
    const older = await conversation(a, 0, "needs_staff", 30);
    const newer = await conversation(a, 1, "needs_staff", 4, "croissant-nya ada kacang ga? aku alergi");
    await conversation(a, 0, "active");
    await conversation(b, 0, "needs_staff", 3);
    const list = await listWaitingGuests(db, a.merchantId, null, NOW);
    expect(list.map((g) => g.id)).toEqual([newer, older]);
    expect(list[0]).toMatchObject({ snippet: "croissant-nya ada kacang ga? aku alergi", reason: "guest", storeName: expect.any(String) });
    expect(list[0].holdsUntil.getTime() - list[0].since.getTime()).toBe(12 * 60 * 60_000);
  });

  it("drops a guest staff held for more than 12 hours", async () => {
    const stale = await conversation(a, 0, "needs_staff", 13 * 60);
    expect((await listWaitingGuests(db, a.merchantId, null, NOW)).map((g) => g.id)).not.toContain(stale);
  });

  it("holds from the guest's last message, as the agent does: a guest who writes again stays listed", async () => {
    const again = await conversation(a, 0, "needs_staff", 20 * 60, "masih ada?", 5); // asked 20 hours ago, wrote 5 minutes ago
    const guest = (await listWaitingGuests(db, a.merchantId, null, NOW)).find((g) => g.id === again);
    expect(guest).toBeDefined();
    expect(guest!.holdsUntil.getTime()).toBe(ago(5).getTime() + 12 * 60 * 60_000);
    const quiet = await conversation(a, 0, "needs_staff", 5, "STAF", 13 * 60); // asked 5 minutes ago but silent for 13 hours: the hold is over
    expect((await listWaitingGuests(db, a.merchantId, null, NOW)).map((g) => g.id)).not.toContain(quiet);
  });

  it("stops at the limit so the card can say 50+", async () => {
    for (let i = 0; i < WAITING_LIMIT + 2; i++) await conversation(b, 1, "needs_staff", 2 + (i % 30));
    expect(await listWaitingGuests(db, b.merchantId, null, NOW)).toHaveLength(WAITING_LIMIT);
  });

  it("shows a person only the branches they reach", async () => {
    const mine = await listWaitingGuests(db, a.merchantId, new Set([a.storeIds[0]]), NOW);
    expect(mine.every((g) => g.storeId === a.storeIds[0])).toBe(true);
    expect(mine.length).toBeGreaterThan(0);
    expect(await listWaitingGuests(db, a.merchantId, new Set(), NOW)).toEqual([]);
  });

  it("hands a guest back: agent state, snippet and notice lock are cleared", async () => {
    const id = await conversation(a, 0, "needs_staff", 10);
    expect(await handBackToAgent(db, a.merchantId, null, id, NOW)).toBe(true);
    expect(await row(id)).toMatchObject({ agent_state: "active", needs_staff_reason: null, needs_staff_since: null, staff_notified_at: null, last_guest_snippet: null, unclear_streak: 0 });
    expect(await handBackToAgent(db, a.merchantId, null, id, NOW)).toBe(false); // twice: nothing left to do
  });

  it("will not hand back another merchant's guest or one in a branch the person does not reach", async () => {
    const theirs = await conversation(b, 0, "needs_staff", 10);
    expect(await handBackToAgent(db, a.merchantId, null, theirs, NOW)).toBe(false);
    expect((await row(theirs)).agent_state).toBe("needs_staff");
    const other = await conversation(a, 1, "needs_staff", 10);
    expect(await handBackToAgent(db, a.merchantId, new Set([a.storeIds[0]]), other, NOW)).toBe(false);
    expect(await handBackToAgent(db, a.merchantId, new Set(), other, NOW)).toBe(false);
    expect((await row(other)).agent_state).toBe("needs_staff");
  });

  it("keeps only the snippet and the number on the list, never the conversation's messages", async () => {
    const [guest] = await listWaitingGuests(db, a.merchantId, null, NOW);
    expect(Object.keys(guest).sort()).toEqual(["holdsUntil", "id", "peer", "reason", "since", "snippet", "storeId", "storeName"]);
    await sql`SELECT 1`.execute(db);
  });
});
