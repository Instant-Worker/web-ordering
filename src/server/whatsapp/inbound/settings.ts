import "server-only";
import { sql, type Kysely } from "kysely";
import { crmDb } from "@/server/crm/db";
import { ensureProgram } from "@/server/crm/program";
import type { DB } from "@/server/db/types";

/*
 * The merchant's side of the guest keywords (ADR-091, #745 part c): the switch "Balas pesan tamu di
 * WhatsApp" and the one number Ringkasan shows. The switch lives in `crm_programs.wa_replies_on`: off for
 * every merchant that had a programme before 3 Nov 2026, on for one created after.
 */

export async function waRepliesOn(db: Kysely<DB>, merchantId: string): Promise<boolean> {
  const row = await db.selectFrom("crm_programs").select("wa_replies_on").where("merchant_id", "=", merchantId).executeTakeFirst();
  return row?.wa_replies_on === true;
}

/** Turns the switch on or off. Makes the programme row first when CRM has none yet, so the answer is the same for every merchant. */
export async function setWaRepliesOn(db: Kysely<DB>, merchantId: string, on: boolean): Promise<void> {
  await ensureProgram(crmDb(db), merchantId);
  await db.updateTable("crm_programs").set({ wa_replies_on: on, updated_at: new Date() }).where("merchant_id", "=", merchantId).execute();
}

/** The answers that count as a guest's question (D19). A notice, BERHENTI, YA and LANJUT do not. */
export const QUESTION_KEYS = ["points", "stamps", "vouchers", "redeem", "help"] as const;

const ZONE = "Asia/Jakarta";

/**
 * "Pertanyaan lewat WhatsApp bulan ini" (D19): the questions this merchant's guests asked and got an
 * answer to since the first of the month in Jakarta, one per answered POIN, STEMPEL, VOUCHER, TUKAR or BANTUAN.
 * A test customer's questions are not counted. An answer that never left (a failed send, the daily cap)
 * is not an answer. A question put to the shared number counts for the merchant it was about, so a list
 * of merchants (still unanswered for any of them) counts for none until the guest picks one.
 */
export async function waQuestionsThisMonth(db: Kysely<DB>, merchantId: string, now: Date): Promise<number> {
  const row = await db
    .selectFrom("whatsapp_inbound_events as e")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("e.merchant_id", "=", merchantId)
    .where("e.reply_status", "=", "sent")
    .where("e.reply_key", "in", QUESTION_KEYS)
    .where(sql<boolean>`e.received_at >= (date_trunc('month', ${now}::timestamptz AT TIME ZONE ${ZONE}) AT TIME ZONE ${ZONE})`)
    .where(sql<boolean>`e.received_at <= ${now}`)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("crm_identities as i")
            .innerJoin("crm_customers as c", (join) => join.onRef("c.merchant_id", "=", "i.merchant_id").onRef("c.id", "=", "i.customer_id"))
            .select(sql`1`.as("one"))
            .where("i.merchant_id", "=", merchantId)
            .where("i.kind", "=", "phone")
            .whereRef("i.value", "=", "e.from_phone")
            .where("c.is_test", "=", true),
        ),
      ),
    )
    .executeTakeFirstOrThrow();
  return Number(row.count);
}
