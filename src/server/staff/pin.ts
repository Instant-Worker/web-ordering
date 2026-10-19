import "server-only";
import type { Kysely } from "kysely";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { StaffError } from "./staff";

/*
 * A staff member's approval PIN (#158, ADR-057). Each staff member sets their own in Studio while
 * signed in; Counter only checks it, online (`src/server/counter/approvals.ts`). Hashed with scrypt
 * and a salt like a password; never logged or returned. Five wrong PINs in a row lock it for 15
 * minutes; a right one resets the count.
 */

export type ApprovalAction = "void" | "cancel" | "discount";

/**
 * What a manager approves on Counter, and the permission that lets a cashier do it without one. A
 * cancel of an order the kitchen has follows the item rule (#363, PM decision): it is a void of every
 * line, so it takes `order.void`, not `order.cancel`. The starter Kasir role holds `order.cancel`,
 * which now only shows the cancel button and deletes test orders; before, it skipped the PIN.
 */
export const APPROVAL_PERMISSION: Record<ApprovalAction, string> = {
  void: "order.void",
  cancel: "order.void",
  discount: "order.discount",
};

export const PIN_LENGTH = 6;
export const PIN_MAX_FAILURES = 5;
export const PIN_LOCK_MS = 15 * 60 * 1000;

/** Six digits, not one digit repeated and not a straight run up or down ("123456", "987654"). */
export function pinProblem(pin: string): string | null {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)) return `PIN harus ${PIN_LENGTH} angka.`;
  const digits = [...pin].map(Number);
  if (digits.every((d) => d === digits[0])) return "PIN terlalu mudah ditebak. Jangan pakai angka yang sama semua.";
  const steps = digits.slice(1).map((d, i) => d - digits[i]);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return "PIN terlalu mudah ditebak. Jangan pakai angka berurutan.";
  return null;
}

export interface PinStatus {
  set: boolean;
  setAt: Date | null;
  lockedUntil: Date | null;
}

export async function getPinStatus(db: Kysely<DB>, merchantId: string, membershipId: string, now = new Date()): Promise<PinStatus> {
  const row = await db
    .selectFrom("memberships")
    .select(["pin_hash", "pin_set_at", "pin_locked_until"])
    .where("id", "=", membershipId)
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  const locked = row?.pin_locked_until && row.pin_locked_until > now ? row.pin_locked_until : null;
  return { set: Boolean(row?.pin_hash), setAt: row?.pin_set_at ?? null, lockedUntil: locked };
}

/** Sets or changes the signed-in staff member's own PIN. A platform admin has no membership and no PIN. */
export async function setOwnPin(db: Kysely<DB>, actor: Actor, pin: string, confirm: string, now = new Date()): Promise<void> {
  if (!actor.membershipId) throw new StaffError("Admin platform tidak punya PIN persetujuan.");
  const problem = pinProblem(pin);
  if (problem) throw new StaffError(problem);
  if (pin !== confirm) throw new StaffError("Ulangi PIN yang sama.");
  const hash = await hashPassword(pin);
  const updated = await db
    .updateTable("memberships")
    .set({ pin_hash: hash, pin_set_at: now, pin_failed_count: 0, pin_locked_until: null })
    .where("id", "=", actor.membershipId)
    .where("merchant_id", "=", actor.merchantId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) throw new StaffError("Akun Anda tidak aktif di merchant ini.");
  await audit(db, actor, "memberships.pin", actor.membershipId, null, { set_at: now.toISOString() });
}

export type PinCheck = { ok: true } | { ok: false; reason: "no_pin" | "locked" | "wrong_pin"; lockedUntil?: Date; left?: number };

/**
 * Checks a manager's PIN and counts the result: a wrong PIN adds one failure and locks the PIN at the
 * fifth; a right one resets the count. The row is locked for the check, so two devices racing on the
 * last attempt cannot both get through. The caller runs this in its own transaction and commits it
 * whatever the answer, so failures are never rolled back.
 */
export async function checkPin(db: Kysely<DB>, merchantId: string, membershipId: string, pin: string, now: Date): Promise<PinCheck> {
  const row = await db
    .selectFrom("memberships")
    .select(["pin_hash", "pin_failed_count", "pin_locked_until"])
    .where("id", "=", membershipId)
    .where("merchant_id", "=", merchantId)
    .forUpdate()
    .executeTakeFirst();
  if (!row?.pin_hash) return { ok: false, reason: "no_pin" };
  if (row.pin_locked_until && row.pin_locked_until > now) return { ok: false, reason: "locked", lockedUntil: row.pin_locked_until };
  if (await verifyPassword(pin, row.pin_hash)) {
    await db.updateTable("memberships").set({ pin_failed_count: 0, pin_locked_until: null }).where("id", "=", membershipId).execute();
    return { ok: true };
  }
  // A lock that has run out starts a fresh count.
  const failures = (row.pin_locked_until ? 0 : row.pin_failed_count) + 1;
  const lockedUntil = failures >= PIN_MAX_FAILURES ? new Date(now.getTime() + PIN_LOCK_MS) : null;
  await db
    .updateTable("memberships")
    .set({ pin_failed_count: lockedUntil ? 0 : failures, pin_locked_until: lockedUntil })
    .where("id", "=", membershipId)
    .execute();
  return lockedUntil ? { ok: false, reason: "locked", lockedUntil } : { ok: false, reason: "wrong_pin", left: PIN_MAX_FAILURES - failures };
}
