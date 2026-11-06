import { endPaymentForCounter, keptAmount } from "@/server/payments/settlement";
import { sql, type Kysely } from "kysely";

import type { DB, Json } from "@/server/db/types";
import { firstDishOverLimit } from "@/lib/ordering/dish-limit";
import { readFormAnswers } from "@/lib/ordering/forms";
import { takeOrderIngredients } from "@/server/costing/deduction";
import { maskPhone } from "@/server/crm/contact";
import { releaseOrderLoyalty } from "@/server/crm-bridge/holds";
import { scheduleForStore } from "@/server/order/schedule";
import { deleteTestOrder, recomputeTableSession } from "@/server/order/test-orders";
import { enqueueOrderPush } from "@/server/pos/jobs";
import {
  computeOrderTotals,
  percentOf,
  type AppliedCharge,
  type ChargeRuleInput,
  type OrderTotals,
  type TotalRounding,
} from "@/server/pricing/order-pricing";
import { loadStorePricing } from "@/server/pricing/store-pricing";
import { attachNewOrderApproval, authorize, type Authorization } from "./approvals";
import { lockKey, requirePermission } from "./auth";
import { dishPrice, isDishAvailable, loadCatalog, optionPrice, type Catalog, type CatalogDish } from "./catalog";
import { businessDate, loadStoreRuntime, requireShift, type CounterContext, type StoreRuntime } from "./context";
import { CounterError, TEST_ORDER_UNCHANGEABLE, notFound } from "./errors";
import { recordCustomerNumberEvent, recordMemberVoucherEvent } from "./member-events";
import { businessDateAt } from "./time";
import { blockError, counterQrisBlock, payingOnlineBlock, refuseWhileCounterQrisOpen, type ChangeBlock } from "./online-payment";
import { recordSaleStock } from "./stock";
import { flagForPos, isPaid, overpaid, paymentTarget, refundOverpayment, refundPinRule, type RefundView } from "./refunds";
import { releaseIfNothingDue } from "./nothing-due";
import { nothingDue } from "@/lib/ordering/nothing-due";
import { kitchenHasItem, normalizeVoidLines, pinFreeVoid, setVoidApproval, voidLines, type VoidLine } from "./voids";
import { formatPercent } from "@/lib/counter/percent";

// The bill's totals are written in one place, which leaves test orders out (#521).
export { recomputeTableSession };

/*
 * Orders taken on Servana Counter. The device sends dish and customization option ids with its own
 * uuids for the order and every line; the server checks the customization rules against the menu in
 * the database, prices the order, numbers it and records stock. An order the cashier enters goes to
 * the kitchen at once (`placed`) and is paid at the counter or on the table's bill, so the POS push
 * rule for `pay_at_counter` applies (CLAUDE.md).
 */

export interface OptionInput {
  id: string;
  optionId: string;
  /** Per unit of the line it belongs to. */
  qty: number;
  note?: string;
  /** Offline only: the price the device charged for one unit. */
  unitPrice?: number;
  options?: OptionInput[];
}

export interface ItemInput {
  id: string;
  dishId: string;
  qty: number;
  note?: string;
  /** The price the device charged for one unit, sent offline; and for an open-price dish, the price the cashier typed. */
  unitPrice?: number;
  options?: OptionInput[];
}

export interface DiscountInput {
  id: string;
  name?: string;
  amount?: number;
  /** Percentage of the subtotal, up to three decimals, e.g. "10" or "12.5". */
  percent?: string;
  reason: string;
}

export interface OfflineTotalsInput {
  orderSeq: number;
  /** What the device worked out. The server prices the charges with the store's own rules. */
  charges: {
    ruleId?: string;
    type: string;
    code: string;
    name: string;
    sequence: number;
    base: ChargeRuleInput["base"];
    rate?: string;
    baseAmount: number;
    amount: number;
    isInclusive: boolean;
  }[];
  roundingAmount: number;
  grandTotal: number;
}

export interface CreateOrderInput {
  id: string;
  channel: string;
  tableSessionId?: string;
  guestCount?: number;
  customerName?: string;
  /** E.164; CRM credits the order's points to the member with this number. */
  customerPhone?: string;
  notes?: string;
  items: ItemInput[];
  discounts?: DiscountInput[];
  /**
   * A manager's approval for a discount over the store's limit, asked for this order's `id` before the
   * order existed (`POST approvals` with `newOrder`, #281). Spent only online and only when needed.
   */
  approvalId?: string;
  /** The total the cashier saw; a different server total is refused so nobody is charged a surprise. */
  expectedGrandTotal?: number;
  offline?: OfflineTotalsInput;
  /** The shift the sale was made in. Offline it may have been closed before the sale reached the server. */
  shiftId?: string;
  /**
   * Pickup time of a scheduled takeaway order (ADR-043), one of the store's offered slots. The kitchen
   * ticket and POS push then wait until the store's kitchen lead before it, as for a guest's order.
   */
  scheduledFor?: Date;
}

export interface OrderLine {
  id: string;
  parentId: string | null;
  optionId: string | null;
  depth: number;
  dishId: string;
  name: string;
  groupName: string | null;
  sku: string | null;
  plu: string | null;
  serverUnitPrice: number;
  unitPrice: number;
  qty: number;
  lineTotal: number;
  note: string | null;
  sortOrder: number;
  taxCategoryId: string | null;
  /** An open-price dish's range when sold: the unit price is the one the cashier typed. Null otherwise. */
  openPrice: { min: number; max: number } | null;
}

/** An open-price line whose price lies outside the dish's range: only an offline sale can have one. */
export const outsideOpenPrice = (unitPrice: number, range: { min: number; max: number } | null) =>
  range !== null && (unitPrice < range.min || unitPrice > range.max);

export const COUNTER_CHANNELS = ["dine_in", "takeaway"] as const;

const idr = (amount: number) => `Rp${amount.toLocaleString("id-ID")}`;

/**
 * Checks the items against the menu (customization eligibility, min/max per group, max qty per
 * option, depth) and returns one line per order item row, parents first. Online, every dish and
 * option must be sellable now; offline, the sale already happened, so only the structure is checked.
 * An open-price dish takes the price the cashier typed, checked against its range online; where open
 * prices are not allowed (Servana Order), the dish is refused.
 */
