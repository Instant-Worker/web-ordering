import { sql } from "kysely";
import { commitOrderLoyalty } from "@/server/crm-bridge/holds";
import { takeOrderIngredients } from "@/server/costing/deduction";
import { keptAmount, takeOrderStock } from "@/server/payments/settlement";
import { lockKey, requirePermission } from "./auth";
import { requireShift, type CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import {
  refuseWhileCounterQrisOpen,
  refuseWhilePayingOnline,
} from "./online-payment";
import { getOrder, setOrderStatus } from "./orders";
import { queueCashierRecord } from "@/server/payments/pay/cashier";
import { printKitchenTickets } from "./printing";
import { recountClosedShift } from "./shifts";
import { getTableSession } from "./tables";

/*
 * Payments taken at the counter without a payment gateway: cash, and cards on a standalone EDC whose
 * approval code the cashier types in. One order or table bill can take several payments (split bill:
 * equal shares, by item or any amounts); it is paid when they add up to its total. QRIS and e-wallets
 * need the gateway and are not taken here, and nothing is taken while the guest has an online payment
 * open for the order (online-payment.ts).
 */

export interface PaymentInput {
  id: string;
  orderId?: string;
  tableSessionId?: string;
  method: string;
  amount: number;
  /** Cash handed over; the change is worked out from it. */
  tendered?: number;
  /** EDC approval code. */
  referenceNo?: string;
  /** The store's EDC machine the card went through (ADR-055). */
  edcTerminalId?: string;
  /** Last four digits of the card, optional. */
  cardLast4?: string;
  /** The cashier saw the warning that this approval code was already used and takes it anyway. */
  confirmDuplicateReference?: boolean;
  /** The shift the payment was taken in; see requireShift. */
  shiftId?: string;
}

async function loadMethod(ctx: CounterContext, code: string) {
  const method = await ctx.db
    .selectFrom("merchant_payment_methods as m")
    .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
    .select([
      "m.id",
      "m.integration_id",
      "m.is_enabled",
      "p.type",
      "p.is_active",
      "p.code",
    ])
    .where("m.merchant_id", "=", ctx.device.merchantId)
    .where("m.payment_method_code", "=", code)
    .executeTakeFirst();
  if (!method || !method.is_enabled || !method.is_active) {
    throw new CounterError(
      "unprocessable",
      "Metode bayar ini belum aktif untuk merchant.",
      { method: code },
    );
  }
  if (
    method.integration_id ||
    !["cash", "card_present"].includes(method.type)
  ) {
    throw new CounterError(
      "unprocessable",
      "Metode ini lewat gateway pembayaran dan belum bisa diterima di kasir.",
      { method: code },
    );
  }
  // A store with its own list only takes what is on it, and a row limited to sources must include Counter.
  const storeRows = await ctx.db
    .selectFrom("store_payment_methods")
    .select([
      "merchant_payment_method_id",
      "is_enabled",
      "sources",
      "min_amount",
      "max_amount",
    ])
    .where("store_id", "=", ctx.device.storeId)
    .execute();
  let range: { min: number | null; max: number | null } = {
    min: null,
    max: null,
  };
  if (storeRows.length) {
    const row = storeRows.find(
      (r) => r.merchant_payment_method_id === method.id,
    );
    if (!row?.is_enabled || (row.sources && !row.sources.includes("console"))) {
      throw new CounterError(
        "unprocessable",
        "Metode bayar ini tidak aktif di toko ini.",
        { method: code },
      );
    }
    range = {
      min: row.min_amount === null ? null : Number(row.min_amount),
      max: row.max_amount === null ? null : Number(row.max_amount),
    };
  }
  return { ...method, range };
}

const TEST_ORDER_UNPAID =
  "Pesanan uji tidak dibayar. Hapus pesanan ini setelah selesai mencoba.";

/** Whether a table bill holds a test order: such a bill takes no money (ADR-058, #512). */
async function billHoldsTestOrder(ctx: CounterContext, sessionId: string) {
  const row = await ctx.db
    .selectFrom("orders")
    .select("id")
    .where("table_session_id", "=", sessionId)
    .where("store_id", "=", ctx.device.storeId)
    .where("is_test", "=", true)
    .executeTakeFirst();
  return Boolean(row);
}

export async function takePayment(ctx: CounterContext, input: PaymentInput) {
  requirePermission(ctx.actor, "payment.take");
  if (Boolean(input.orderId) === Boolean(input.tableSessionId)) {
    throw new CounterError(
      "invalid_input",
      "Isi orderId atau tableSessionId, salah satu.",
    );
  }
  const shift = await requireShift(ctx, input.shiftId);
  const method = await loadMethod(ctx, input.method);
  if (method.type === "cash") {
    if (input.referenceNo)
      throw new CounterError("invalid_input", "referenceNo: hanya untuk EDC");
    if (input.tendered !== undefined && input.tendered < input.amount) {
      throw new CounterError(
        "unprocessable",
        "Uang diterima kurang dari jumlah bayar.",
      );
    }
  } else {
    if (!input.referenceNo)
      throw new CounterError(
        "invalid_input",
        "referenceNo: kode approval EDC wajib diisi",
      );
    if (input.tendered !== undefined)
      throw new CounterError("invalid_input", "tendered: hanya untuk tunai");
  }
  if (
    method.type !== "card_present" &&
    (input.edcTerminalId || input.cardLast4)
  )
    throw new CounterError(
      "invalid_input",
      "edcTerminalId, cardLast4: hanya untuk EDC",
    );
  if (input.cardLast4 !== undefined && !/^\d{4}$/.test(input.cardLast4)) {
    // Offline the card was charged already: an unreadable last four is dropped rather than the sale refused.
    if (!ctx.offline)
      throw new CounterError("invalid_input", "cardLast4: harus 4 angka", {
        field: "cardLast4",
      });
    input = { ...input, cardLast4: undefined };
  }
  // An approval code is 4 to 8 letters or digits, kept in capitals (ADR-055). Offline the card was charged
  // already, so an older build's code is kept as typed.
  if (method.type === "card_present" && !ctx.offline) {
    const code = (input.referenceNo ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code))
      throw new CounterError(
        "invalid_input",
        "referenceNo: kode approval 4 sampai 8 huruf atau angka",
        { field: "referenceNo" },
      );
    input = { ...input, referenceNo: code };
  }
  const edcTerminalId =
    method.type === "card_present"
      ? await resolveEdcTerminal(ctx, input.edcTerminalId)
      : null;
  if (
    method.type === "card_present" &&
    !ctx.offline &&
    !input.confirmDuplicateReference
  )
    await warnReusedApproval(
      ctx,
      input.referenceNo!,
      edcTerminalId,
      shift.businessDate,
    );

  // The range set for this method in Studio applies to each payment, so a split can bring a part into
  // range. The minimum is checked below, once the balance is known.
  checkMethodRange(method.range, input.amount);

  const target = input.orderId
    ? { kind: "order" as const, id: input.orderId }
    : { kind: "session" as const, id: input.tableSessionId! };
  // No money is taken for a test order, or for a table bill holding one (ADR-058, #512); the database refuses both too (0048, 0087).
  if (input.orderId) {
    const order = await ctx.db
      .selectFrom("orders")
      .select("is_test")
      .where("id", "=", input.orderId)
      .where("merchant_id", "=", ctx.device.merchantId)
      .executeTakeFirst();
    if (order?.is_test)
      throw new CounterError("invalid_state", TEST_ORDER_UNPAID, {
        reason: "test_order",
      });
  } else if (await billHoldsTestOrder(ctx, input.tableSessionId!)) {
    throw new CounterError("invalid_state", TEST_ORDER_UNPAID, {
      reason: "test_order",
    });
  }
  await lockKey(ctx.db, `${target.kind}:${target.id}`);
  const { grandTotal, paid } = await balance(ctx, target);
  const outstanding = grandTotal - paid;
  if (outstanding <= 0)
    throw new CounterError("invalid_state", "Tagihan ini sudah lunas.", {
      outstanding: 0,
    });
  if (input.amount > outstanding) {
    throw new CounterError(
      "unprocessable",
      "Jumlah bayar melebihi sisa tagihan.",
      { outstanding },
    );
  }
  checkMethodRange(method.range, input.amount, outstanding);

  await ctx.db
    .insertInto("payments")
    .values({
      id: input.id,
      order_id: input.orderId ?? null,
      table_session_id: input.tableSessionId ?? null,
      merchant_payment_method_id: method.id,
      amount: input.amount,
      amount_tendered:
        method.type === "cash" ? (input.tendered ?? input.amount) : null,
      reference_no: input.referenceNo ?? null,
      edc_terminal_id: edcTerminalId,
      card_last4: input.cardLast4 ?? null,
      status: "paid",
      // The payment id is its idempotency key: a replay of the same payment cannot be stored twice.
      idempotency_key: `counter:${input.id}`,
      device_id: ctx.device.id,
      shift_id: shift.id,
      received_by: ctx.actor.membershipId,
      paid_at: ctx.at,
      created_at: ctx.at,
      device_created_at: ctx.offline ? ctx.at : null,
      synced_at: ctx.offline ? ctx.now : null,
    })
    .execute();

  // A merchant on Servana Pay has this money recorded there too; the tick sends it (pay/cashier.ts).
  await queueCashierRecord(ctx.db, {
    paymentId: input.id,
    merchantId: ctx.device.merchantId,
    storeId: ctx.device.storeId,
    amount: input.amount,
    confirmedBy: ctx.actor.fullName,
    now: ctx.at,
  });

  if (paid + input.amount === grandTotal) await settle(ctx, target);
  if (shift.status === "closed")
    await recountClosedShift(
      ctx.db,
      ctx.device.storeId,
      shift.id,
      ctx.device.merchantId,
    );
  return paymentResult(ctx, target, input.id);
}

