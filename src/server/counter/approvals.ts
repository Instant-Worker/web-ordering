import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { consumeRate, rateAvailable, rateRule } from "@/server/limits";
import { percentOf } from "@/server/pricing/order-pricing";
import { APPROVAL_PERMISSION, checkPin, type ApprovalAction } from "@/server/staff/pin";

import { requirePermission, type CounterActor, type CounterDevice } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, TEST_ORDER_UNCHANGEABLE } from "./errors";

export { APPROVAL_PERMISSION, type ApprovalAction };

/*
 * Manager approval on Counter (#158, ADR-057). A cashier without the permission for a void, a cancel
 * or a discount asks a manager to enter their PIN on the device. The PIN is checked online only; a
 * right one gives a single-use approval, valid for 5 minutes, bound to this device, this cashier, this
 * order and exactly the change that was asked (`match`). The command that makes the change names the
 * approval and spends it in its own transaction, so a captured approval cannot be used twice or for
 * anything else. Staff who hold the permission themselves never need one, offline too.
 *
 * A discount over the store's limit typed into a new order (#281, ADR-070) is approved before the order
 * exists: the approval names the order id the app made for it (`new_order_id`), and `createOrder`
 * spends it in the transaction that writes the order, then sets `order_id` to that id.
 */


export const APPROVAL_TTL_MS = 5 * 60 * 1000;


/** What an approval covers. The command's own input is turned into the same shape and must equal it. */
export type ApprovalRequest =
  | { action: "void"; lines: readonly { itemId: string; qty: number }[] }
  | { action: "cancel" }
  | { action: "discount"; amount?: number; percent?: string };

export function approvalMatch(request: ApprovalRequest): Record<string, unknown> {
  if (request.action === "void") {
    const lines = request.lines.map((line) => ({ itemId: line.itemId.toLowerCase(), qty: line.qty }));
    return { lines: lines.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0)) };
  }
  if (request.action === "discount") {
    return request.percent !== undefined ? { percent: String(Number(request.percent)) } : { amount: request.amount ?? null };
  }
  return {};
}

/** JSON with object keys sorted: jsonb stores keys in its own order, so plain JSON.stringify differs. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const sameMatch = (a: unknown, b: unknown) => canonical(a) === canonical(b);

export const NO_MANAGER_PIN_MESSAGE = "Belum ada PIN manajer. Minta owner mengatur di Studio.";
/** Offline, a PIN cannot be checked; say what the cashier can do instead (owner decision, ADR-057). */
export const OFFLINE_APPROVAL_MESSAGE: Record<ApprovalAction, string> = {
  void: "Internet putus. Batal setelah dapur perlu manajer login di tablet ini, atau tunggu online.",
  cancel: "Internet putus. Membatalkan pesanan perlu manajer login di tablet ini, atau tunggu online.",
  discount: "Internet putus. Diskon ini perlu manajer login di tablet ini, atau tunggu online.",
};

export interface Approver {
  membershipId: string;
  name: string;
  roleName: string;
  /** While a run of wrong PINs keeps this manager's PIN shut. */
  lockedUntil: Date | null;
}

/**
 * Staff who can approve the action at the device's store: active, not disabled, with the action's
 * permission, reach to the store (no store rows means every store) and a PIN set.
 */