export function buildOrderLines(
  catalog: Catalog,
  channel: string,
  items: readonly ItemInput[],
  opts: { offline: boolean; maxDepth: number; allowNotes: boolean; allowOpenPrice: boolean },
): OrderLine[] {
  const lines: OrderLine[] = [];
  const seenIds = new Set<string>();
  const problem = (message: string, details: Record<string, unknown>) => new CounterError("unprocessable", message, details);

  const claimLineId = (id: string) => {
    if (seenIds.has(id)) throw problem("Id baris pesanan dipakai dua kali.", { lineId: id });
    seenIds.add(id);
  };
  const note = (value: string | undefined) => {
    if (value && !opts.allowNotes) throw problem("Cabang ini tidak menerima catatan per item.", {});
    return value ?? null;
  };
  const unitPriceOf = (serverPrice: number, devicePrice: number | undefined, lineId: string) => {
    if (!opts.offline) return serverPrice;
    if (devicePrice === undefined) throw problem("Pesanan offline wajib menyertakan harga dari perangkat.", { lineId });
    return devicePrice;
  };
  const typedPrice = (dish: CatalogDish, range: { min: number; max: number }, item: ItemInput) => {
    const details = { lineId: item.id, dishId: dish.id };
    const price = item.unitPrice;
    if (price === undefined) throw problem(`Isi harga ${dish.name}.`, details);
    if (!Number.isSafeInteger(price) || price < 0) throw problem(`Harga ${dish.name} harus rupiah bulat.`, details);
    // Offline the sale already happened at this price, as with every other dish's price: it is kept,
    // and `createOrder` flags a price outside the range for the manager.
    if (!opts.offline && outsideOpenPrice(price, range)) {
      throw problem(`Harga ${dish.name} antara ${idr(range.min)} dan ${idr(range.max)}.`, { ...details, ...range, unitPrice: price });
    }
    return price;
  };

  const addOptions = (parent: OrderLine, parentUnits: number, selections: readonly OptionInput[], depth: number) => {
    const groups = catalog.groupsByDish.get(parent.dishId) ?? [];
    if (selections.length > 0 && depth > opts.maxDepth) {
      throw problem(`Kustomisasi paling dalam ${opts.maxDepth} tingkat.`, { lineId: parent.id });
    }
    const perGroup = new Map<string, number>();
    const usedOptions = new Set<string>();
    for (const [index, selection] of selections.entries()) {
      const option = catalog.options.get(selection.optionId);
      const group = option ? catalog.groups.get(option.groupId) : undefined;
      if (!option || !group || group.parentDishId !== parent.dishId) {
        throw problem(`Pilihan tidak berlaku untuk ${parent.name}.`, { lineId: selection.id, optionId: selection.optionId });
      }
      if (usedOptions.has(option.id)) throw problem(`Pilihan yang sama dipilih dua kali untuk ${parent.name}.`, { lineId: selection.id });
      usedOptions.add(option.id);
      if (selection.qty > option.maxQty) {
        throw problem(`Pilihan ini paling banyak ${option.maxQty}.`, { lineId: selection.id, optionId: option.id });
      }
      const child = catalog.dishes.get(option.childDishId);
      if (!child) throw problem("Pilihan ini sudah dihapus dari menu.", { lineId: selection.id, optionId: option.id });
      if (!opts.offline && !isDishAvailable(child, channel)) {
        throw new CounterError("unavailable", `${child.name} sedang tidak tersedia.`, { lineId: selection.id, dishId: child.id });
      }
      perGroup.set(group.id, (perGroup.get(group.id) ?? 0) + selection.qty);

      claimLineId(selection.id);
      const qty = selection.qty * parentUnits;
      const serverUnitPrice = optionPrice(option, catalog.storeId, channel);
      const unitPrice = unitPriceOf(serverUnitPrice, selection.unitPrice, selection.id);
      const line: OrderLine = {
        id: selection.id,
        parentId: parent.id,
        optionId: option.id,
        depth,
        dishId: child.id,
        name: child.name,
        groupName: group.name,
        sku: child.sku,
        plu: child.plu,
        serverUnitPrice,
        unitPrice,
        qty,
        lineTotal: unitPrice * qty,
        note: note(selection.note),
        sortOrder: index,
        taxCategoryId: child.taxCategoryId,
        openPrice: null,
      };
      lines.push(line);
      addOptions(line, qty, selection.options ?? [], depth + 1);
    }
    for (const group of groups) {
      const count = perGroup.get(group.id) ?? 0;
      if (count < group.minSelect || count > group.maxSelect) {
        throw problem(
          group.minSelect === group.maxSelect
            ? `${parent.name}: pilih ${group.minSelect} untuk ${group.name}.`
            : `${parent.name}: pilih ${group.minSelect} sampai ${group.maxSelect} untuk ${group.name}.`,
          { lineId: parent.id, groupId: group.id, selected: count },
        );
      }
    }
  };

  for (const [index, item] of items.entries()) {
    const dish = catalog.dishes.get(item.dishId);
    if (!dish || dish.kind !== "item") throw problem("Menu ini tidak ditemukan.", { lineId: item.id, dishId: item.dishId });
    if (dish.openPrice && !opts.allowOpenPrice) {
      throw new CounterError("unavailable", `${dish.name} hanya dijual di kasir.`, { lineId: item.id, dishId: dish.id });
    }
    if (!opts.offline && !isDishAvailable(dish, channel)) {
      throw new CounterError("unavailable", `${dish.name} sedang tidak tersedia.`, { lineId: item.id, dishId: dish.id });
    }
    claimLineId(item.id);
    const serverUnitPrice = dish.openPrice ? typedPrice(dish, dish.openPrice, item) : dishPrice(dish, channel);
    const unitPrice = dish.openPrice ? serverUnitPrice : unitPriceOf(serverUnitPrice, item.unitPrice, item.id);
    const line: OrderLine = {
      id: item.id,
      parentId: null,
      optionId: null,
      depth: 0,
      dishId: dish.id,
      name: dish.name,
      groupName: null,
      sku: dish.sku,
      plu: dish.plu,
      serverUnitPrice,
      unitPrice,
      qty: item.qty,
      lineTotal: unitPrice * item.qty,
      note: note(item.note),
      sortOrder: index,
      taxCategoryId: dish.taxCategoryId,
      openPrice: dish.openPrice,
    };
    lines.push(line);
    addOptions(line, item.qty, item.options ?? [], 1);
  }
  return lines;
}

function discountAmount(discount: DiscountInput, subtotal: number): number {
  if ((discount.amount === undefined) === (discount.percent === undefined)) {
    throw new CounterError("invalid_input", "Diskon diisi nominal atau persen, salah satu.", { discountId: discount.id });
  }
  if (discount.percent !== undefined) {
    if (!/^\d{1,3}(\.\d{1,3})?$/.test(discount.percent) || Number(discount.percent) <= 0 || Number(discount.percent) > 100) {
      throw new CounterError("invalid_input", "Persen diskon antara 0 dan 100.", { discountId: discount.id });
    }
    return percentOf(subtotal, discount.percent);
  }
  return discount.amount ?? 0;
}

/**
 * The totals of an offline order: the prices the device charged (the guest already paid them), with
 * charges and rounding from the store's own rules for the channel, not the ones the device sent. When
 * the device's total differs from that, the order is refused and kept in the sync rejects for staff,
 * so a wrong or tampered charge is never recorded as the sale.
 */
function offlineTotals(
  lines: readonly OrderLine[],
  discount: number,
  offline: OfflineTotalsInput,
  pricing: { rules: ChargeRuleInput[]; rounding: TotalRounding },
): OrderTotals {
  const totals = computeOrderTotals({
    lines: lines.map((line) => ({ lineTotal: line.lineTotal, taxCategoryId: line.taxCategoryId })),
    discount,
    rules: pricing.rules,
    rounding: pricing.rounding,
  });
  if (totals.grandTotal !== offline.grandTotal) {
    throw new CounterError("unprocessable", "Total pesanan offline tidak cocok dengan item, diskon dan biaya toko.", {
      reason: "offline_total_mismatch",
      deviceGrandTotal: offline.grandTotal,
      deviceCharges: offline.charges.map((charge) => ({ code: charge.code, amount: charge.amount })),
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      charges: totals.charges.map((charge) => ({ code: charge.code, amount: charge.amount })),
      roundingAmount: totals.roundingAmount,
      grandTotal: totals.grandTotal,
    });
  }
  return totals;
}

export async function nextOrderNumber(db: Kysely<DB>, storeId: string, runtime: StoreRuntime, date: string) {
  // With queue_reset = never the counter runs on one fixed key and never starts over.
  const key = runtime.queueReset === "never" ? "2000-01-01" : date;
  const row = await sql<{ n: number }>`SELECT next_queue_number(${storeId}::uuid, ${key}::date) AS n`.execute(db);
  const number = row.rows[0].n + runtime.queueStart - 1;
  return { orderNo: `${runtime.queuePrefix}${String(number).padStart(3, "0")}`, queueNumber: String(number) };
}

async function checkChannel(ctx: CounterContext, channel: string) {
  const row = await ctx.db
    .selectFrom("store_channels as c")
    .innerJoin("ordering_devices as d", "d.store_id", "c.store_id")
    .select(["c.is_enabled", "d.allowed_channels"])
    .where("c.store_id", "=", ctx.device.storeId)
    .where("c.channel", "=", channel)
    .where("d.id", "=", ctx.device.id)
    .executeTakeFirst();
  if (!row?.is_enabled || (row.allowed_channels && !row.allowed_channels.includes(channel))) {
    throw new CounterError("unprocessable", "Cara pesan ini tidak aktif untuk kasir di toko ini.", { channel });
  }
}

