import type { Kysely } from "kysely";
import type { DB, Json } from "@/server/db/types";
import { checkOverduePayment } from "@/server/payments/online";
import type { CounterActor, CounterDevice } from "./auth";
import type { CounterContext } from "./context";
import { closeDay } from "./day-close";
import { CounterError } from "./errors";
import {
  array,
  boolean,
  date,
  dateTime,
  int,
  lazy,
  object,
  oneOf,
  optional,
  parse,
  mobilePhone,
  phone,
  positiveRupiah,
  quantity,
  rupiah,
  string,
  uuid,
  type Parser,
} from "./input";
import { updateKitchenStatus } from "./kitchen";
import { applyDiscount, cancelOrder, createOrder, deleteTestOrderAtCounter, removeDiscount, voidItems, type OptionInput } from "./orders";
import { takePayment } from "./payments";
import { loadPrintSettings } from "@/server/printing/settings";
import { trackCounterCommand, trackCounterCommandFailed } from "@/server/telemetry/counter";
import {
  claimPrintJob,
  printDocument,
  printKitchenTickets,
  printVoidTickets,
  withdrawVoidedKitchenLines,
  lockKitchenTicketsOf,
  recordOfflinePrint,
  reportPrintJob,
  resolvePrintJob,
  type PrintJobView,
} from "./printing";
import { PRINTER_ERROR_CODES } from "@/lib/printing/errors";
import { PRINTER_CONNECTIONS, PRINTER_DRIVERS } from "@/lib/printing/bridge";
import { PRINTER_ROLES } from "@/lib/printing/roles";
import { addCashMovement, closeShift, openShift } from "./shifts";
import { recordStockCount, recordStockMovement, updateStockSettings } from "./stock";
import { COUNTER_CHANNELS, savePrinter, setDishAvailability, setPrintRoutes, setStoreChannel, updateStoreConfig } from "./store-config";
import { resolveServiceRequest } from "./service-requests";
import { closeTableSession, moveTableSession, openTableSession, requestBill } from "./tables";
import { markReservation } from "@/server/reservations/counter";
import { sendReceiptAtCounter } from "@/server/receipts/counter";
import { applyBillVoucher, applyMemberVoucher, attachBillNumber, attachOrderNumber, redeemBillReward, redeemMemberReward, redeemWaCode } from "./member";

/*
 * Every write on Counter is a command with a device-generated id (ADR-017). Online, the endpoint turns
 * the request into a command; offline, the device queues commands and replays them in order through
 * sync. Both run here, one transaction per command, and the result is stored in `counter_commands`
 * so a replay returns it without doing anything again.
 */

interface CommandDef<T> {
  parse: Parser<T>;
  /** Commands that make no sense without a connection (e.g. printing through the server). */
  onlineOnly?: boolean;
  /** Table named in device_sync_rejects when an offline command is refused. */
  table: string;
  recordId: (input: T) => string | undefined;
  run: (ctx: CounterContext, input: T) => Promise<unknown>;
}

const define = <T>(parse: Parser<T>, def: Omit<CommandDef<T>, "parse">) => ({ parse, ...def }) as CommandDef<unknown>;

const reason = string({ max: 300 });
const note = optional(string({ max: 300 }));
const percent: Parser<string> = (value, path) => {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^\d{1,3}(\.\d{1,3})?$/.test(text)) {
    throw new CounterError("invalid_input", `${path}: harus persen, paling banyak 3 desimal`, { field: path });
  }
  return text;
};
const paperWidth: Parser<58 | 80> = (value, path) => {
  if (value !== 58 && value !== 80) throw new CounterError("invalid_input", `${path}: harus 58 atau 80`, { field: path });
  return value;
};

const optionInput: Parser<OptionInput> = object({
  id: uuid,
  optionId: uuid,
  qty: int({ min: 1, max: 20 }),
  note,
  unitPrice: optional(int({ min: -100_000_000, max: 100_000_000 })),
  options: optional(array(lazy(() => optionInput), { max: 50 })),
}) as Parser<OptionInput>;

