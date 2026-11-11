/**
 * The three majors the review of #576 named, each pinned by a test so a later change cannot quietly
 * bring them back.
 *
 *   1. a promo suppressed at dispatch must not spend a day's slot or push the gap out
 *   2. a promo must not go out after its voucher died, however long the queue took
 *   3. a failing verification code or owner summary must count in the number's hour, so promos pause
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import { type MessageSender, type OutgoingMessage } from "@/server/crm/sender";
import { waGuardConfig } from "@/server/crm/wa-guard";
import type { CrmTx } from "@/server/crm/db";
import { liveWhatsAppGuard, recordWhatsAppOutcome, takePromoTurn, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu, allWroteFirst } from "./crm-fixtures";

const T0 = new Date("2026-10-21T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

class Scripted implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("the guards stay honest under a long queue", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let promo: string;
  let seq = 0;
  let key = "";
  const guard = (): WhatsAppGuard => ({ config: waGuardConfig({}), senderKey: key, random: () => 0.5 });

  const guest = async () => {
    const phone = `+62812993${String(++seq).padStart(5, "0")}`;
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
    await recordConsent(crm, menu.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    await allWroteFirst(crm, T0);
    return { customerId, phone };
  };

  const queuePromo = async (who: { customerId: string; phone: string }, extra: Record<string, unknown> = {}) =>
    (
      await db
        .insertInto("crm_messages")
        .values({
          merchant_id: menu.merchantId,
          customer_id: who.customerId,
          template_id: promo,
          channel: "whatsapp",
          purpose: "marketing",
          dedupe_key: randomUUID(),
          to_address: who.phone,
          body: "Halo Kak Rani, ada kabar baru dari Nostro nih.",
          send_after: T0,
          ...extra,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  /** A voucher row, with the program it belongs to: crm_vouchers needs program_id and reason. */
  const makeVoucher = async (who: { customerId: string }, status: "active" | "expired", expiresAt: Date) => {
    const program = await crm
      .insertInto("crm_voucher_programs")
      .values({
        id: randomUUID(),
        merchant_id: menu.merchantId,
        name: `Program ${randomUUID().slice(0, 6)}`,
        discount_type: "amount",
        value: 10_000,
        max_discount: null,
        min_spend: 0,
        free_dish_id: null,
        valid_days: 14,
        is_active: true,
      } as never)
      .returning("id")
      .executeTakeFirstOrThrow();
    return (
      await crm
        .insertInto("crm_vouchers")
        .values({
          id: randomUUID(),
          merchant_id: menu.merchantId,
          program_id: program.id,
          customer_id: who.customerId,
          code: `K7PQ-${randomUUID().slice(0, 4).toUpperCase()}`,
          reason: "manual",
          status,
          expires_at: expiresAt,
        } as never)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  };

  const senderRow = () => db.selectFrom("crm_whatsapp_senders").selectAll().where("sender_key", "=", key).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro-guards");
    promo = await saveTemplate(crm, menu.merchantId, null, {
      name: "Promo WA", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}", providerTemplateName: null,
    });
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).execute();
  });

  beforeEach(async () => {
    await db.deleteFrom("crm_messages").execute();
    key = `session-${randomUUID()}`;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("does not spend a turn on a promo whose consent was withdrawn before dispatch", async () => {
    // Finding 1: taking the turn is what increments the day's count, and BERHENTI withdraws consent while
    // the campaign is still queued. Such a row provably never reaches WhatsApp, so it must not cost a slot.
    const who = await guest();
    const id = await queuePromo(who);
    await recordConsent(crm, menu.merchantId, who.customerId, "whatsapp", false, "unsubscribe", null, T0);

    const picked = await db.transaction().execute((trx) => takePromoTurn(trx as unknown as CrmTx, guard(), at(1)));
    expect(picked).toBeNull();
    const row = await senderRow();
    expect(row.promo_count).toBe(0);
    expect(row.next_promo_at).toBeNull();
    expect((await db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status).toBe("queued");
  });

  it("takes the turn once consent is back, so the guard is not a lockout", async () => {
    const who = await guest();
    const id = await queuePromo(who);
    expect(await db.transaction().execute((trx) => takePromoTurn(trx as unknown as CrmTx, guard(), at(1)))).toBe(id);
    expect((await senderRow()).promo_count).toBe(1);
  });

  it("suppresses a promo whose voucher expired while it waited in the queue", async () => {
    // Finding 2: the queue spans days under the warm-up limit, and nothing looked at the voucher again.
    const who = await guest();
    const voucherId = await makeVoucher(who, "expired", at(-60));
    const id = await queuePromo(who, { voucher_id: voucherId });

    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    const row = await db.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "suppressed", suppressed_reason: "voucher_unavailable" });
    expect(sender.sent).toHaveLength(0);
  });

  it("sends a promo whose voucher is still live", async () => {
    const who = await guest();
    const voucherId = await makeVoucher(who, "active", at(60 * 24 * 14));
    const id = await queuePromo(who, { voucher_id: voucherId });

    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    expect((await db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status).toBe("sent");
    expect(sender.sent).toHaveLength(1);
  });

  it("counts a failed verification code in the number's hour, so promos pause", async () => {
    // Finding 3: codes are the highest-volume WhatsApp traffic and skipped the guard entirely.
    const g = guard();
    // Five failures on a quiet hour is "most of a quiet hour's sends": that pauses promos for 60 minutes.
    for (let i = 0; i < 5; i += 1) await recordWhatsAppOutcome(crm, g, "failed", at(i));
    const state = await senderRow();
    expect(state.paused_reason).toBe("failure_rate");
    expect(state.paused_until).not.toBeNull();
    // And a promo cannot be taken while the pause runs.
    const who = await guest();
    await queuePromo(who);
    expect(await db.transaction().execute((trx) => takePromoTurn(trx as unknown as CrmTx, g, at(10)))).toBeNull();
  });

  it("has a live guard the OTP route and the owner summary can both use", () => {
    // The two paths that do not go through the queue need a guard object, and it only exists once OpenWA
    // can send: that is what makes counting their failures meaningful.
    expect(liveWhatsAppGuard({})).toBeNull();
    const configured = { OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "sesi-1" };
    expect(liveWhatsAppGuard(configured)).toMatchObject({ senderKey: "sesi-1" });
  });
});