export async function createOrder(ctx: CounterContext, input: CreateOrderInput) {
  requirePermission(ctx.actor, "order.create");
  if (input.discounts?.length) requirePermission(ctx.actor, "order.discount");
  if (ctx.offline !== Boolean(input.offline)) {
    throw new CounterError("invalid_input", ctx.offline ? "Pesanan offline wajib menyertakan total dari perangkat." : "Total offline hanya lewat sinkron.");
  }
  const { db, device } = ctx;
  if (await db.selectFrom("orders").select("id").where("id", "=", input.id).executeTakeFirst()) {
    throw new CounterError("conflict", "Id pesanan sudah dipakai.", { orderId: input.id });
  }
  await checkChannel(ctx, input.channel);
  const shift = await requireShift(ctx, input.shiftId);
  if (input.scheduledFor !== undefined && (ctx.offline || input.tableSessionId)) {
    throw new CounterError("invalid_input", "Jam ambil hanya untuk pesanan bawa pulang yang dibuat online.", { field: "scheduledFor" });
  }
  // The same check as guest checkout: a pickup time is one of the slots offered now, or the order is refused.
  const pickup = await scheduleForStore(db, device.storeId, input.channel, input.scheduledFor ?? null, ctx.at);
  if (!pickup.ok) {
    throw new CounterError(
      "unprocessable",
      pickup.reason === "slot_gone" ? "Jam ambil ini sudah tidak tersedia. Pilih jam lain." : "Pesan untuk nanti tidak aktif untuk cara pesan ini di toko ini.",
      {
        reason: pickup.reason,
        scheduledFor: input.scheduledFor?.toISOString(),
        slots: pickup.slots.map((slot) => ({ at: slot.at.toISOString(), date: slot.date, time: slot.time })),
      },
    );
  }

  let tableId: string | null = null;
  if (input.tableSessionId) {
    if (input.channel !== "dine_in") throw new CounterError("unprocessable", "Pesanan meja hanya untuk makan di tempat.");
    const session = await db
      .selectFrom("table_sessions")
      .select(["id", "table_id", "status"])
      .where("id", "=", input.tableSessionId)
      .where("store_id", "=", device.storeId)
      .forUpdate()
      .executeTakeFirst();
    if (!session) throw notFound("Meja");
    if (session.status !== "open" && session.status !== "bill_requested") {
      // A paid bill still holds the table: name the step that frees it (#687).
      throw new CounterError(
        "invalid_state",
        session.status === "paid" ? "Bill meja ini sudah lunas. Tekan Tutup meja, lalu buat pesanan baru." : "Bill meja ini sudah ditutup.",
        { status: session.status },
      );
    }
    tableId = session.table_id;
    // A new round after the bill was asked for reopens the bill.
    if (session.status === "bill_requested") {
      // Not while a QRIS for the bill is open: its code is for the bill as it was asked for (review of
      // #194). An order synced from offline was already sold at the till, so it still goes on the bill.
      if (!ctx.offline) await refuseWhileCounterQrisOpen(ctx, "table_session_id", session.id);
      await db.updateTable("table_sessions").set({ status: "open" }).where("id", "=", session.id).execute();
    }
  }

  const runtime = await loadStoreRuntime(db, device.storeId);
  const catalog = await loadCatalog(db, device.merchantId, device.storeId);
  // The store's "Jumlah maksimal per item" counts the dish across every line of the order, as guest
  // orders do (#272). An order synced from offline was already sold at the till, so it is never refused
  // after the fact.
  const over = ctx.offline ? null : firstDishOverLimit(input.items, runtime.maxQtyPerItem);
  if (over) {
    const name = catalog.dishes.get(over.dishId)?.name ?? "menu ini";
    throw new CounterError(
      "unprocessable",
      `Maksimal ${runtime.maxQtyPerItem} ${name} per pesanan, sesuai pengaturan toko. Kurangi jumlahnya (sekarang ${over.qty}).`,
      { reason: "qty_limit", dishId: over.dishId, qty: over.qty, maxQty: runtime.maxQtyPerItem },
    );
  }
  const lines = buildOrderLines(catalog, input.channel, input.items, {
    offline: ctx.offline,
    maxDepth: runtime.maxModifierDepth,
    allowNotes: runtime.allowItemNotes,
    allowOpenPrice: true,
  });
  if (lines.some((line) => line.openPrice)) requirePermission(ctx.actor, "order.open_price");

  const pricing = await loadStorePricing(db, device.merchantId, device.storeId, input.channel);
  const serverSubtotal = lines.reduce((sum, line) => sum + line.serverUnitPrice * line.qty, 0);
  const deviceSubtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const discounts = (input.discounts ?? []).map((discount) => ({ ...discount, value: discountAmount(discount, deviceSubtotal) }));
  const discount = discounts.reduce((sum, d) => sum + d.value, 0);
  if (discount > deviceSubtotal) throw new CounterError("unprocessable", "Diskon lebih besar dari subtotal.");
  const serverTotals = computeOrderTotals({
    lines: lines.map((line) => ({ lineTotal: line.serverUnitPrice * line.qty, taxCategoryId: line.taxCategoryId })),
    discount: Math.min(discount, serverSubtotal),
    rules: pricing.rules,
    rounding: pricing.rounding,
  });
  const totals = input.offline ? offlineTotals(lines, discount, input.offline, pricing) : serverTotals;
  if (!input.offline && input.expectedGrandTotal !== undefined && input.expectedGrandTotal !== totals.grandTotal) {
    throw new CounterError("price_changed", "Harga atau biaya berubah. Periksa total baru sebelum menyimpan.", {
      expectedGrandTotal: input.expectedGrandTotal,
      totals,
    });
  }

  // A discount over the store's PIN limit needs a manager's approval asked for this order's id before
  // it existed (#281, ADR-070), spent here in the order's own transaction. Offline the holder acts in
  // their own name, as with any discount, and an approval sent along is left unused. It runs after the
  // price check, so a price that moved since the PIN answers price_changed and the till reprices its
  // cart, rather than approval_basket_changed for the same stale cart again (#401).
  let approval: Authorization = { approvalId: null, approvedBy: null };
  if (discount > 0 && !ctx.offline) {
    const limit = await discountPinLimit(ctx);
    if (limit < 100 && discount * 100 > limit * deviceSubtotal) {
      // One approval covers one discount, as on an existing order. With several, the order goes with one
      // and the next is added once it exists, each with its own approval (review 5568534972 of #371).
      if (discounts.length !== 1) {
        throw new CounterError(
          "unprocessable",
          `Diskon di atas ${limit}% perlu PIN manajer per diskon. Kirim pesanan dengan satu diskon, lalu tambahkan diskon lain dari menu Pesanan.`,
          { reason: "one_discount_per_approval", limitPercent: limit },
        );
      }
      const [only] = discounts;
      approval = await authorize(
        ctx,
        input.id,
        { action: "discount", amount: only.amount, percent: only.percent },
        input.approvalId,
        {
          message: limit === 0 ? "Setiap diskon manual di cabang ini perlu PIN manajer." : `Diskon di atas ${limit}% dari subtotal perlu PIN manajer.`,
          details: { limitPercent: limit },
        },
        { newOrder: { subtotal: deviceSubtotal } },
      );
    }
  }

  const date = businessDate(runtime, ctx.at);
  const number = input.offline
    ? { orderNo: `${device.code}-${String(input.offline.orderSeq).padStart(4, "0")}`, queueNumber: String(input.offline.orderSeq) }
    : await nextOrderNumber(db, device.storeId, runtime, date);

  await db
    .insertInto("orders")
    .values({
      id: input.id,
      merchant_id: device.merchantId,
      store_id: device.storeId,
      source: "console",
      device_id: device.id,
      channel: input.channel,
      table_id: tableId,
      table_session_id: input.tableSessionId ?? null,
      business_date: date,
      order_no: number.orderNo,
      queue_number: number.queueNumber,
      customer_name: input.customerName ?? null,
      customer_phone: input.customerPhone ?? null,
      // Typed at the till: unproven, so the cashier may replace it after a confirm (QA M1 on #610).
      customer_phone_origin: input.customerPhone ? "cashier" : null,
      notes: input.notes ?? null,
      subtotal: totals.subtotal,
      discount_total: totals.discountTotal,
      charge_total: totals.chargeTotal,
      rounding_amount: totals.roundingAmount,
      rounding_mode: totals.roundingMode,
      grand_total: totals.grandTotal,
      status: "placed",
      payment_status: input.tableSessionId ? "on_bill" : "pay_at_counter",
      placed_at: ctx.at,
      created_by: ctx.actor.membershipId,
      shift_id: shift.id,
      guest_count: input.guestCount ?? null,
      // Business date stays the day it was taken (ADR-043); the kitchen and POS wait until the release time.
      scheduled_at: pickup.schedule?.at ?? null,
      kitchen_release_at: pickup.schedule?.releaseAt ?? null,
      device_created_at: ctx.offline ? ctx.at : null,
      synced_at: ctx.offline ? ctx.now : null,
      offline_price_diff: input.offline ? serverTotals.grandTotal - totals.grandTotal : null,
    })
    .execute()
    .catch((error: { code?: string; constraint?: string }) => {
      if (error.code === "23505" && error.constraint === "orders_store_id_business_date_order_no_key") {
        throw new CounterError("conflict", `Nomor pesanan ${number.orderNo} sudah dipakai hari ini.`, { orderNo: number.orderNo });
      }
      throw error;
    });

  await db
    .insertInto("order_items")
    .values(
      lines.map((line) => ({
        id: line.id,
        order_id: input.id,
        parent_order_item_id: line.parentId,
        dish_id: line.dishId,
        customization_option_id: line.optionId,
        depth: line.depth,
        name_snapshot: line.name,
        group_name_snapshot: line.groupName,
        sku_snapshot: line.sku,
        plu_snapshot: line.plu,
        unit_price: line.unitPrice,
        qty: line.qty,
        line_total: line.lineTotal,
        note: line.note,
        sort_order: line.sortOrder,
        tax_category_id_snapshot: line.taxCategoryId,
        open_price_min: line.openPrice?.min ?? null,
        open_price_max: line.openPrice?.max ?? null,
      })),
    )
    .execute()
    .catch((error: { code?: string }) => {
      if (error.code === "23505") throw new CounterError("conflict", "Id baris pesanan sudah dipakai.");
      throw error;
    });

  await flagOutsideOpenPrices(ctx, input.id, number.orderNo, lines);
  // The cashier gave the order a number: counted per shift for the earning anomaly (#608, PM on #610).
  if (input.customerPhone) {
    await recordCustomerNumberEvent(ctx, { orderId: input.id, source: "order_create", orderShiftId: shift.id, phoneMasked: maskPhone(input.customerPhone) });
  }
  await insertCharges(db, input.id, totals.charges);
  if (discounts.length) {
    await db
      .insertInto("order_discounts")
      .values(
        discounts.map((d) => ({
          id: d.id,
          order_id: input.id,
          name: d.name ?? (d.percent ? `Diskon ${formatPercent(d.percent)}%` : "Diskon manual"),
          amount: d.value,
          applied_by: ctx.actor.membershipId,
          reason: d.reason,
          approval_id: approval.approvalId,
        })),
      )
      .execute();
  }
  if (approval.approvalId) await attachNewOrderApproval(ctx, approval.approvalId, input.id);
  await db
    .insertInto("order_status_history")
    .values({ order_id: input.id, to_status: "placed", actor_type: "staff", actor_id: ctx.actor.membershipId, note: "Servana Counter", created_at: ctx.at })
    .execute();

  await recordSaleStock(ctx, lines, catalog, shift.id);
  await takeOrderIngredients(db, device.merchantId, input.id);
  if (input.tableSessionId) await recomputeTableSession(db, input.tableSessionId);
  // Queues nothing until it is paid in full (CLAUDE.md), except an order with nothing to pay: the
  // payment that settles it queues the push (payments.ts `settle`).
  await enqueueOrderPush(db, input.id);
  return getOrder(db, device.storeId, input.id, ctx.now);
}