export async function listApprovers(
  db: Kysely<DB>,
  device: CounterDevice,
  action: ApprovalAction,
  now: Date,
  opts: { only?: string; withoutPin?: boolean } = {},
): Promise<Approver[]> {
  let query = db
    .selectFrom("memberships as ms")
    .innerJoin("users as u", "u.id", "ms.user_id")
    .innerJoin("roles as r", "r.id", "ms.role_id")
    .innerJoin("role_permissions as rp", (join) => join.onRef("rp.role_id", "=", "ms.role_id").on("rp.permission_code", "=", APPROVAL_PERMISSION[action]))
    .select(["ms.id", "u.full_name", "r.name as roleName", "ms.pin_locked_until"])
    .where("ms.merchant_id", "=", device.merchantId)
    .where("ms.status", "=", "active")
    .where("ms.is_platform_support", "=", false)
    .where("u.disabled_at", "is", null)
    .where((eb) =>
      eb.or([
        eb.not(eb.exists(eb.selectFrom("membership_stores as s").select("s.store_id").whereRef("s.membership_id", "=", "ms.id"))),
        eb.exists(
          eb.selectFrom("membership_stores as s").select("s.store_id").whereRef("s.membership_id", "=", "ms.id").where("s.store_id", "=", device.storeId),
        ),
      ]),
    )
    .orderBy("u.full_name");
  if (opts.only) query = query.where("ms.id", "=", opts.only);
  if (!opts.withoutPin) query = query.where("ms.pin_hash", "is not", null);
  const rows = await query.execute();
  return rows.map((row) => ({
    membershipId: row.id,
    name: row.full_name,
    roleName: row.roleName,
    lockedUntil: row.pin_locked_until && row.pin_locked_until > now ? row.pin_locked_until : null,
  }));
}

export interface ApprovalInput {
  managerId: string;
  pin: string;
  /** The order; with `newOrder`, the id the app made for an order it has not sent yet. */
  orderId: string;
  /** A discount for the order the cashier is still ringing up (#281): no order row exists yet. */
  newOrder?: boolean;
  /**
   * With `newOrder`: the cart subtotal the manager was shown, in rupiah. The approval is for that basket,
   * and `createOrder` refuses it for any other (review 5568534972 of #371): 50% of Rp40.000 is not 50%
   * of Rp400.000.
   */
  subtotal?: number;
  reason: string;
  request: ApprovalRequest;
}

/** What a manager is told when the id of the order being rung up is already taken. */
export const NEW_ORDER_ID_TAKEN_MESSAGE = "Id pesanan sudah dipakai.";

/**
 * The order an approval is asked for. For a new order, only a discount, only from a cashier who may
 * discount a new order at all (`createOrder` needs `order.discount`, so a PIN would be wasted), and
 * only while no order has that id.
 */
async function approvalTarget(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, input: ApprovalInput) {
  if (input.newOrder) {
    if (input.request.action !== "discount") {
      throw new CounterError("invalid_input", "Izin untuk pesanan baru hanya untuk diskon.", { field: "newOrder" });
    }
    requirePermission(actor, APPROVAL_PERMISSION.discount);
    if (input.subtotal === undefined || !Number.isSafeInteger(input.subtotal) || input.subtotal < 1) {
      throw new CounterError("invalid_input", "subtotal: wajib untuk diskon pesanan baru", { field: "subtotal" });
    }
    const taken = await db.selectFrom("orders").select("id").where("id", "=", input.orderId).executeTakeFirst();
    if (taken) throw new CounterError("conflict", NEW_ORDER_ID_TAKEN_MESSAGE, { orderId: input.orderId });
    return { orderId: null, newOrderId: input.orderId, subtotal: input.subtotal };
  }
  const order = await db
    .selectFrom("orders")
    .select(["id", "subtotal", "discount_total", "is_test"])
    .where("id", "=", input.orderId)
    .where("store_id", "=", device.storeId)
    .where("merchant_id", "=", device.merchantId)
    .executeTakeFirst();
  if (!order) throw new CounterError("not_found", "Pesanan tidak ditemukan.");
  // A test order is never changed, only deleted (ADR-058), so it needs no approval and leaves no PIN attempt.
  if (order.is_test) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  return { orderId: order.id, newOrderId: null, subtotal: Number(order.subtotal) };
}

type Outcome = "approved" | "wrong_pin" | "locked" | "no_pin" | "not_allowed" | "rate_limited";

function clock(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(at);
}