/**
 * The EDC machine of a card payment. A machine of another store is always refused. Online, a store
 * that lists machines needs one, and an active one. Offline the card was charged already, so a
 * replay keeps a machine switched off since, and one from an older Counter build may have none.
 */
async function resolveEdcTerminal(
  ctx: CounterContext,
  terminalId: string | undefined,
): Promise<string | null> {
  if (terminalId) {
    const terminal = await ctx.db
      .selectFrom("store_edc_terminals")
      .select(["id", "is_active"])
      .where("id", "=", terminalId)
      .where("merchant_id", "=", ctx.device.merchantId)
      .where("store_id", "=", ctx.device.storeId)
      .executeTakeFirst();
    if (!terminal)
      throw new CounterError(
        "unprocessable",
        "Mesin EDC ini tidak terdaftar di toko ini.",
        { reason: "edc_terminal_unknown" },
      );
    if (!terminal.is_active && !ctx.offline) {
      throw new CounterError(
        "unprocessable",
        "Mesin EDC ini sudah dinonaktifkan di Studio. Pilih mesin lain.",
        { reason: "edc_terminal_inactive" },
      );
    }
    return terminal.id;
  }
  if (ctx.offline) return null;
  const listed = await ctx.db
    .selectFrom("store_edc_terminals")
    .select("id")
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .where("is_active", "=", true)
    .executeTakeFirst();
  if (listed)
    throw new CounterError(
      "invalid_input",
      "edcTerminalId: pilih mesin EDC yang dipakai",
      { field: "edcTerminalId", reason: "edc_terminal_required" },
    );
  return null;
}