/**
 * An offline order synced with an open-price line outside the dish's range is kept as charged (the
 * guest already paid it) and written to `settings_audit_log` for the manager; the order line keeps
 * the range, so the order view marks the line too.
 */
async function flagOutsideOpenPrices(ctx: CounterContext, orderId: string, orderNo: string, lines: readonly OrderLine[]) {
  const outside = lines.filter((line) => outsideOpenPrice(line.unitPrice, line.openPrice));
  if (!outside.length) return;
  const newValue = {
    reason: "open_price_out_of_range",
    orderNo,
    lines: outside.map((line) => ({ itemId: line.id, dishId: line.dishId, name: line.name, unitPrice: line.unitPrice, ...line.openPrice })),
  };
  await ctx.db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      table_name: "orders",
      record_id: orderId,
      changed_by: ctx.actor.membershipId,
      changed_via: "system",
      device_id: ctx.device.id,
      old_value: null,
      new_value: JSON.stringify(newValue) as unknown as Json,
      created_at: ctx.now,
    })
    .execute();
}

async function insertCharges(db: Kysely<DB>, orderId: string, charges: readonly AppliedCharge[]) {
  if (!charges.length) return;
  await db
    .insertInto("order_charges")
    .values(
      charges.map((charge) => ({
        order_id: orderId,
        charge_rule_id: charge.ruleId,
        type: charge.type,
        name: charge.name,
        sequence: charge.sequence,
        base: charge.base,
        rate: charge.rate,
        base_amount: charge.baseAmount,
        amount: charge.amount,
        is_inclusive: charge.isInclusive,
        code: charge.code,
        fixed_amount: charge.fixedAmount,
        exempt_tax_category_ids: charge.exemptTaxCategoryIds ? [...charge.exemptTaxCategoryIds] : null,
        rounding: charge.rounding,
      })),
    )
    .execute();
}

/**
 * Prices an existing order again after a void or a discount, from what it was sold with: its lines
 * and their tax category at the time, the charges with the rule values stored on each, and the total
 * rounding stored on the order. Nothing is read from the live config, so editing a charge rule, the
 * rounding or a dish later does not reach back into an old order.
 */
export async function repriceOrder(db: Kysely<DB>, orderId: string): Promise<void> {
  const order = await db
    .selectFrom("orders")
    .select("rounding_mode")
    .where("id", "=", orderId)
    .executeTakeFirstOrThrow();
  const [lines, discounts, charges] = await Promise.all([
    db
      .selectFrom("order_items")
      .select(["id", "line_total", "tax_category_id_snapshot"])
      .where("order_id", "=", orderId)
      .where("voided_at", "is", null)
      .execute(),
    db.selectFrom("order_discounts").select(["amount", "order_item_id"]).where("order_id", "=", orderId).execute(),
    db
      .selectFrom("order_charges")
      .select(["charge_rule_id", "type", "code", "name", "sequence", "base", "rate", "fixed_amount", "is_inclusive", "exempt_tax_category_ids", "rounding"])
      .where("order_id", "=", orderId)
      .execute(),
  ]);
  // Every order carries the rounding it was sold with (NOT NULL, filled on insert by migration 0021).
  const rounding = order.rounding_mode as TotalRounding;

  // A dish promo stays on its line (ADR-044) and goes when that line is voided; other discounts are on the bill.
  const lineDiscount = new Map<string, number>();
  for (const d of discounts) if (d.order_item_id) lineDiscount.set(d.order_item_id, (lineDiscount.get(d.order_item_id) ?? 0) + Number(d.amount));
  const totals = computeOrderTotals({
    lines: lines.map((line) => ({
      lineTotal: Number(line.line_total),
      taxCategoryId: line.tax_category_id_snapshot,
      discount: Math.min(lineDiscount.get(line.id) ?? 0, Number(line.line_total)),
    })),
    discount: discounts.filter((d) => !d.order_item_id).reduce((sum, d) => sum + Number(d.amount), 0),
    rules: charges.map((charge) => ({
      ruleId: charge.charge_rule_id,
      type: charge.type,
      code: charge.code,
      name: charge.name,
      sequence: charge.sequence,
      base: charge.base as ChargeRuleInput["base"],
      rate: charge.rate,
      fixedAmount: charge.fixed_amount === null ? null : Number(charge.fixed_amount),
      isInclusive: charge.is_inclusive,
      exemptTaxCategoryIds: charge.exempt_tax_category_ids,
      rounding: charge.rounding as ChargeRuleInput["rounding"],
    })),
    rounding,
  });

  await db.deleteFrom("order_charges").where("order_id", "=", orderId).execute();
  await insertCharges(db, orderId, totals.charges);
  await db
    .updateTable("orders")
    .set({
      subtotal: totals.subtotal,
      discount_total: totals.discountTotal,
      charge_total: totals.chargeTotal,
      rounding_amount: totals.roundingAmount,
      grand_total: totals.grandTotal,
    })
    .where("id", "=", orderId)
    .execute();
}