const itemInput = object({
  id: uuid,
  dishId: uuid,
  qty: int({ min: 1, max: 999 }),
  note,
  unitPrice: optional(rupiah),
  options: optional(array(optionInput, { max: 50 })),
});

const discountInput = object({
  id: uuid,
  name: optional(string({ max: 80 })),
  amount: optional(positiveRupiah),
  percent: optional(percent),
  reason,
});

const chargeInput = object({
  ruleId: optional(uuid),
  type: string({ max: 40 }),
  code: string({ max: 40 }),
  name: string({ max: 80 }),
  sequence: int({ min: 0, max: 1000 }),
  base: oneOf(["subtotal", "after_discount", "running_total"] as const),
  rate: optional(string({ max: 8 })),
  baseAmount: rupiah,
  amount: rupiah,
  isInclusive: boolean,
});

const NO_PRINT: { printJob: PrintJobView | null; printError: string | null } = { printJob: null, printError: null };

/**
 * A print that rides on another command. The payment, bill or shift is already recorded, so a device
 * with no printer for the document must not undo it: the answer says why nothing printed instead.
 */
async function printAlongside(ctx: CounterContext, input: Parameters<typeof printDocument>[1]): Promise<typeof NO_PRINT> {
  try {
    return { printJob: await printDocument(ctx, input), printError: null };
  } catch (error) {
    if (error instanceof CounterError && error.details?.reason === "no_printer") return { printJob: null, printError: error.message };
    throw error;
  }
}