/** How long PIN attempts are kept: enough for the owner to ask who approved what (review of #213). */
export const ATTEMPT_RETENTION_DAYS = 90;

async function pruneAttempts(db: Kysely<DB>, deviceId: string, now: Date) {
  await db
    .deleteFrom("manager_pin_attempts")
    .where("device_id", "=", deviceId)
    .where("created_at", "<", new Date(now.getTime() - ATTEMPT_RETENTION_DAYS * 24 * 60 * 60 * 1000))
    .execute();
}

/**
 * Checks a manager's PIN for one stated change and, when it is right, records a single-use approval.
 * Every attempt is recorded, right or wrong, and committed before a refusal is thrown, so wrong PINs
 * always count. One device may get 20 PINs wrong in 15 minutes, across managers. Attempts older than
 * `ATTEMPT_RETENTION_DAYS` are pruned per device on each request, so requests that are never limited
 * (no PIN set, not a manager) cannot grow the table without bound.
 */
export async function requestApproval(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, input: ApprovalInput, now: Date) {
  const action = input.request.action;
  const order = await approvalTarget(db, device, actor, input);
  await pruneAttempts(db, device.id, now);

  const payload: Record<string, unknown> = { match: approvalMatch(input.request) };
  // A new order's subtotal is the cart the manager was shown; `createOrder` spends the approval only on it.
  if (order.newOrderId) payload.newOrder = true;
  if (input.request.action === "discount") {
    const subtotal = order.subtotal;
    const amount = input.request.percent !== undefined ? percentOf(subtotal, input.request.percent) : (input.request.amount ?? 0);
    // What the approval log shows: the rupiah and its share of the subtotal at the time it was asked.
    payload.amount = amount;
    payload.percentOfSubtotal = subtotal > 0 ? Math.round((amount * 1000) / subtotal) / 10 : null;
    payload.subtotal = subtotal;
  }

  const attempt = (trx: Kysely<DB>, outcome: Outcome, managerId: string | null) =>
    trx
      .insertInto("manager_pin_attempts")
      .values({
        merchant_id: device.merchantId,
        store_id: device.storeId,
        device_id: device.id,
        manager_id: managerId,
        requested_by: actor.membershipId,
        action,
        // No order row yet for a new order, and this column references one.
        order_id: order.orderId,
        outcome,
        created_at: now,
      })
      .execute();

  // Only tries that fail count towards the device's limit (review of #213): a busy till approving many
  // changes is not guessing PINs. The check reads, and a failure is recorded once its outcome is known.
  const rule = rateRule("manager_pin_device");
  if (!(await rateAvailable(db, "manager_pin_device", device.id, rule, now))) {
    await attempt(db, "rate_limited", null);
    throw new CounterError("rate_limited", "Terlalu banyak percobaan PIN di perangkat ini. Coba lagi 15 menit lagi.", { reason: "rate_limited" });
  }

  const result = await db.transaction().execute(async (trx) => {
    const [approver] = await listApprovers(trx, device, action, now, { only: input.managerId });
    if (!approver) {
      // Not allowed here at all, or allowed but without a PIN yet; say which, since the fix differs.
      const [allowed] = await listApprovers(trx, device, action, now, { only: input.managerId, withoutPin: true });
      const outcome: Outcome = allowed ? "no_pin" : "not_allowed";
      const known = await trx.selectFrom("memberships").select("id").where("id", "=", input.managerId).where("merchant_id", "=", device.merchantId).executeTakeFirst();
      await attempt(trx, outcome, known ? input.managerId : null);
      return { outcome } as const;
    }
    const check = await checkPin(trx, device.merchantId, approver.membershipId, input.pin, now);
    if (!check.ok) {
      await attempt(trx, check.reason, approver.membershipId);
      return { outcome: check.reason, approver, lockedUntil: check.lockedUntil, left: check.left } as const;
    }
    await attempt(trx, "approved", approver.membershipId);
    const row = await trx
      .insertInto("manager_approvals")
      .values({
        merchant_id: device.merchantId,
        store_id: device.storeId,
        device_id: device.id,
        action,
        order_id: order.orderId,
        new_order_id: order.newOrderId,
        payload: JSON.stringify(payload),
        reason: input.reason,
        requested_by: actor.membershipId,
        approved_by: approver.membershipId,
        created_at: now,
        expires_at: new Date(now.getTime() + APPROVAL_TTL_MS),
      })
      .returning(["id", "expires_at"])
      .executeTakeFirstOrThrow();
    return { outcome: "approved", approver, approvalId: row.id, expiresAt: row.expires_at } as const;
  });

  // Only a PIN typed against a manager who has one counts: `no_pin` and `not_allowed` never test a PIN,
  // and a store with no PIN set yet must not be told it typed too many. The read above and this record
  // are not one locked step, so a burst of parallel failures can pass the limit by a few; each of them
  // also spends one of that manager's 5 tries, so the PIN locks first. A soft ceiling, on purpose.
  if (result.outcome === "wrong_pin" || result.outcome === "locked") await consumeRate(db, "manager_pin_device", device.id, rule, now);

  switch (result.outcome) {
    case "approved":
      return { approvalId: result.approvalId, expiresAt: result.expiresAt, approvedBy: { membershipId: result.approver.membershipId, name: result.approver.name } };
    case "wrong_pin":
      throw new CounterError("forbidden", `PIN salah. Sisa ${result.left} kali coba.`, { reason: "wrong_pin", left: result.left });
    case "locked":
      throw new CounterError(
        "forbidden",
        `PIN ${result.approver.name} terkunci sampai ${clock(result.lockedUntil!, device.timezone)}. Minta manajer lain, atau tunggu.`,
        { reason: "locked", lockedUntil: result.lockedUntil },
      );
    case "no_pin":
      throw new CounterError("forbidden", "Manajer ini belum mengatur PIN. Atur di Studio, menu Staf & izin.", { reason: "no_pin" });
    default:
      throw new CounterError("forbidden", "Akun ini tidak bisa menyetujui tindakan ini di cabang ini.", { reason: "not_allowed" });
  }
}