export async function lockOrder(ctx: CounterContext, orderId: string) {
  // A bill has one lock order, and it starts at the session: the payment path takes
  // `session:<id>` (payments.ts:75) and only then writes the bill's order rows (payments.ts:156),
  // so this path must take `session:<id>` before it locks an order row or the two deadlock (#71).
  // This read only picks the key; the row itself is locked and re-read underneath.
  const bill = await ctx.db
    .selectFrom("orders")
    .select("table_session_id")
    .where("id", "=", orderId)
    .where("store_id", "=", ctx.device.storeId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .executeTakeFirst();
  if (bill?.table_session_id) await lockKey(ctx.db, `session:${bill.table_session_id}`);
  await lockKey(ctx.db, `order:${orderId}`);
  const order = await ctx.db
    .selectFrom("orders")
    .selectAll()
    .where("id", "=", orderId)
    .where("store_id", "=", ctx.device.storeId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .forUpdate()
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  return order;
}

/**
 * Refuses a change to an order that is over, or whose guest is paying online right now. Returns
 * whether money was already taken for it (or its bill). Only a void or cancel may change a paid order,
 * and it gives the difference back (refunds.ts); a discount on a paid order is refused.
 */
export async function assertChangeable(
  ctx: CounterContext,
  order: ChangeableOrder,
  change: "void" | "discount",
): Promise<boolean> {
  const { block, paid, overdueId } = await changeBlock(ctx, order, change);
  if (block) throw blockError(block);
  // An open gateway payment past its time and grace is ended here, in the command's transaction, and
  // the counter goes ahead (refuseWhilePayingOnline, ADR-034).
  if (overdueId) await endPaymentForCounter(ctx.db, overdueId, "counter_after_expiry", ctx.now);
  return paid;
}

type ChangeableOrder = { id: string; status: string; table_session_id: string | null; is_test: boolean };

/**
 * What `assertChangeable` decides, read only and in the same order, so a view can answer "can this
 * change now" with the command's own answer (Hermes on #607: the member view's `removable`). `lock`
 * false for a read outside the command, which takes no row locks.
 */
export async function changeBlock(
  ctx: Pick<CounterContext, "db" | "device" | "now">,
  order: ChangeableOrder,
  change: "void" | "discount",
  lock = true,
): Promise<{ block: ChangeBlock | null; paid: boolean; overdueId?: string }> {
  const refuse = (message: string, details: Record<string, unknown>) => ({ block: { code: "invalid_state" as const, message, details }, paid: false });
  // A test order is deleted, not voided, cancelled or discounted (ADR-058); Counter hides those buttons,
  // and this refuses an older shell or an offline replay that still sends them.
  if (order.is_test) return refuse(TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  if (order.status === "cancelled" || order.status === "refunded" || order.status === "expired") {
    return refuse("Pesanan ini sudah selesai atau dibatalkan.", { status: order.status });
  }
  // A void, discount or cancel would change the total the guest is paying online right now.
  const online = await payingOnlineBlock(ctx, order.id);
  if (online.block) return { block: online.block, paid: false };
  // A QRIS shown for the whole table bill is for the bill's total: changing one of its orders would
  // change that total under a code the guest may be paying (review of #194).
  if (order.table_session_id) {
    const qris = await counterQrisBlock(ctx, "table_session_id", order.table_session_id);
    if (qris) return { block: qris, paid: false };
  }
  const paid = await isPaid(ctx, order, lock);
  // A completed order was paid and served; only giving money back can still change it.
  if (order.status === "completed" && !(paid && change === "void")) {
    return refuse("Pesanan ini sudah selesai atau dibatalkan.", { status: order.status });
  }
  if (paid && change === "discount") {
    return refuse("Pesanan ini sudah dibayar sebagian atau penuh; diskon tidak bisa ditambah atau dihapus.", { reason: "has_payments" });
  }
  return { block: null, paid, overdueId: online.overdueId };
}

export interface VoidInput {
  orderId: string;
  /** Whole lines. */
  itemIds?: string[];
  /** Lines with how many of them, for "1 dari 2". */
  lines?: VoidLine[];
  reason: string;
  /**
   * "Sudah dibuat / bahan terbuang" for every line that went to the kitchen and carries no answer of
   * its own in `lines`.
   */
  wasted?: boolean;
  approvalId?: string;
}

/**
 * After the kitchen ticket the Counter app asks, per line, whether the food was made (owner decision,
 * #158): one dish of a cancel can be made while another is still queued. A line's own answer wins,
 * else the command's. With no answer at all the food comes back, as before #158 (review of #222): an
 * app that does not ask yet keeps voiding, and nothing is recorded as waste unless someone said so.
 * Food the kitchen never got always comes back. A printed line nobody answered for is marked
 * `answerDefaulted` (`order_item_voids.answer_defaulted`, 0060), so a defaulted "not made" can be told
 * apart from a cashier's real one.
 */
function resolveMadeAnswers(
  items: readonly { id: string; kitchen_sent_at: Date | null }[],
  lines: readonly VoidLine[],
  fallback: boolean | undefined,
): VoidLine[] {
  return lines.map((line) => {
    // Only a ticket that went to the printer or printed (`kitchen_sent_at`, 0077) asks "sudah dibuat?";
    // one still queued never reached the kitchen, so the food comes back (#420, R-CTR-6-07).
    if (!items.find((item) => item.id === line.itemId)?.kitchen_sent_at) return { ...line, wasted: false, answerDefaulted: false };
    const answerDefaulted = line.wasted === undefined && fallback === undefined;
    return { ...line, wasted: line.wasted ?? fallback ?? false, answerDefaulted };
  });
}

/** The approval names the lines and how many, not the cashier's answer about the kitchen. */
const approvalLines = (lines: readonly VoidLine[]) => lines.map(({ itemId, qty }) => ({ itemId, qty }));

/**
 * Voids top-level lines, whole or in part, with their customizations, one void event per line
 * (src/server/counter/voids.ts). Stock and ingredients come back unless the kitchen made the food.
 */
export async function voidItems(ctx: CounterContext, input: VoidInput): Promise<{ order: Awaited<ReturnType<typeof getOrder>>; voidedItemIds: string[]; refunds: RefundView[] }> {
  if (!ctx.actor.permissions.has("order.void")) requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, input.orderId);
  const items = await ctx.db
    .selectFrom("order_items")
    .select(["id", "depth", "qty", "voided_at", "kitchen_printed_at", "kitchen_sent_at", "kitchen_status"])
    .where("order_id", "=", order.id)
    .execute();
  const asked = normalizeVoidLines(items, input);
  if (asked.length === 0) return { order: await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now), voidedItemIds: [], refunds: [] };
  const paid = await assertChangeable(ctx, order, "void");
  // Taking off an item the kitchen does not have yet is still editing the order (owner decision, ADR-057).
  // Once it has it (a ticket, the order moving on, or two minutes, #301) it needs `order.void` or a
  // manager's approval; only a printed ticket also asks "was it made?" (resolveMadeAnswers).
  const sent = asked.some((line) => kitchenHasItem(items.find((item) => item.id === line.itemId)!, order, ctx));
  const lines = resolveMadeAnswers(items, asked, input.wasted);

  const { itemIds: voided, lineIds, eventIds } = await voidLines(ctx, order, lines, { reason: input.reason, wasted: false, approvalId: null });

  const remaining = await ctx.db
    .selectFrom("order_items")
    .select("id")
    .where("order_id", "=", order.id)
    .where("depth", "=", 0)
    .where("voided_at", "is", null)
    .executeTakeFirst();
  // A cancelled order keeps the totals it had, whichever way it was cancelled (review of #312): they
  // are the record of what was sold, which the P&L prices like any order. Voiding the last item is a
  // cancel, so the totals stay as before that void; screens show "Rp0 setelah batal" from the status.
  if (remaining) await repriceOrder(ctx.db, order.id);
  if (!remaining) await setOrderStatus(ctx, order.id, order.status, "cancelled", `Semua item di-void: ${input.reason}`);
  if (order.table_session_id) await recomputeTableSession(ctx.db, order.table_session_id);

  // Checked once the new total is known: giving money back always needs a manager's PIN, online only.
  // A refusal here rolls the whole command back.
  const refundDue = paid && (await overpaid(ctx, order)) > 0;
  const approval =
    sent || refundDue
      ? await authorize(ctx, order.id, { action: "void", lines: approvalLines(asked) }, input.approvalId, refundDue ? refundPinRule(ctx) : undefined)
      : { approvalId: null };
  if (approval.approvalId) await setVoidApproval(ctx, eventIds, approval.approvalId);
  const refunds = refundDue ? await refundOverpayment(ctx, order, { reason: input.reason, approvalId: approval.approvalId, voidedItemIds: lineIds }) : [];
  await flagForPos(ctx, order.id, remaining ? "void" : "cancel", `${remaining ? "Void" : "Batal"} ${await describeLines(ctx, lineIds)}. Alasan: ${input.reason}`);
  // What the part payments already cover may now be all it owes: a held guest order then goes to the kitchen (#442).
  if (remaining) await releaseIfNothingDue(ctx, order.id);
  return { order: await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now), voidedItemIds: voided, refunds };
}

/** The store's limit in percent of the subtotal (ADR-050: the store's own value, else the merchant's). */
async function discountPinLimit(ctx: CounterContext): Promise<number> {
  const row = await ctx.db
    .selectFrom("merchant_settings as m")
    .leftJoin("store_settings as s", (join) =>
      join
        .on("s.store_id", "=", ctx.device.storeId)
        // store_settings has no merchant_id; its store must be this merchant's (D1).
        .on((eb) => eb("s.store_id", "in", eb.selectFrom("stores").select("id").where("merchant_id", "=", ctx.device.merchantId))),
    )
    .select(["m.discount_pin_over_percent as merchant", "s.discount_pin_over_percent as store"])
    .where("m.merchant_id", "=", ctx.device.merchantId)
    .executeTakeFirst();
  return row?.store ?? row?.merchant ?? 20;
}

export async function applyDiscount(ctx: CounterContext, input: { orderId: string; approvalId?: string } & DiscountInput) {
  if (!ctx.actor.permissions.has("order.discount")) requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, input.orderId);
  const existing = await ctx.db.selectFrom("order_discounts").select(["id", "order_id"]).where("id", "=", input.id).executeTakeFirst();
  if (existing) {
    if (existing.order_id !== order.id) throw new CounterError("conflict", "Id diskon sudah dipakai.");
    return getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now);
  }
  await assertChangeable(ctx, order, "discount");
  const subtotal = Number(order.subtotal);
  const amount = discountAmount(input, subtotal);
  if (amount + Number(order.discount_total) > subtotal) throw new CounterError("unprocessable", "Diskon lebih besar dari subtotal.");
  // A manual discount over the store's limit needs a manager's PIN even from a holder of
  // `order.discount` (owner decision, #158). The limit counts every manual discount on the order, so
  // two smaller ones do not slip under it. Studio promos and member vouchers never count.
  const limit = await discountPinLimit(ctx);
  const manual = await ctx.db
    .selectFrom("order_discounts")
    .select((eb) => eb.fn.sum<string | null>("amount").as("total"))
    .where("order_id", "=", order.id)
    .where("applied_by", "is not", null)
    .where("promotion_id", "is", null)
    .where("crm_voucher_redemption_id", "is", null)
    .executeTakeFirstOrThrow();
  const manualTotal = Number(manual.total ?? 0) + amount;
  const overLimit =
    limit < 100 && manualTotal * 100 > limit * subtotal
      ? {
          message: limit === 0 ? "Setiap diskon manual di cabang ini perlu PIN manajer." : `Diskon di atas ${limit}% dari subtotal perlu PIN manajer.`,
          details: { limitPercent: limit },
        }
      : undefined;
  const approval = await authorize(ctx, order.id, { action: "discount", amount: input.amount, percent: input.percent }, input.approvalId, overLimit);
  await ctx.db
    .insertInto("order_discounts")
    .values({
      id: input.id,
      order_id: order.id,
      name: input.name ?? (input.percent ? `Diskon ${formatPercent(input.percent)}%` : "Diskon manual"),
      amount,
      applied_by: ctx.actor.membershipId,
      reason: input.reason,
      approval_id: approval.approvalId,
    })
    .execute();
  await repriceOrder(ctx.db, order.id);
  if (order.table_session_id) await recomputeTableSession(ctx.db, order.table_session_id);
  // A comp of the whole order leaves nothing to pay: a held guest order goes to the kitchen now (#442).
  await releaseIfNothingDue(ctx, order.id);
  return getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now);
}

