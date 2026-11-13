import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getMerchantNumber, moveNumber, NUMBER_TAKEN, takenElsewhere, WaNumberError } from "./merchant-number";
import { syncNumberStatus, type WaSessionProvider } from "./session-provider";

/*
 * The merchant links its own number by scanning a QR code in Studio (ORD2-08 part e2). Every query is scoped by
 * `merchant_id`; the actions check `wa_order.manage` first. The session id and the QR stay on the server: Studio
 * gets a status and, while a scan is due, the picture.
 */

const UNAVAILABLE = "Kode QR belum bisa dibuat. Coba lagi sebentar lagi.";

/**
 * "Buat kode QR": from "requested" (or a number that dropped and lost its session) make a session and start it,
 * so the next status is "awaiting scan". From "disconnected" with its session still there, start that session again.
 */
export async function startOwnSession(db: Kysely<DB>, merchantId: string, provider: WaSessionProvider, now = new Date()): Promise<void> {
  const row = await db
    .selectFrom("merchant_wa_numbers as n")
    .leftJoin("whatsapp_channels as c", "c.id", "n.channel_id")
    .select(["n.status", "n.phone", "c.id as channel_id", "c.session_id"])
    .where("n.merchant_id", "=", merchantId)
    .executeTakeFirst();
  if (!row?.phone || (row.status !== "requested" && row.status !== "disconnected" && row.status !== "session_created")) {
    throw new WaNumberError("Minta nomor dulu, lalu buat kode QR.");
  }
  try {
    let sessionId = row.session_id;
    if (!sessionId) {
      // The unique index does not cover whatsapp_channels.phone: check again before a channel carries the number (merchant-number.ts).
      if (await takenElsewhere(db, merchantId, row.phone)) throw new WaNumberError(NUMBER_TAKEN, "phone");
      ({ sessionId } = await provider.createSession(row.phone));
      const channel = await db.insertInto("whatsapp_channels").values({ merchant_id: merchantId, session_id: sessionId, state: "pending", phone: row.phone }).returning("id").executeTakeFirstOrThrow();
      const target = row.status === "disconnected" ? "disconnected" : "session_created";
      // A disconnected number with no session keeps its status until the scan; the link to the new channel is all that changes.
      const linked =
        target === "disconnected"
          ? (await db.updateTable("merchant_wa_numbers").set({ channel_id: channel.id, updated_at: now }).where("merchant_id", "=", merchantId).where("status", "=", "disconnected").where("channel_id", "is", null).executeTakeFirst()).numUpdatedRows > BigInt(0)
          : await moveNumber(db, merchantId, "session_created", now, channel.id);
      if (!linked) {
        // A parallel tap won: drop this session and let theirs stand.
        await db.deleteFrom("whatsapp_channels").where("id", "=", channel.id).execute();
        await provider.deleteSession(sessionId).catch(() => undefined);
        return;
      }
    }
    await provider.start(sessionId);
    await syncNumberStatus(db, merchantId, provider, now);
  } catch (error) {
    if (error instanceof WaNumberError) throw error;
    // The provider's words may name the session; the merchant gets one sentence.
    throw new WaNumberError(UNAVAILABLE);
  }
}

export interface QrView {
  status: Awaited<ReturnType<typeof getMerchantNumber>>["status"];
  /** A PNG data URL while a scan is due, else null. */
  qr: string | null;
  /** The last check found the QR scanned with another phone than the one given. */
  wrongPhone: boolean;
}

/** What the QR panel polls: refresh the status from the session, then the picture while one is due. */
export async function ownSessionView(db: Kysely<DB>, merchantId: string, provider: WaSessionProvider, now = new Date()): Promise<QrView> {
  const synced = await syncNumberStatus(db, merchantId, provider, now);
  const { status } = await getMerchantNumber(db, merchantId);
  if (status !== "awaiting_scan") return { status, qr: null, wrongPhone: Boolean(synced.wrongPhone) };
  const row = await db
    .selectFrom("merchant_wa_numbers as n")
    .innerJoin("whatsapp_channels as c", "c.id", "n.channel_id")
    .select("c.session_id")
    .where("n.merchant_id", "=", merchantId)
    .executeTakeFirst();
  return { status, qr: row ? await provider.qr(row.session_id) : null, wrongPhone: false };
}