/**
 * An approval code is printed once per card transaction, so the same code on the same machine on one
 * business day (the shift's, as Counter attributes money) is usually a slip read twice. The cashier is warned and may take it anyway (two cards can share
 * a code across machines or days). Online only: offline the card was charged already.
 */
async function warnReusedApproval(
  ctx: CounterContext,
  referenceNo: string,
  edcTerminalId: string | null,
  businessDate: string,
) {
  const used = await ctx.db
    .selectFrom("payments as p")
    .innerJoin("cashier_shifts as s", "s.id", "p.shift_id")
    .select("p.id")
    .where("s.store_id", "=", ctx.device.storeId)
    .where("p.status", "=", "paid")
    .where("p.integration_id", "is", null)
    .where(
      sql<boolean>`upper(btrim(p.reference_no)) = upper(btrim(${referenceNo}))`,
    )
    .where(
      sql<boolean>`p.edc_terminal_id IS NOT DISTINCT FROM ${edcTerminalId}::uuid`,
    )
    .where(sql<boolean>`s.business_date = ${businessDate}::date`)
    .executeTakeFirst();
  if (used) {
    throw new CounterError(
      "invalid_state",
      "Kode approval ini sudah dipakai untuk pembayaran lain hari ini di mesin yang sama. Periksa struk EDC; kalau memang benar, terima tetap.",
      {
        reason: "edc_reference_used",
      },
    );
  }
}