export async function removeDiscount(ctx: CounterContext, input: { orderId: string; discountId: string }) {
  if (!ctx.actor.permissions.has("order.discount")) requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, input.orderId);
  await assertChangeable(ctx, order, "discount");
  // A member's voucher is held or spent in CRM for this order (ADR-035); removing only the discount
  // here would leave the voucher used without its discount.
  const discount = await ctx.db
    .selectFrom("order_discounts as d")
    .leftJoin("manager_approvals as a", (join) => join.onRef("a.id", "=", "d.approval_id").on("a.merchant_id", "=", ctx.device.merchantId))
    .select(["d.id", "d.name", "d.amount", "d.crm_voucher_redemption_id", "d.applied_by", "a.requested_by as approvalRequestedBy"])
    .where("d.id", "=", input.discountId)
    .where("d.order_id", "=", order.id)
    .executeTakeFirst();
  // A discount a manager approved can be taken off again by the cashier who asked for it, without a
  // second PIN: removing it only raises what the guest pays (ADR-057). Anyone else, and any other
  // discount, needs the permission, so one cashier cannot undo another's approved discount.
  // A member voucher the cashier put on at the till (#403) is theirs to take off again, like an approved discount.
  const ownMemberVoucher = Boolean(discount?.crm_voucher_redemption_id) && discount?.applied_by === ctx.actor.membershipId;
  if (!ctx.actor.permissions.has("order.discount") && discount?.approvalRequestedBy !== ctx.actor.membershipId && !ownMemberVoucher) {
    // Say what to do next (review of #213): the cashier who asked, or a manager, can remove it. A member
    // voucher names the cashier who used it, who may take it off too (M5 on #607).
    const usedBy =
      discount?.crm_voucher_redemption_id && discount.applied_by
        ? await ctx.db
            .selectFrom("memberships as m")
            .innerJoin("users as u", "u.id", "m.user_id")
            .select("u.full_name")
            .where("m.id", "=", discount.applied_by)
            .where("m.merchant_id", "=", ctx.device.merchantId)
            .executeTakeFirst()
        : undefined;
    throw new CounterError(
      "forbidden",
      usedBy
        ? `Voucher pelanggan ini dipakai oleh kasir ${usedBy.full_name}. Minta ${usedBy.full_name} menghapusnya, atau minta manajer.`
        : discount?.approvalRequestedBy
          ? "Diskon ini disetujui untuk kasir lain. Minta kasir itu atau manajer menghapusnya."
          : "Menghapus diskon perlu izin manajer. Minta manajer menghapus diskon ini.",
      { permission: "order.discount", reason: "manager_required" },
    );
  }
  if (discount?.crm_voucher_redemption_id) {
    // Only a voucher used at the till (applied_by set) and still held: assertChangeable above already
    // refused an order with a payment, so nothing was paid with this discount. The hold is given back
    // in this transaction and the voucher returns to the guest (ADR-077, amending ADR-035). A guest's
    // own voucher from Servana Order, or one already used, stays as it was.
    // A hold already given back (its expiry, or a shift or day close with the order open; Hermes on
    // #607) has nothing left to release: the discount still comes off, so the bill stops showing it.
    const released = discount.applied_by
      ? ((await ctx.db
          .updateTable("crm_voucher_redemptions")
          .set({ status: "released", hold_expires_at: null })
          .where("id", "=", discount.crm_voucher_redemption_id)
          .where("merchant_id", "=", ctx.device.merchantId)
          .where("source_order_id", "=", order.id)
          .where("status", "=", "held")
          .returning("customer_id")
          .executeTakeFirst()) ??
        (await ctx.db
          .selectFrom("crm_voucher_redemptions")
          .select("customer_id")
          .where("id", "=", discount.crm_voucher_redemption_id)
          .where("merchant_id", "=", ctx.device.merchantId)
          .where("source_order_id", "=", order.id)
          .where("status", "=", "released")
          .executeTakeFirst()))
      : undefined;
    if (!released) {
      throw new CounterError("invalid_state", "Voucher pelanggan ini tidak bisa dihapus dari kasir. Batalkan pesanan jika voucher tidak jadi dipakai.", { reason: "member_voucher_locked" });
    }
    // Every removal is audited, in this transaction (PM condition (a) on #607). A hold put on at the
    // till always has the member (holdOnOrder).
    await recordMemberVoucherEvent(ctx, {
      action: "removed",
      orderId: order.id,
      orderShiftId: order.shift_id,
      customerId: released.customer_id!,
      phoneMasked: order.customer_phone ? maskPhone(order.customer_phone) : "****",
      discountId: discount.id,
      redemptionId: discount.crm_voucher_redemption_id,
      voucherName: discount.name,
      amount: Number(discount.amount),
    });
  }
  await ctx.db.deleteFrom("order_discounts").where("id", "=", input.discountId).where("order_id", "=", order.id).execute();
  await repriceOrder(ctx.db, order.id);
  if (order.table_session_id) await recomputeTableSession(ctx.db, order.table_session_id);
  // The same check after every change of the total (#442); a removal raises it, so this normally finds something still due.
  await releaseIfNothingDue(ctx, order.id);
  return getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now);
}

export interface CancelInput {
  orderId: string;
  reason: string;
  /** "Sudah dibuat / bahan terbuang" for every line that went to the kitchen and has no answer in `lines`. */
  wasted?: boolean;
  /** The answer per line, for an order where one dish was made and another was still queued. */
  lines?: { itemId: string; wasted: boolean }[];
  approvalId?: string;
}

export async function cancelOrder(ctx: CounterContext, input: CancelInput) {
  if (!ctx.actor.permissions.has("order.cancel")) requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, input.orderId);
  if (order.status === "cancelled") return { ...(await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now)), refundsGiven: [] as RefundView[] };
  const paid = await assertChangeable(ctx, order, "void");
  const items = await ctx.db
    .selectFrom("order_items")
    .select(["id", "depth", "qty", "voided_at", "kitchen_printed_at", "kitchen_sent_at", "kitchen_status", "sort_order"])
    .where("order_id", "=", order.id)
    .execute();
  const open = items.filter((item) => item.depth === 0 && !item.voided_at).sort((a, b) => a.sort_order - b.sort_order);
  const answers = new Map<string, boolean>();
  for (const line of input.lines ?? []) {
    if (!open.some((item) => item.id === line.itemId)) throw new CounterError("not_found", "Item tidak ada di pesanan ini.", { itemId: line.itemId });
    if (answers.has(line.itemId)) throw new CounterError("invalid_input", "Item yang sama disebut dua kali.", { itemId: line.itemId });
    answers.set(line.itemId, line.wasted);
  }
  // Every open line, whole, through the same guard as a void.
  const asked = open.length
    ? normalizeVoidLines(items, { lines: open.map((item) => ({ itemId: item.id, qty: item.qty, wasted: answers.get(item.id) })) })
    : [];
  // As with a void: an order the kitchen does not have yet (#301) can be dropped like a cart.
  const sent = open.some((item) => kitchenHasItem(item, order, ctx));
  const lines = resolveMadeAnswers(items, asked, input.wasted);
  const { lineIds, eventIds } = await voidLines(ctx, order, lines, { reason: input.reason, wasted: false, approvalId: null });
  await ctx.db
    .updateTable("orders")
    .set({ cancelled_at: ctx.at, cancel_reason: input.reason, payment_status: order.table_session_id ? "on_bill" : "unpaid" })
    .where("id", "=", order.id)
    .execute();
  await setOrderStatus(ctx, order.id, order.status, "cancelled", input.reason);
  if (order.table_session_id) await recomputeTableSession(ctx.db, order.table_session_id);

  // Giving money back always needs a manager's PIN, online only; a refusal rolls the cancel back.
  const refundDue = paid && (await overpaid(ctx, order)) > 0;
  const approval =
    sent || refundDue ? await authorize(ctx, order.id, { action: "cancel" }, input.approvalId, refundDue ? refundPinRule(ctx) : undefined) : { approvalId: null };
  if (approval.approvalId) await setVoidApproval(ctx, eventIds, approval.approvalId);
  // What this cancel gives back, apart from refunds an earlier void already made (#426): the order's
  // `refunds` lists them all, and the notice must say only what leaves the drawer now.
  let refundsGiven: RefundView[] = [];
  if (refundDue) {
    refundsGiven = await refundOverpayment(ctx, order, { reason: input.reason, approvalId: approval.approvalId, voidedItemIds: lineIds });
    // The cancelled order keeps nothing of what was paid for it, whatever the rest of its bill keeps.
    await ctx.db.updateTable("orders").set({ payment_status: "refunded" }).where("id", "=", order.id).execute();
  }
  await flagForPos(ctx, order.id, "cancel", `Batal ${await describeLines(ctx, lineIds)}. Alasan: ${input.reason}`);
  return { ...(await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now)), refundsGiven };
}

/**
 * Deletes a test order from Counter (ADR-058), with the cashier's cancel permission. A real order is
 * never deleted: it is refused, and cancelling stays the way to take one back.
 */