export interface Authorization {
  /** The approval that was spent, or null when the cashier holds the permission. */
  approvalId: string | null;
  approvedBy: string | null;
}

/**
 * A cashier without `order.discount` needs a PIN for every discount, 20% too, so the over-limit
 * message ("Diskon di atas 20%…") would mislead them (QA round 1, QA-PIN-D07).
 */
export const DISCOUNT_NO_PERMISSION_MESSAGE = "Akun Anda tidak punya izin diskon, jadi setiap diskon perlu PIN manajer.";

/** A manager's approval for this order and cashier, but given for another action. */
export const APPROVAL_OTHER_ACTION_MESSAGE = "Izin manajer ini untuk tindakan lain. Minta lagi.";
/** A new order's discount PIN was given for another basket (review 5568534972 of #371). Quoted in docs/COUNTER_API.md. */
export const APPROVAL_BASKET_CHANGED_MESSAGE = "Isi pesanan berubah. Minta PIN lagi.";

/**
 * Lets a void, cancel or discount through: the cashier holds the permission, or names an unused,
 * unexpired approval for this device, cashier, order and exact change. The approval is marked used in
 * the command's transaction. Without either the refusal says what to do next: ask a manager (online),
 * have a manager sign in on this device (offline), or have the owner set a PIN (no manager has one).
 */