export const COMMANDS: Record<string, CommandDef<unknown>> = {
  "shift.open": define(object({ id: uuid, openingCash: rupiah, note }), {
    table: "cashier_shifts",
    recordId: (i) => i.id,
    run: openShift,
  }),
  "shift.close": define(object({ shiftId: uuid, countedCash: rupiah, note, print: optional(boolean) }), {
    table: "cashier_shifts",
    recordId: (i) => i.shiftId,
    run: async (ctx, input) => {
      const shift = await closeShift(ctx, input);
      const print = input.print && !ctx.offline ? await printAlongside(ctx, { kind: "shift_report", shiftId: input.shiftId }) : NO_PRINT;
      return { shift, ...print };
    },
  }),
  "cash_movement.create": define(object({ id: uuid, type: oneOf(["cash_in", "cash_out"] as const), amount: positiveRupiah, reason, shiftId: optional(uuid) }), {
    table: "cash_movements",
    recordId: (i) => i.id,
    run: addCashMovement,
  }),
  "order.create": define(object({
      id: uuid,
      channel: oneOf(["dine_in", "takeaway"] as const),
      tableSessionId: optional(uuid),
      guestCount: optional(int({ min: 1, max: 500 })),
      customerName: optional(string({ max: 80 })),
      customerPhone: optional(phone),
      notes: optional(string({ max: 500 })),
      items: array(itemInput, { min: 1, max: 200 }),
      discounts: optional(array(discountInput, { max: 5 })),
      approvalId: optional(uuid),
      expectedGrandTotal: optional(rupiah),
      offline: optional(
        object({
          orderSeq: int({ min: 1, max: 9999 }),
          charges: array(chargeInput, { max: 20 }),
          roundingAmount: int({ min: -1000, max: 1000 }),
          grandTotal: rupiah,
        }),
      ),
      printKitchen: optional(boolean),
      shiftId: optional(uuid),
      scheduledFor: optional(dateTime),
    }), {
    table: "orders",
    recordId: (i) => i.id,
    run: async (ctx, input) => {
      const { printKitchen, ...order } = input;
      const created = await createOrder(ctx, order);
      const kitchen = printKitchen !== false && !ctx.offline ? await printKitchenTickets(ctx, { orderId: input.id }) : null;
      return { order: created, printJobs: kitchen?.jobs ?? [], unroutedItemIds: kitchen?.unroutedItemIds ?? [] };
    },
  }),
  "order.void_items": define(
    object({
      orderId: uuid,
      itemIds: optional(array(uuid, { min: 1, max: 200 })),
      lines: optional(array(object({ itemId: uuid, qty: int({ min: 1, max: 9999 }), wasted: optional(boolean) }), { min: 1, max: 200 })),
      reason,
      wasted: optional(boolean),
      approvalId: optional(uuid),
    }),
    {
      table: "order_items",
      recordId: (i) => i.orderId,
      run: async (ctx, input) => {
        // The tickets' locks before the items', in the order a printer's claim takes them (review of #502).
        await lockKitchenTicketsOf(ctx, input.orderId);
        const { order, voidedItemIds, refunds } = await voidItems(ctx, input);
        // A queued kitchen ticket drops the voided lines first, so the kitchen hears only about food it got (#420).
        const toTell = await withdrawVoidedKitchenLines(ctx, { orderId: input.orderId, voidedItemIds });
        const printJobs = ctx.offline ? [] : await printVoidTickets(ctx, { orderId: input.orderId, itemIds: toTell, reason: input.reason });
        return { order, printJobs, refunds };
      },
    },
  ),
  "order.discount": define(object({ orderId: uuid, id: uuid, name: optional(string({ max: 80 })), amount: optional(positiveRupiah), percent: optional(percent), reason, approvalId: optional(uuid) }), {
    table: "order_discounts",
    recordId: (i) => i.id,
    run: applyDiscount,
  }),
  "order.remove_discount": define(object({ orderId: uuid, discountId: uuid }), {
    table: "order_discounts",
    recordId: (i) => i.discountId,
    run: removeDiscount,
  }),
  "order.cancel": define(
    object({
      orderId: uuid,
      reason,
      wasted: optional(boolean),
      lines: optional(array(object({ itemId: uuid, wasted: boolean }), { min: 1, max: 200 })),
      approvalId: optional(uuid),
    }),
    {
      table: "orders",
      recordId: (i) => i.orderId,
      run: async (ctx, input) => {
        await lockKitchenTicketsOf(ctx, input.orderId);
        const order = await cancelOrder(ctx, input);
        // A kitchen ticket still only queued for this order does not print (#420).
        await withdrawVoidedKitchenLines(ctx, { orderId: input.orderId, voidedItemIds: [] });
        return order;
      },
    },
  ),
  "order.delete_test": define(object({ orderId: uuid }), {
    onlineOnly: true,
    table: "orders",
    recordId: (i) => i.orderId,
    run: deleteTestOrderAtCounter,
  }),
  // "Kirim struk ke WA" on the Lunas screen (#402): the number for the receipt and the points.
  // `orderPhone`: to the number already on the order, which the till only sees masked (#606).
  "order.send_receipt": define(object({ orderId: uuid, phone: optional(mobilePhone), orderPhone: optional(boolean) }), {
    onlineOnly: true,
    table: "orders",
    recordId: (i) => i.orderId,
    run: (ctx, input) => sendReceiptAtCounter(ctx, input),
  }),
  // "Cari" in Pelanggan (#608): the looked-up number goes on the order for points and the receipt, with
  // no proof. Online only, like the lookup it follows.
  "order.customer_phone": define(object({ orderId: uuid, phone: mobilePhone, replace: optional(boolean) }), {
    onlineOnly: true,
    table: "orders",
    recordId: (i) => i.orderId,
    run: attachOrderNumber,
  }),
  // "Pakai" on a verified member's voucher (#403, ADR-077). Online only: the voucher is the CRM's.
  "order.member_voucher": define(object({ orderId: uuid, code: string({ min: 1, max: 40 }) }), {
    onlineOnly: true,
    table: "order_discounts",
    recordId: (i) => i.orderId,
    run: applyMemberVoucher,
  }),
  // "Tukar" on a reward: the points buy a voucher that goes on the order. `id` is the purchase's key.
  "order.member_reward": define(object({ orderId: uuid, id: uuid, programId: uuid }), {
    onlineOnly: true,
    table: "order_discounts",
    recordId: (i) => i.orderId,
    run: (ctx, input) => redeemMemberReward(ctx, { orderId: input.orderId, programId: input.programId, idempotencyKey: `counter:${input.id}` }),
  }),
  // "Pakai" on the code a guest made over WhatsApp (#745 part d2): the code proves the number and names the reward.
  "order.wa_code": define(object({ orderId: uuid, code: string({ min: 4, max: 16 }) }), {
    onlineOnly: true,
    table: "order_discounts",
    recordId: (i) => i.orderId,
    run: redeemWaCode,
  }),
  // The same three on a table bill (#611, ADR-081): one number, one voucher per payment.
  "table_session.customer_phone": define(object({ tableSessionId: uuid, phone: mobilePhone, replace: optional(boolean) }), {
    onlineOnly: true,
    table: "table_sessions",
    recordId: (i) => i.tableSessionId,
    run: attachBillNumber,
  }),
  "table_session.member_voucher": define(object({ tableSessionId: uuid, code: string({ min: 1, max: 40 }) }), {
    onlineOnly: true,
    table: "order_discounts",
    recordId: (i) => i.tableSessionId,
    run: applyBillVoucher,
  }),
  "table_session.member_reward": define(object({ tableSessionId: uuid, id: uuid, programId: uuid }), {
    onlineOnly: true,
    table: "order_discounts",
    recordId: (i) => i.tableSessionId,
    run: (ctx, input) => redeemBillReward(ctx, { tableSessionId: input.tableSessionId, programId: input.programId, idempotencyKey: `counter:${input.id}` }),
  }),
  "payment.create": define(object({
      id: uuid,
      orderId: optional(uuid),
      tableSessionId: optional(uuid),
      method: string({ max: 40 }),
      amount: positiveRupiah,
      tendered: optional(positiveRupiah),
      referenceNo: optional(string({ max: 64 })),
      edcTerminalId: optional(uuid),
      cardLast4: optional(string({ max: 4 })),
      confirmDuplicateReference: optional(boolean),
      printReceipt: optional(boolean),
      shiftId: optional(uuid),
    }), {
    table: "payments",
    recordId: (i) => i.id,
    run: async (ctx, input) => {
      const { printReceipt, ...payment } = input;
      const result = await takePayment(ctx, payment);
      let print: typeof NO_PRINT & { printSkipped?: "takeaway_receipt_off" } = NO_PRINT;
      if (printReceipt && !ctx.offline) {
        if (!payment.orderId) print = await printAlongside(ctx, { kind: "bill", tableSessionId: payment.tableSessionId });
        // The store may print no receipt for takeaway (Studio, #122). Decided here, not on the device,
        // so an older Counter build follows it too; the answer says why nothing printed.
        else if (result.order?.channel === "takeaway" && !(await loadPrintSettings(ctx.db, ctx.device.merchantId, ctx.device.storeId)).takeawayReceipt) {
          print = { ...NO_PRINT, printSkipped: "takeaway_receipt_off" };
        } else print = await printAlongside(ctx, { kind: "receipt", orderId: payment.orderId });
      }
      return { ...result, ...print };
    },
  }),
  "table_session.open": define(object({ id: uuid, tableId: uuid, guestCount: optional(int({ min: 1, max: 500 })) }), {
    table: "table_sessions",
    recordId: (i) => i.id,
    run: openTableSession,
  }),
  "table_session.move": define(object({ tableSessionId: uuid, toTableId: uuid }), {
    table: "table_sessions",
    recordId: (i) => i.tableSessionId,
    run: moveTableSession,
  }),
  "table_session.request_bill": define(object({ tableSessionId: uuid, print: optional(boolean) }), {
    table: "table_sessions",
    recordId: (i) => i.tableSessionId,
    run: async (ctx, input) => {
      const tableSession = await requestBill(ctx, input);
      const print = input.print && !ctx.offline ? await printAlongside(ctx, { kind: "bill", tableSessionId: input.tableSessionId }) : NO_PRINT;
      return { tableSession, ...print };
    },
  }),
  "table_session.close": define(object({ tableSessionId: uuid, reason: optional(reason) }), {
    table: "table_sessions",
    recordId: (i) => i.tableSessionId,
    run: closeTableSession,
  }),
  "reservation.mark": define(object({ reservationId: uuid, outcome: oneOf(["arrived", "no_show"] as const) }), {
    onlineOnly: true,
    table: "reservations",
    recordId: (i) => i.reservationId,
    run: markReservation,
  }),
  "service_request.resolve": define(object({ requestId: uuid }), {
    onlineOnly: true,
    table: "table_service_requests",
    recordId: (i) => i.requestId,
    run: resolveServiceRequest,
  }),
  "kitchen.update": define(object({ itemIds: array(uuid, { min: 1, max: 200 }), status: oneOf(["preparing", "ready", "served"] as const) }), {
    table: "order_items",
    recordId: (i) => i.itemIds[0],
    run: updateKitchenStatus,
  }),
  "stock.movement": define(object({
      id: uuid,
      dishId: uuid,
      type: oneOf(["stock_in", "stock_out", "waste", "adjustment"] as const),
      qty: quantity({ allowNegative: true }),
      reason: optional(reason),
      unitCost: optional(rupiah),
    }), {
    table: "stock_movements",
    recordId: (i) => i.id,
    run: recordStockMovement,
  }),
  "stock.count": define(object({ id: uuid, dishId: uuid, countedQty: quantity({ allowZero: true }), reason: optional(reason) }), {
    table: "stock_movements",
    recordId: (i) => i.id,
    run: recordStockCount,
  }),
  "stock.settings": define(object({ dishId: uuid, lowStockAt: optional(quantity({ allowZero: true })), autoSoldOut: optional(boolean) }), {
    onlineOnly: true,
    table: "store_stock",
    recordId: (i) => i.dishId,
    run: updateStockSettings,
  }),
  "print.kitchen": define(object({ orderId: uuid, reprint: optional(boolean) }), {
    onlineOnly: true,
    table: "print_jobs",
    recordId: (i) => i.orderId,
    run: printKitchenTickets,
  }),
  "print.document": define(object({
      kind: oneOf(["receipt", "bill", "table_qr", "shift_report", "table_checker"] as const),
      orderId: optional(uuid),
      tableSessionId: optional(uuid),
      tableId: optional(uuid),
      shiftId: optional(uuid),
      printerId: optional(uuid),
      reprint: optional(boolean),
    }), {
    onlineOnly: true,
    table: "print_jobs",
    recordId: () => undefined,
    run: printDocument,
  }),
  "print.claim": define(object({ jobId: uuid, manual: optional(boolean) }), {
    onlineOnly: true,
    table: "print_jobs",
    recordId: (i) => i.jobId,
    run: claimPrintJob,
  }),
  "print.status": define(object({
      jobId: uuid,
      attempt: int({ min: 1, max: 10_000 }),
      outcome: oneOf(["printed", "failed", "uncertain"] as const),
      errorCode: optional(oneOf(PRINTER_ERROR_CODES)),
      error: optional(string({ max: 300 })),
    }), {
    table: "print_jobs",
    recordId: (i) => i.jobId,
    run: reportPrintJob,
  }),
  "print.resolve": define(object({ jobId: uuid, outcome: oneOf(["printed", "reprint", "cancel", "move"] as const), printerId: optional(uuid) }), {
    table: "print_jobs",
    recordId: (i) => i.jobId,
    run: resolvePrintJob,
  }),
  "print.record": define(object({
      id: uuid,
      printerId: uuid,
      type: oneOf(["receipt", "kitchen_ticket", "bill", "table_qr", "shift_report", "void_ticket"] as const),
      orderId: optional(uuid),
      tableSessionId: optional(uuid),
      tableId: optional(uuid),
      shiftId: optional(uuid),
      /** Kitchen tickets: the top-level items the ticket carried. */
      itemIds: optional(array(uuid, { min: 1, max: 200 })),
      isReprint: boolean,
      status: oneOf(["printed", "failed"] as const),
      errorCode: optional(oneOf(PRINTER_ERROR_CODES)),
      error: optional(string({ max: 300 })),
    }), {
    table: "print_jobs",
    recordId: (i) => i.id,
    run: async (ctx, input) => {
      if (!ctx.offline) throw new CounterError("invalid_input", "print.record hanya untuk cetakan offline lewat sinkron.");
      return recordOfflinePrint(ctx, input);
    },
  }),
  "store.update": define(object({
      isPaused: optional(boolean),
      pausedUntil: optional(dateTime),
      receiptFooter: optional(string({ min: 0, max: 300 })),
    }), {
    onlineOnly: true,
    table: "store_settings",
    recordId: () => undefined,
    run: updateStoreConfig,
  }),
  "store.channel": define(object({ channel: oneOf(COUNTER_CHANNELS), isEnabled: boolean }), {
    onlineOnly: true,
    table: "store_channels",
    recordId: () => undefined,
    run: setStoreChannel,
  }),
  "dish.availability": define(object({ dishId: uuid, isAvailable: boolean, channels: optional(array(oneOf(["dine_in", "takeaway", "delivery"] as const), { min: 1, max: 3 })) }), {
    table: "store_dish_prices",
    recordId: (i) => i.dishId,
    run: setDishAvailability,
  }),
  "printer.save": define(object({
      id: uuid,
      name: string({ max: 60 }),
      role: oneOf(PRINTER_ROLES),
      driver: oneOf(PRINTER_DRIVERS),
      connection: oneOf(PRINTER_CONNECTIONS),
      address: optional(string({ max: 100 })),
      paperWidthMm: paperWidth,
      copies: int({ min: 1, max: 5 }),
      isActive: boolean,
      onThisDevice: boolean,
      opensDrawer: optional(boolean),
      acceptUnconfirmed: optional(boolean),
    }), {
    onlineOnly: true,
    table: "printers",
    recordId: (i) => i.id,
    run: savePrinter,
  }),
  "printer.routes": define(object({ printerId: uuid, categoryIds: array(uuid, { max: 200 }), dishIds: array(uuid, { max: 500 }) }), {
    onlineOnly: true,
    table: "print_routes",
    recordId: (i) => i.printerId,
    run: setPrintRoutes,
  }),
  "day.close": define(object({ businessDate: optional(date), note: optional(string({ max: 300 })), allowOpenShifts: optional(boolean) }), {
    onlineOnly: true,
    table: "daily_closings",
    recordId: () => undefined,
    run: closeDay,
  }),
};