export async function deleteTestOrderAtCounter(ctx: CounterContext, input: { orderId: string }) {
  requirePermission(ctx.actor, "order.cancel");
  const deleted = await deleteTestOrder(ctx.db, ctx.device.merchantId, input.orderId, [ctx.device.storeId]);
  if (!deleted) throw new CounterError("invalid_state", "Hanya pesanan uji yang bisa dihapus. Pesanan lain dibatalkan.");
  return { orderId: input.orderId, deleted: true };
}

/** "2× Latte, 1× Croissant", for a POS follow-up. */
async function describeLines(ctx: CounterContext, itemIds: readonly string[]): Promise<string> {
  if (itemIds.length === 0) return "pesanan";
  const rows = await ctx.db.selectFrom("order_items").select(["qty", "name_snapshot"]).where("id", "in", [...itemIds]).orderBy("sort_order").execute();
  return rows.map((row) => `${row.qty}× ${row.name_snapshot}`).join(", ");
}

export async function setOrderStatus(ctx: CounterContext, orderId: string, from: string, to: string, note: string | null) {
  if (from === to) return;
  const updated = await ctx.db
    .updateTable("orders")
    .set({
      status: to,
      ...(to === "completed" ? { completed_at: ctx.at } : {}),
      ...(to === "cancelled" ? { cancelled_at: ctx.at } : {}),
    })
    .where("id", "=", orderId)
    .where("status", "=", from)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) > 0) {
    await ctx.db
      .insertInto("order_status_history")
      .values({ order_id: orderId, from_status: from, to_status: to, actor_type: "staff", actor_id: ctx.actor.membershipId, note, created_at: ctx.at })
      .execute();
    // A voucher or points still held for the order (one paid online first) are given back with it (ADR-035).
    if (to === "cancelled") await releaseOrderLoyalty(ctx.db, ctx.device.merchantId, orderId, ctx.at);
  }
}

// ---------------------------------------------------------------- Reading orders

export interface OrderItemView {
  id: string;
  dishId: string;
  optionId: string | null;
  name: string;
  groupName: string | null;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  note: string | null;
  kitchenStatus: string | null;
  sentToKitchen: boolean;
  voided: boolean;
  voidReason: string | null;
  /** An open-price line's range when sold; `outsideOpenPrice` marks a synced offline price outside it. */
  openPrice: { min: number; max: number } | null;
  outsideOpenPrice: boolean;
  /**
   * A top-level line that can still be taken off without a PIN (#363): until when, on the server's
   * clock, by the rule the void and cancel apply (`pinFreeVoid`); `until` null while a scheduled order
   * is held. Null once it needs `order.void` or a manager's PIN, and on customizations.
   */
  pinFree: { until: Date | null } | null;
  options: OrderItemView[];
}

/**
 * One order with its items and payments. `today` is the store's current business date at `now`, so
 * Counter can name an order from an earlier day ("A001 kemarin"; numbers restart each day, #227).
 */
/**
 * The dishes of a guest order waiting for its payment at the counter (#442) that the store's stock no
 * longer covers, by the rule placement refuses with (`shortStock`: counted, the store sells out at zero,
 * and less on hand than the order's live lines need). Counter warns before the money is taken; the
 * payment still goes through, since the order was never a reservation (PM, option A).
 */
async function stockShortNames(db: Kysely<DB>, storeId: string, orderId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("order_items as oi")
    .innerJoin("orders as o", "o.id", "oi.order_id")
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "oi.dish_id").onRef("d.merchant_id", "=", "o.merchant_id"))
    .leftJoin("store_stock as s", (join) => join.onRef("s.dish_id", "=", "oi.dish_id").on("s.store_id", "=", storeId))
    .select(["d.name", sql<string>`sum(oi.qty)`.as("needed"), sql<string>`coalesce(max(s.qty_on_hand), 0)`.as("on_hand")])
    .where("oi.order_id", "=", orderId)
    .where("o.store_id", "=", storeId)
    .where("oi.voided_at", "is", null)
    .where("d.track_stock", "=", true)
    .where(sql<boolean>`coalesce(s.auto_sold_out, true)`)
    .groupBy(["d.id", "d.name"])
    .orderBy("d.name")
    .execute();
  return rows.filter((row) => Number(row.on_hand) < Number(row.needed)).map((row) => row.name);
}