export async function authorize(
  ctx: CounterContext,
  orderId: string,
  request: ApprovalRequest,
  approvalId: string | undefined,
  /** Set when even a holder of the permission needs a PIN online (a discount over the store's limit). */
  overLimit?: { message: string; details: Record<string, unknown> },
  /**
   * `orderId` is the id of the order being written now, which the approval named before it existed
   * (#281), and `subtotal` is that order's: the approval must have been given for the same basket.
   */
  opts: { newOrder?: { subtotal: number } } = {},
): Promise<Authorization> {
  const permission = APPROVAL_PERMISSION[request.action];
  const holds = ctx.actor.permissions.has(permission);
  // A holder acts in their own name, offline too (owner decision, ADR-057); the command is logged and synced.
  if (holds && (!overLimit || ctx.offline)) return { approvalId: null, approvedBy: null };
  if (!approvalId) {
    if (ctx.offline) throw new CounterError("forbidden", OFFLINE_APPROVAL_MESSAGE[request.action], { permission, reason: "offline" });
    const approvers = await listApprovers(ctx.db, ctx.device, request.action, ctx.now);
    if (approvers.length === 0) throw new CounterError("forbidden", NO_MANAGER_PIN_MESSAGE, { permission, reason: "no_manager_pin" });
    // The limit is the reason only for a holder; without the permission every discount needs the PIN.
    if (overLimit && holds) throw new CounterError("forbidden", overLimit.message, { permission, reason: "approval_required", action: request.action, ...overLimit.details });
    const message = request.action === "discount" ? DISCOUNT_NO_PERMISSION_MESSAGE : "Butuh izin manajer.";
    throw new CounterError("forbidden", message, { permission, reason: "approval_required", action: request.action });
  }
  const approval = await ctx.db
    .selectFrom("manager_approvals")
    .select(["id", "action", "payload", "used_at", "expires_at", "approved_by"])
    .where("id", "=", approvalId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .where("device_id", "=", ctx.device.id)
    .where("requested_by", "=", ctx.actor.membershipId)
    .$call((q) => (opts.newOrder ? q.where("new_order_id", "=", orderId).where("order_id", "is", null) : q.where("order_id", "=", orderId)))
    .forUpdate()
    .executeTakeFirst();
  if (!approval) throw new CounterError("forbidden", "Izin manajer ini bukan untuk pesanan atau kasir ini.", { reason: "approval_invalid" });
  // The right order and cashier, given for another action (a void's PIN spent on a cancel): say so (QA of #235).
  if (approval.action !== request.action) throw new CounterError("forbidden", APPROVAL_OTHER_ACTION_MESSAGE, { reason: "approval_invalid" });
  if (approval.used_at) throw new CounterError("forbidden", "Izin manajer ini sudah dipakai. Minta lagi.", { reason: "approval_used" });
  if (approval.expires_at <= ctx.now) throw new CounterError("forbidden", "Izin manajer sudah lewat 5 menit. Minta lagi.", { reason: "approval_expired" });
  const payload = approval.payload as { match?: unknown; subtotal?: unknown } | null;
  if (!sameMatch(payload?.match, approvalMatch(request))) {
    throw new CounterError("forbidden", "Izin manajer untuk perubahan lain. Minta lagi untuk perubahan ini.", { reason: "approval_mismatch" });
  }
  // A percent of a new order is rupiah only against the basket the manager saw (review 5568534972 of #371).
  if (opts.newOrder && payload?.subtotal !== opts.newOrder.subtotal) {
    throw new CounterError("forbidden", APPROVAL_BASKET_CHANGED_MESSAGE, { reason: "approval_basket_changed" });
  }
  await ctx.db.updateTable("manager_approvals").set({ used_at: ctx.now }).where("id", "=", approval.id).where("used_at", "is", null).execute();
  return { approvalId: approval.id, approvedBy: approval.approved_by };
}

/**
 * Ties a new-order approval to the order once its row is written, in the same transaction (#281). The
 * log's rupiah and share were recorded when it was asked, against the same basket.
 */
export async function attachNewOrderApproval(ctx: CounterContext, approvalId: string, orderId: string) {
  await ctx.db
    .updateTable("manager_approvals")
    .set({ order_id: orderId })
    .where("id", "=", approvalId)
    .where("new_order_id", "=", orderId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .execute();
}