export async function balance(
  ctx: CounterContext,
  target: { kind: "order" | "session"; id: string },
) {
  if (target.kind === "order") {
    const order = await ctx.db
      .selectFrom("orders")
      .select([
        "id",
        "status",
        "payment_status",
        "grand_total",
        "table_session_id",
      ])
      .where("id", "=", target.id)
      .where("store_id", "=", ctx.device.storeId)
      .where("merchant_id", "=", ctx.device.merchantId)
      // Row lock: an item edit or void updates this row, so it waits until this payment commits.
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw notFound("Pesanan");
    if (order.table_session_id)
      throw new CounterError(
        "unprocessable",
        "Pesanan ini masuk bill meja; bayar lewat bill meja.",
      );
    if (order.status === "cancelled" || order.status === "expired")
      throw new CounterError("invalid_state", "Pesanan ini sudah dibatalkan.");
    // Under the order's row lock, which opening an online payment takes too, so the two cannot cross.
    await refuseWhilePayingOnline(ctx, order.id);
    return {
      grandTotal: Number(order.grand_total),
      paid: await paidAmount(ctx, "order_id", order.id),
    };
  }
  const session = await ctx.db
    .selectFrom("table_sessions")
    .select(["id", "status", "grand_total"])
    .where("id", "=", target.id)
    .where("store_id", "=", ctx.device.storeId)
    // The same row lock Counter and QR orders take before adding a round, so a new order cannot land
    // between reading the total and closing the bill.
    .forUpdate()
    .executeTakeFirst();
  if (!session) throw notFound("Bill meja");
  if (session.status !== "open" && session.status !== "bill_requested") {
    throw new CounterError("invalid_state", "Bill meja ini sudah ditutup.", {
      status: session.status,
    });
  }
  // A bill holding a test order takes no money (ADR-058), as a test order on its own does: a cash,
  // card or QRIS payment through the bill is refused here, before any QRIS code is made, and the
  // payments trigger refuses the row too (0087, #512).
  if (await billHoldsTestOrder(ctx, session.id))
    throw new CounterError("invalid_state", TEST_ORDER_UNPAID, {
      reason: "test_order",
    });
  await refuseWhileCounterQrisOpen(ctx, "table_session_id", session.id);
  return {
    grandTotal: Number(session.grand_total),
    paid: await paidAmount(ctx, "table_session_id", session.id),
  };
}

export async function paidAmount(
  ctx: CounterContext,
  column: "order_id" | "table_session_id",
  id: string,
) {
  // Net of refunds: a gateway payment flagged for a refund pays only what it keeps.
  const rows = await ctx.db
    .selectFrom("payments")
    .select(keptAmount("payments").as("kept"))
    .where(column, "=", id)
    .where("status", "=", "paid")
    .execute();
  return rows.reduce((sum, row) => sum + Number(row.kept), 0);
}