export async function getOrder(db: Kysely<DB>, storeId: string, orderId: string, now: Date = new Date()) {
  const order = await db
    .selectFrom("orders as o")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    // The store's clock, for `today`; read with the order so the sheet needs no second query.
    .innerJoin("stores as st", "st.id", "o.store_id")
    .leftJoin("store_settings as ss", "ss.store_id", "o.store_id")
    .leftJoin("merchant_settings as ms", "ms.merchant_id", "o.merchant_id")
    .select([
      "st.timezone as store_timezone",
      sql<string | null>`coalesce(ss.business_day_cutoff, ms.business_day_cutoff)::text`.as("store_cutoff"),
      "o.id",
      "o.order_no",
      "o.queue_number",
      "o.buzzer_number",
      "o.channel",
      "o.source",
      "o.status",
      "o.payment_status",
      "o.is_test",
      "o.table_id",
      "t.code as table_code",
      "o.table_session_id",
      sql<string>`o.business_date::text`.as("business_date"),
      "o.customer_name",
      "o.customer_phone",
      "o.notes",
      "o.order_mode_name",
      "o.form_answers",
      "o.guest_count",
      "o.subtotal",
      "o.discount_total",
      "o.charge_total",
      "o.rounding_amount",
      "o.grand_total",
      "o.placed_at",
      "o.scheduled_at",
      "o.kitchen_release_at",
      "o.kitchen_released_at",
      "o.kitchen_awaits_payment",
      "o.synced_at",
      "o.device_id",
      "o.paid_at",
      "o.completed_at",
      "o.cancel_reason",
      "o.shift_id",
      "o.created_by",
      "o.device_created_at",
      "o.offline_price_diff",
    ])
    .where("o.id", "=", orderId)
    .where("o.store_id", "=", storeId)
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");

  // The order's money is its bill's when it is on one: a bill payment has no order id (review of #236).
  const target = paymentTarget(order);
  const [items, charges, discounts, payments, refunds, bill] = await Promise.all([
    db.selectFrom("order_items").selectAll().where("order_id", "=", orderId).orderBy("depth").orderBy("sort_order").execute(),
    db.selectFrom("order_charges").selectAll().where("order_id", "=", orderId).orderBy("sequence").execute(),
    db.selectFrom("order_discounts").selectAll().where("order_id", "=", orderId).execute(),
    db
      .selectFrom("payments as p")
      .innerJoin("merchant_payment_methods as m", "m.id", "p.merchant_payment_method_id")
      .select([
        "p.id",
        "p.order_id",
        "m.payment_method_code as method",
        "p.amount",
        "p.amount_tendered",
        "p.change_amount",
        "p.reference_no",
        "p.status",
        "p.paid_at",
        // What the payment still keeps after every refund on it, from any order of its bill.
        keptAmount("p").as("kept"),
      ])
      .where((eb) => (target.kind === "session" ? eb.or([eb("p.order_id", "=", orderId), eb("p.table_session_id", "=", target.id)]) : eb("p.order_id", "=", orderId)))
      .orderBy("p.created_at")
      .execute(),
    // Money given back for this order (#158): cash at once, other methods waiting in Studio.
    db
      .selectFrom("refunds as r")
      .innerJoin("payments as p", "p.id", "r.payment_id")
      .innerJoin("merchant_payment_methods as m", "m.id", "p.merchant_payment_method_id")
      .select(["r.id", "r.payment_id", "m.payment_method_code as method", "r.amount", "r.status", "r.reason", "r.created_at"])
      .where("r.order_id", "=", orderId)
      .where("r.status", "<>", "failed")
      .orderBy("r.created_at")
      .orderBy("r.id")
      .execute(),
    target.kind === "session" ? db.selectFrom("table_sessions").select("grand_total").where("id", "=", target.id).executeTakeFirst() : undefined,
  ]);

  // What the payments keep, the order's or its bill's: a void or cancel may give some of it back (#158).
  const keptTotal = payments.filter((p) => p.status === "paid").reduce((sum, p) => sum + Math.max(Number(p.kept), 0), 0);
  const nodes = new Map<string, OrderItemView>();
  const roots: OrderItemView[] = [];
  // A closed order has nothing left to take off.
  const closedStatus = ["cancelled", "expired", "refunded", "completed"].includes(order.status);
  for (const row of items) {
    const openPrice =
      row.open_price_min === null || row.open_price_max === null ? null : { min: Number(row.open_price_min), max: Number(row.open_price_max) };
    const node: OrderItemView = {
      id: row.id,
      dishId: row.dish_id,
      optionId: row.customization_option_id,
      name: row.name_snapshot,
      groupName: row.group_name_snapshot,
      qty: row.qty,
      unitPrice: Number(row.unit_price),
      lineTotal: Number(row.line_total),
      note: row.note,
      kitchenStatus: row.kitchen_status,
      // The kitchen got the ticket: it went to the printer or printed, not only queued (#420).
      sentToKitchen: row.kitchen_sent_at !== null,
      voided: row.voided_at !== null,
      voidReason: row.void_reason,
      openPrice,
      outsideOpenPrice: outsideOpenPrice(Number(row.unit_price), openPrice),
      pinFree: row.depth === 0 && !closedStatus ? pinFreeVoid(row, order, now, { moneyKept: keptTotal > 0 }) : null,
      options: [],
    };
    nodes.set(row.id, node);
    if (row.parent_order_item_id) nodes.get(row.parent_order_item_id)?.options.push(node);
    else roots.push(node);
  }

  // The order's own payments; a bill's are counted on the bill.
  const paidTotal = payments.filter((p) => p.status === "paid" && p.order_id === orderId).reduce((sum, p) => sum + Number(p.amount), 0);
  // What a void or cancel could give back: what the payments keep (above) less what the order (or its bill) owes.
  const owedTotal = bill ? Number(bill.grand_total) : order.status === "cancelled" ? 0 : Number(order.grand_total);
  return {
    id: order.id,
    orderNo: order.order_no,
    /** A test order from Studio's "Coba" (ADR-058): shown as UJI, takes no payment, can be deleted. */
    isTest: order.is_test,
    queueNumber: order.queue_number,
    /** The pager number (ADR-098); an addition to the contract, so an older Counter ignores it. */
    buzzerNumber: order.buzzer_number,
    channel: order.channel,
    source: order.source,
    status: order.status,
    paymentStatus: order.payment_status,
    table: order.table_id ? { id: order.table_id, code: order.table_code } : null,
    tableSessionId: order.table_session_id,
    businessDate: order.business_date,
    today: businessDateAt(now, order.store_timezone, order.store_cutoff ?? "00:00"),
    /** The server's time of this read, so Counter counts `pinFree.until` down without trusting its own clock (#363). */
    serverNow: now,
    customerName: order.customer_name,
    // Masked: the till never gets a guest's full number back (#403). Paying from Pesanan names it (#606).
    customerPhoneMasked: order.customer_phone ? maskPhone(order.customer_phone) : null,
    notes: order.notes,
    /** The store's order mode the guest ordered through (ADR-038), and their answers to its form. */
    modeName: order.order_mode_name,
    formAnswers: readFormAnswers(order.form_answers).map(({ label, value }) => ({ label, value })),
    guestCount: order.guest_count,
    subtotal: Number(order.subtotal),
    discountTotal: Number(order.discount_total),
    chargeTotal: Number(order.charge_total),
    roundingAmount: Number(order.rounding_amount),
    grandTotal: Number(order.grand_total),
    paidTotal,
    // A cancelled order keeps its totals as the record of what was sold, but owes nothing.
    outstanding: order.table_session_id || order.status === "cancelled" ? 0 : Math.max(Number(order.grand_total) - paidTotal, 0),
    placedAt: order.placed_at,
    /** Pickup time of a scheduled takeaway order (ADR-043); null = as soon as ready. */
    scheduledAt: order.scheduled_at,
    /** When its kitchen ticket and POS push go; null once released or when not scheduled. */
    kitchenHeldUntil: order.kitchen_release_at && !order.kitchen_released_at ? order.kitchen_release_at : null,
    /** A guest order paid at the counter: nothing reaches the kitchen, stock or the POS until it is paid in full (#442). */
    kitchenAwaitsPayment: order.kitchen_awaits_payment,
    /** Rp0 with nothing ever taken: Counter asks for no payment and tags it "Tidak perlu bayar" (#534). */
    nothingDue: nothingDue({ grandTotal: Number(order.grand_total), paymentStatus: order.payment_status }),
    /** While it waits: dishes its stock no longer covers, for a warning before payment that never blocks it (#442). */
    stockShort: order.kitchen_awaits_payment && !closedStatus ? await stockShortNames(db, storeId, orderId) : [],
    paidAt: order.paid_at,
    completedAt: order.completed_at,
    cancelReason: order.cancel_reason,
    shiftId: order.shift_id,
    createdBy: order.created_by,
    offline: order.device_created_at !== null,
    offlinePriceDiff: order.offline_price_diff === null ? null : Number(order.offline_price_diff),
    items: roots,
    charges: charges.map((c) => ({
      type: c.type,
      name: c.name,
      rate: c.rate,
      baseAmount: Number(c.base_amount),
      amount: Number(c.amount),
      isInclusive: c.is_inclusive,
    })),
    discounts: discounts.map((d) => ({
      id: d.id,
      name: d.name,
      amount: Number(d.amount),
      reason: d.reason,
      // Typed in at the till (#413): the order sheet offers "Hapus"; a promo or a voucher it does not.
      manual: d.applied_by !== null && d.promotion_id === null && d.crm_voucher_redemption_id === null,
      // A member voucher used at the till (#403): removable before any payment, which gives it back.
      memberVoucher: d.applied_by !== null && d.crm_voucher_redemption_id !== null,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      method: p.method,
      amount: Number(p.amount),
      tendered: p.amount_tendered === null ? null : Number(p.amount_tendered),
      change: p.change_amount === null ? null : Number(p.change_amount),
      referenceNo: p.reference_no,
      status: p.status,
      paidAt: p.paid_at,
      kept: Number(p.kept),
      // Null for a payment of the order's bill rather than of the order itself.
      orderId: p.order_id,
    })),
    keptTotal,
    owedTotal,
    refunds: refunds.map((r) => ({
      id: r.id,
      paymentId: r.payment_id,
      method: r.method,
      amount: Number(r.amount),
      status: r.status,
      reason: r.reason,
      createdAt: r.created_at,
    })),
    refundTotal: refunds.reduce((sum, r) => sum + Number(r.amount), 0),
  };
}

export type OrderView = Awaited<ReturnType<typeof getOrder>>;

/**
 * Orders of the store's current business date that still need the cashier (unpaid, or not yet served),
 * every order of the date, or the scheduled ones still to be picked up, soonest pickup first (ADR-043).
 */
export async function listOrders(
  ctx: Pick<CounterContext, "db" | "device" | "now">,
  filter: { scope: "open" | "today" | "scheduled"; businessDate?: string },
) {
  const runtime = await loadStoreRuntime(ctx.db, ctx.device.storeId);
  // A requested `date` only filters the list (Laporan for another day); each row's `today` stays the
  // store's current business date, so the day label means the same thing on every screen.
  const today = businessDate(runtime, ctx.now);
  const date = filter.businessDate ?? today;
  let query = ctx.db
    .selectFrom("orders as o")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .select([
      "o.id",
      "o.order_no",
      "o.queue_number",
      "o.buzzer_number",
      "o.channel",
      "o.source",
      "o.status",
      "o.payment_status",
      "t.code as table_code",
      "o.table_session_id",
      "o.customer_name",
      "o.order_mode_name",
      "o.grand_total",
      "o.placed_at",
      "o.scheduled_at",
      "o.is_test",
      sql<string>`o.business_date::text`.as("business_date"),
    ])
    .where("o.store_id", "=", ctx.device.storeId)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    // A test order past its time is gone from Counter before the sweep deletes it (ADR-058).
    .where((eb) => eb.or([eb("o.is_test", "=", false), eb("o.test_expires_at", ">", ctx.now)]));
  if (filter.scope === "scheduled") {
    const rows = await query
      .where("o.scheduled_at", "is not", null)
      .where("o.status", "not in", ["cancelled", "expired", "refunded", "completed"])
      .orderBy("o.scheduled_at")
      .limit(500)
      .execute();
    return rows.map((row) => orderRow(row, today));
  }
  if (filter.scope === "open") {
    // Open orders from earlier days stay visible until someone settles them.
    query = query
      .where("o.status", "not in", ["cancelled", "expired", "refunded", "completed"])
      .where("o.business_date", "<=", sql<Date>`${date}::date`);
  } else {
    query = query.where("o.business_date", "=", sql<Date>`${date}::date`);
  }
  const rows = await query.orderBy("o.placed_at", "desc").limit(500).execute();
  return rows.map((row) => orderRow(row, today));
}

/**
 * `businessDate` is the order's business day and `today` the store's current one, so Counter can tell
 * yesterday's A001 from today's (order numbers restart each business day).
 */
function orderRow(row: {
  id: string;
  order_no: string;
  queue_number: string | null;
  buzzer_number: number | null;
  channel: string;
  source: string;
  status: string;
  payment_status: string;
  table_code: string | null;
  table_session_id: string | null;
  customer_name: string | null;
  order_mode_name: string | null;
  grand_total: string | number | bigint;
  placed_at: Date;
  scheduled_at: Date | null;
  is_test: boolean;
  business_date: string;
}, today: string) {
  return {
    id: row.id,
    orderNo: row.order_no,
    queueNumber: row.queue_number,
    buzzerNumber: row.buzzer_number,
    channel: row.channel,
    source: row.source,
    status: row.status,
    paymentStatus: row.payment_status,
    tableCode: row.table_code,
    tableSessionId: row.table_session_id,
    customerName: row.customer_name,
    modeName: row.order_mode_name,
    grandTotal: Number(row.grand_total),
    nothingDue: nothingDue({ grandTotal: Number(row.grand_total), paymentStatus: row.payment_status }),
    placedAt: row.placed_at,
    scheduledAt: row.scheduled_at,
    isTest: row.is_test,
    businessDate: row.business_date,
    today,
  };
}