export interface CommandEnvelope {
  commandId: string;
  type: string;
  payload: unknown;
}

export type CommandOutcome = { status: "applied" | "replayed"; result: unknown };

export interface RunOptions {
  device: CounterDevice;
  actor: CounterActor;
  now: Date;
  offline: boolean;
  deviceCreatedAt: Date | null;
  syncRunId: string | null;
  orderBaseUrl: string | null;
}

/**
 * Runs one command in its own transaction, or returns the stored result when the id was seen before.
 * Two copies racing each other end the same way: the loser hits a unique key the winner wrote, its
 * transaction rolls back, and it returns the winner's result.
 */
export async function runCommand(db: Kysely<DB>, command: CommandEnvelope, options: RunOptions): Promise<CommandOutcome> {
  try {
    const outcome = await applyCommand(db, command, options);
    if (outcome.status === "applied") trackCounterCommand(command.type, command.payload, options);
    return outcome;
  } catch (error) {
    trackCounterCommandFailed(command.type, error, options);
    throw error;
  }
}

/** Commands that take money for an order or change it (see online-payment.ts). */
const ONLINE_PAYMENT_CHECK = new Set([
  "payment.create",
  "order.void_items",
  "order.discount",
  "order.remove_discount",
  "order.member_voucher",
  "order.member_reward",
  "order.wa_code",
  "order.cancel",
  // Changes no total, but a guest who paid online in time has completed the order, which locks its
  // number (Hermes 5606931757, 2): ask the gateway first so the refusal is the true one.
  "order.customer_phone",
]);