/** Fully paid: the order (or every order on the bill) becomes paid, completes if everything was served, and may go to the POS. */
export async function settle(
  ctx: CounterContext,
  target: { kind: "order" | "session"; id: string },
) {
  if (target.kind === "session") {
    // The bill's number goes on its live orders with no number of their own, before they complete and earn
    // (#611, ADR-081), with its origin: a number the cashier gave the bill stays the cashier's, so a QR
    // round gets no automatic web struk from it; one the guest proved stays proven (Hermes on #652).
    await ctx.db
      .updateTable("orders")
      .set({
        customer_phone: sql<string>`(SELECT customer_phone FROM table_sessions WHERE id = ${target.id})`,
        customer_phone_origin: sql<string>`(SELECT customer_phone_origin FROM table_sessions WHERE id = ${target.id})`,
      })
      .where("table_session_id", "=", target.id)
      .where("customer_phone", "is", null)
      .where("is_test", "=", false)
      .where("status", "not in", ["cancelled", "expired"])
      .where(
        sql<boolean>`EXISTS (SELECT 1 FROM table_sessions WHERE id = ${target.id} AND customer_phone IS NOT NULL)`,
      )
      .execute();
  }
  const orders = await ctx.db
    .selectFrom("orders")
    .select(["id", "status"])
    .where(target.kind === "order" ? "id" : "table_session_id", "=", target.id)
    .where("status", "not in", ["cancelled", "expired"])
    .execute();
  for (const order of orders) {
    await ctx.db
      .updateTable("orders")
      .set({ payment_status: "paid", paid_at: ctx.at })
      .where("id", "=", order.id)
      .execute();
    // Paid: a voucher or points held at checkout become final here, in the payment's transaction
    // (ADR-035). This includes a pay-first order whose online payment the counter ended.
    await commitOrderLoyalty(ctx.db, ctx.device.merchantId, order.id, ctx.at);
    // A guest order waiting for this payment goes to the kitchen now (R-ORD-5-04, #442).
    const released = await releaseAwaitingKitchen(ctx, order.id);
    // An order placed earlier took its ingredients then; this takes them for one paid first (ADR-051).
    await takeOrderIngredients(ctx.db, ctx.device.merchantId, order.id);
    if (released) await printKitchenTickets(ctx, { orderId: order.id });
    let status = order.status;
    if (status === "pending_payment") {
      // A guest meant to pay this online and did not (the payment ended past its time); paid here, it
      // goes to the kitchen as a paid online order would: placed, its stock taken, tickets queued.
      await setOrderStatus(ctx, order.id, status, "placed", "Dibayar di kasir");
      await takeOrderStock(ctx.db, order.id);
      await printKitchenTickets(ctx, { orderId: order.id });
      status = "placed";
    }
    if (await allServed(ctx, order.id))
      await setOrderStatus(
        ctx,
        order.id,
        status,
        "completed",
        "Lunas dan sudah diantar",
      );
  }
  if (target.kind === "session") {
    await ctx.db
      .updateTable("table_sessions")
      .set({ status: "paid" })
      .where("id", "=", target.id)
      .execute();
  }
}

/**
 * A guest order paid per order at the counter reaches the kitchen once it is paid in full (R-ORD-5-04,
 * #442, amending ADR-028): placement saved it with `kitchen_awaits_payment` and no tickets, stock,
 * ingredients or POS job. The payment that settles it releases it here, once: clearing the flag is the
 * claim, in one statement, so a second settle (a counter QRIS confirmation racing a status check, a
 * replay) finds nothing to release and takes no stock twice. The caller then takes the ingredients,
 * queues the tickets and the POS push, which are idempotent on their own.
 *
 * `kitchen_released_at` is when the items reach the kitchen, on the server's clock: the PIN-free
 * correction window runs from it (#301, voids.ts). A scheduled order whose release time is still ahead
 * keeps waiting for the tick (ADR-043), which stamps it then.
 */
export async function releaseAwaitingKitchen(
  ctx: CounterContext,
  orderId: string,
): Promise<boolean> {
  const claimed = await ctx.db
    .updateTable("orders")
    .set({
      kitchen_awaits_payment: false,
      kitchen_released_at: sql<Date | null>`CASE WHEN kitchen_release_at IS NULL OR kitchen_release_at <= ${ctx.now} THEN ${ctx.now}::timestamptz END`,
    })
    .where("id", "=", orderId)
    .where("kitchen_awaits_payment", "=", true)
    .returning("id")
    .executeTakeFirst();
  if (!claimed) return false;
  // Paid, so its dish stock goes now; the guest has paid, so a shortfall never refuses it.
  await takeOrderStock(ctx.db, orderId);
  return true;
}

async function allServed(
  ctx: CounterContext,
  orderId: string,
): Promise<boolean> {
  const pending = await ctx.db
    .selectFrom("order_items")
    .select("id")
    .where("order_id", "=", orderId)
    .where("depth", "=", 0)
    .where("kitchen_status", "not in", ["served", "cancelled"])
    .executeTakeFirst();
  return !pending;
}

