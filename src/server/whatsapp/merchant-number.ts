import "server-only";
import type { Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import type { DB } from "@/server/db/types";
import { canMove, isNumberStatus, movesInto, type NumberMode, type NumberStatus } from "./number-status";
import type { WaSessionProvider } from "./session-provider";

/**
 * A merchant's own WhatsApp number (ADR-090 part e1, R-WA-16). Every query is scoped by `merchant_id`; the
 * page and the actions check `wa_order.manage` before calling. The view handed to Studio carries the number
 * and the status only: the OpenWA session behind it (`channel_id`, `session_id`) never leaves the server.
 */

export class WaNumberError extends Error {
  constructor(
    message: string,
    readonly field?: string,
    readonly kind: "input" | "rule" = "rule",
  ) {
    super(message);
  }
}

/** The one sentence for a taken number. It names no merchant and says nothing about who holds it. */
export const NUMBER_TAKEN = "Nomor ini tidak bisa dipakai. Coba nomor lain, atau hubungi tim Servana.";

export interface MerchantNumber {
  mode: NumberMode;
  status: NumberStatus;
  /** E.164, or null while the merchant uses the shared number. */
  phone: string | null;
  changedAt: Date;
}

const NONE: Omit<MerchantNumber, "changedAt"> = { mode: "shared", status: "not_requested", phone: null };

/** A merchant with no row uses the shared number. */
export async function getMerchantNumber(db: Kysely<DB>, merchantId: string): Promise<MerchantNumber> {
  const row = await db.selectFrom("merchant_wa_numbers").select(["mode", "status", "phone", "status_changed_at"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  if (!row || !isNumberStatus(row.status)) return { ...NONE, changedAt: new Date(0) };
  return { mode: row.mode === "own" ? "own" : "shared", status: row.status, phone: row.phone, changedAt: row.status_changed_at };
}

/** Whether a number is in use by anyone else: another merchant's request, or any channel of ours (including the shared one). */
export async function takenElsewhere(db: Kysely<DB>, merchantId: string, phone: string): Promise<boolean> {
  const [request, channel] = await Promise.all([
    db.selectFrom("merchant_wa_numbers").select("merchant_id").where("phone", "=", phone).where("merchant_id", "<>", merchantId).executeTakeFirst(),
    db
      .selectFrom("whatsapp_channels")
      .select("id")
      .where("phone", "=", phone)
      // The shared number always counts; another merchant's channel counts only while it is live, like the `whatsapp_channels_live_phone` index.
      .where((eb) => eb.or([eb("merchant_id", "is", null), eb.and([eb("merchant_id", "<>", merchantId), eb("state", "in", ["pending", "connected"])])]))
      .executeTakeFirst(),
  ]);
  return Boolean(request || channel);
}

/**
 * The merchant asks for its own number: "not requested" (or a request it is still editing) becomes
 * "requested". A number that is taken is refused with {@link NUMBER_TAKEN} and nothing else (R-WA-16).
 */
export async function requestOwnNumber(db: Kysely<DB>, merchantId: string, rawPhone: unknown, now = new Date()): Promise<void> {
  const phone = normalizePhone(typeof rawPhone === "string" ? rawPhone : null);
  if (!phone) throw new WaNumberError("Nomor WhatsApp tidak dikenali. Tulis seperti 0812 3456 7890.", "phone", "input");
  // Checked outside the transaction: it only gives the clear message early. The unique index is the guard against two saves at once.
  // It does not cover `whatsapp_channels.phone` (another table), so part e2, which writes a channel's phone, must run this check again.
  if (await takenElsewhere(db, merchantId, phone)) throw new WaNumberError(NUMBER_TAKEN, "phone");
  try {
    await db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom("merchant_wa_numbers").select("status").where("merchant_id", "=", merchantId).forUpdate().executeTakeFirst();
      if (!row) {
        await trx.insertInto("merchant_wa_numbers").values({ merchant_id: merchantId, mode: "own", status: "requested", phone, status_changed_at: now, updated_at: now }).execute();
        return;
      }
      if (row.status === "not_requested") {
        await trx.updateTable("merchant_wa_numbers").set({ mode: "own", status: "requested", phone, status_changed_at: now, updated_at: now }).where("merchant_id", "=", merchantId).execute();
      } else if (row.status === "requested") {
        // Still waiting for Servana: the merchant may correct a typo.
        await trx.updateTable("merchant_wa_numbers").set({ phone, updated_at: now }).where("merchant_id", "=", merchantId).where("status", "=", "requested").execute();
      } else if (row.status === "active") {
        // `cancelOwnNumber` refuses an active number too, so do not send the merchant to it.
        throw new WaNumberError("Nomor toko sedang aktif. Untuk mengganti nomor, hubungi tim Servana.");
      } else {
        throw new WaNumberError("Nomor toko sudah diminta. Batalkan permintaan dulu kalau mau mengganti nomor.");
      }
    });
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    // Only the phone index means "taken". The primary key is the same merchant saving twice at once (a double tap).
    if (code === "23505" && constraint === "merchant_wa_numbers_phone_uq") throw new WaNumberError(NUMBER_TAKEN, "phone");
    if (code === "23505" && constraint === "merchant_wa_numbers_pkey") {
      const now = await getMerchantNumber(db, merchantId);
      if (now.phone === phone) return; // the other tap saved this very number
      throw new WaNumberError("Nomor toko sudah diminta. Batalkan permintaan dulu kalau mau mengganti nomor.");
    }
    throw error;
  }
}

/**
 * One move of the machine, as one conditional update: it applies only if the row is still in a status the
 * move may start from, so two callers cannot both win and a stale screen cannot undo a newer state.
 * Returns whether this call made the move. Moving to "not requested" gives the number up.
 */
export async function moveNumber(db: Kysely<DB>, merchantId: string, to: NumberStatus, now = new Date(), channelId?: string | null): Promise<boolean> {
  const from = movesInto(to);
  if (from.length === 0) return false;
  const release = to === "not_requested";
  const result = await db
    .updateTable("merchant_wa_numbers")
    .set({
      status: to,
      status_changed_at: now,
      updated_at: now,
      ...(release ? { mode: "shared" as const, phone: null, channel_id: null } : { mode: "own" as const, ...(channelId !== undefined ? { channel_id: channelId } : {}) }),
    })
    .where("merchant_id", "=", merchantId)
    .where("status", "in", from)
    .where("status", "<>", to)
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

/**
 * The merchant gives up its request, or a number that dropped or was blocked, and goes back to the shared number.
 * With a session provider the session behind it is dropped too, so it stops using the server's memory.
 */
export async function cancelOwnNumber(db: Kysely<DB>, merchantId: string, now = new Date(), provider?: WaSessionProvider): Promise<void> {
  const current = await getMerchantNumber(db, merchantId);
  if (current.status === "not_requested") return;
  if (!canMove(current.status, "not_requested")) throw new WaNumberError("Nomor yang sedang aktif tidak bisa dibatalkan dari sini. Hubungi tim Servana.");
  const channel = await db
    .selectFrom("merchant_wa_numbers as n")
    .innerJoin("whatsapp_channels as c", "c.id", "n.channel_id")
    .select(["c.id", "c.session_id"])
    .where("n.merchant_id", "=", merchantId)
    .executeTakeFirst();
  if (!(await moveNumber(db, merchantId, "not_requested", now))) return;
  if (!channel) return;
  // The channel row stays: conversations and chat states of guests who wrote to this number point at it. A closed row frees the phone
  // (the live-phone index and `takenElsewhere` count only pending and connected channels), and a later request makes a new session.
  await db.updateTable("whatsapp_channels").set({ state: "disconnected", state_changed_at: now }).where("id", "=", channel.id).where("merchant_id", "=", merchantId).execute();
  await provider?.deleteSession(channel.session_id).catch(() => undefined);
}