async function applyCommand(db: Kysely<DB>, command: CommandEnvelope, options: RunOptions): Promise<CommandOutcome> {
  const def = COMMANDS[command.type];
  if (!def) throw new CounterError("invalid_input", `type: perintah ${command.type} tidak dikenal`);
  if (options.offline && def.onlineOnly) throw new CounterError("unprocessable", `Perintah ${command.type} hanya bisa saat online.`);

  const replay = await findStored(db, command, options.device.id);
  if (replay) return replay;

  const input = parse(def.parse, command.payload);
  // An order a guest was paying online whose payment is past its time: ask the gateway first, in its
  // own transaction, so a payment the guest completed is recorded even if this command is refused.
  const orderId = ONLINE_PAYMENT_CHECK.has(command.type) ? (input as { orderId?: string }).orderId : undefined;
  if (orderId && !options.offline) await checkOverduePayment(db, options.device.merchantId, orderId, {}, options.now);
  try {
    return await db.transaction().execute(async (trx) => {
      const ctx: CounterContext = {
        db: trx,
        device: options.device,
        actor: options.actor,
        now: options.now,
        at: options.deviceCreatedAt ?? options.now,
        offline: options.offline,
        orderBaseUrl: options.orderBaseUrl,
      };
      const result = (await def.run(ctx, input)) ?? null;
      await trx
        .insertInto("counter_commands")
        .values({
          id: command.commandId,
          device_id: options.device.id,
          membership_id: options.actor.membershipId,
          type: command.type,
          device_created_at: options.deviceCreatedAt,
          sync_run_id: options.syncRunId,
          result: JSON.stringify(result) as unknown as Json,
          received_at: options.now,
        })
        .execute();
      return { status: "applied" as const, result: JSON.parse(JSON.stringify(result)) as unknown };
    });
  } catch (error) {
    // A copy of this command that ran at the same time may have won, and its rows made ours fail
    // (a unique key, "table taken", "already paid"). Once it has committed, its answer is the answer.
    const stored = await findStored(db, command, options.device.id);
    if (stored) return stored;
    throw error;
  }
}

async function findStored(db: Kysely<DB>, command: CommandEnvelope, deviceId: string): Promise<CommandOutcome | null> {
  const stored = await db
    .selectFrom("counter_commands")
    .select(["type", "device_id", "result"])
    .where("id", "=", command.commandId)
    .executeTakeFirst();
  if (!stored) return null;
  if (stored.device_id !== deviceId || stored.type !== command.type) {
    throw new CounterError("conflict", "Id perintah sudah dipakai untuk perintah lain.", { commandId: command.commandId });
  }
  return { status: "replayed", result: stored.result };
}

export function tableForCommand(type: string): string {
  return COMMANDS[type]?.table ?? "unknown";
}

export function recordIdForCommand(type: string, payload: unknown): string | undefined {
  const def = COMMANDS[type];
  if (!def) return undefined;
  try {
    return def.recordId(parse(def.parse, payload));
  } catch {
    return undefined;
  }
}