export async function paymentResult(
  ctx: CounterContext,
  target: { kind: "order" | "session"; id: string },
  paymentId: string,
) {
  const payment = await ctx.db
    .selectFrom("payments")
    .select([
      "id",
      "amount",
      "amount_tendered",
      "change_amount",
      "reference_no",
      "edc_terminal_id",
    ])
    .where("id", "=", paymentId)
    .executeTakeFirstOrThrow();
  return {
    payment: {
      id: payment.id,
      amount: Number(payment.amount),
      tendered:
        payment.amount_tendered === null
          ? null
          : Number(payment.amount_tendered),
      change:
        payment.change_amount === null ? null : Number(payment.change_amount),
      referenceNo: payment.reference_no,
      edcTerminalId: payment.edc_terminal_id,
    },
    order:
      target.kind === "order"
        ? await getOrder(ctx.db, ctx.device.storeId, target.id, ctx.now)
        : null,
    tableSession:
      target.kind === "session"
        ? await getTableSession(ctx.db, ctx.device.storeId, target.id, ctx.now)
        : null,
  };
}

/** Counter payment methods the store takes, for the pay screen. */
export async function listCounterPaymentMethods(
  ctx: Pick<CounterContext, "db" | "device">,
) {
  const [methods, storeRows] = await Promise.all([
    ctx.db
      .selectFrom("merchant_payment_methods as m")
      .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
      .select(["m.id", "p.code", "p.display_name", "p.type"])
      .where("m.merchant_id", "=", ctx.device.merchantId)
      .where("m.is_enabled", "=", true)
      .where("p.is_active", "=", true)
      .where("m.integration_id", "is", null)
      .where("p.type", "in", ["cash", "card_present"])
      // Cash first, then cards.
      .orderBy(sql`p.type <> 'cash'`)
      .orderBy("p.code")
      .execute(),
    ctx.db
      .selectFrom("store_payment_methods")
      .select([
        "merchant_payment_method_id",
        "is_enabled",
        "sources",
        "sort_order",
        "min_amount",
        "max_amount",
      ])
      .where("store_id", "=", ctx.device.storeId)
      .execute(),
  ]);
  const withRows = methods.map((m) => ({
    m,
    row: storeRows.find((r) => r.merchant_payment_method_id === m.id),
  }));
  const usable = storeRows.length
    ? withRows
        .filter(
          ({ row }) =>
            row?.is_enabled &&
            (!row.sources || row.sources.includes("console")),
        )
        .sort((a, b) => (a.row?.sort_order ?? 0) - (b.row?.sort_order ?? 0))
    : withRows;
  // The range lets the pay screen warn before the cashier tries; the last payment of a bill may go below the minimum.
  return usable.map(({ m, row }) => ({
    code: m.code,
    name: m.display_name,
    type: m.type,
    needsReference: m.type === "card_present",
    minAmount: row?.min_amount == null ? null : Number(row.min_amount),
    maxAmount: row?.max_amount == null ? null : Number(row.max_amount),
  }));
}

const rupiah = (amount: number) => `Rp${amount.toLocaleString("id-ID")}`;

/**
 * The range set for a method in Studio, for every counter payment: cash, card and QRIS (review of #194).
 * The maximum always applies; the minimum once the outstanding amount is known, and never to a payment
 * that clears the bill, or the last part of a split could not be paid with this method at all.
 */
export function checkMethodRange(
  range: { min: number | null; max: number | null },
  amount: number,
  outstanding?: number,
) {
  if (range.max !== null && amount > range.max) {
    throw new CounterError(
      "unprocessable",
      `Pembayaran dengan metode ini maksimal ${rupiah(range.max)}.`,
      { max: range.max },
    );
  }
  if (
    outstanding !== undefined &&
    range.min !== null &&
    amount < range.min &&
    amount !== outstanding
  ) {
    throw new CounterError(
      "unprocessable",
      `Pembayaran dengan metode ini minimal ${rupiah(range.min)}.`,
      { min: range.min, outstanding },
    );
  }
}
