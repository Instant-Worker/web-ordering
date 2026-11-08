import { effectiveTiming, isPaymentTiming } from "@/lib/stores/channel-rules";
import { getPublicGateway } from "@/server/payments/gateway";
import { sql } from "kysely";
import type { PrinterRole } from "@/lib/printing/roles";
import type { Json } from "@/server/db/types";
import { requirePermission } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import type { PrinterConnection, PrinterDriver } from "@/lib/printing/bridge";
import { PrinterRuleError, checkPrinter, checkRoutes, keepsRoutes, requireRoutable } from "@/server/printing/rules";
import { isPausedNow } from "@/lib/stores/pause";
import { PRINTER_NAME_TAKEN, printerNameTaken } from "@/server/printing/names";
import { resolvePrintSettings } from "@/server/printing/settings";
import { queueAvailabilityNotices } from "./printing";
import { storesTakingCounterMoney } from "@/server/payments/counter-cash";

/*
 * The store settings a cashier may change from Counter: pausing online orders, the receipt footer,
 * sold-out dishes, and the store's printers and kitchen routes. Every change bumps
 * `store_settings.version` (other devices pull again) and is written to `settings_audit_log` with
 * `changed_via = 'console'`.
 */

async function audit(ctx: CounterContext, table: string, recordId: string, oldValue: unknown, newValue: unknown) {
  await ctx.db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      table_name: table,
      record_id: recordId,
      changed_by: ctx.actor.membershipId,
      changed_via: "console",
      device_id: ctx.device.id,
      old_value: oldValue === null ? null : (JSON.stringify(oldValue) as unknown as Json),
      new_value: newValue === null ? null : (JSON.stringify(newValue) as unknown as Json),
      created_at: ctx.at,
    })
    .execute();
}

/** Bumps the store's config version so every device knows to pull. */
export async function bumpStoreVersion(ctx: CounterContext, set: Record<string, unknown> = {}) {
  await ctx.db
    .insertInto("store_settings")
    .values({ store_id: ctx.device.storeId, ...set, updated_at: ctx.now, updated_by: ctx.actor.membershipId, updated_via: "console" })
    .onConflict((oc) =>
      oc.column("store_id").doUpdateSet({
        ...set,
        version: sql`store_settings.version + 1`,
        updated_at: ctx.now,
        updated_by: ctx.actor.membershipId,
        updated_via: "console",
      }),
    )
    .execute();
}

export async function getStoreConfig(ctx: Pick<CounterContext, "db" | "device">) {
  const [settings, own, channels] = await Promise.all([
    ctx.db
      .selectFrom("effective_store_settings")
      .selectAll()
      .where("store_id", "=", ctx.device.storeId)
      .executeTakeFirstOrThrow(),
    ctx.db
      .selectFrom("store_settings as ss")
      .select(["ss.version", "ss.paused_until", "ss.receipt_footer", "ss.updated_at", "ss.print_takeaway_receipt", "ss.print_shift_sales", "ss.print_table_checker", "ss.print_sold_out"])
      .where("ss.store_id", "=", ctx.device.storeId)
      .executeTakeFirst(),
    ctx.db
      .selectFrom("store_channels")
      .select(["channel", "is_enabled", "payment_timing", "dine_in_mode"])
      .where("store_id", "=", ctx.device.storeId)
      .orderBy("channel")
      .execute(),
  ]);
  // What guests get right now (ADR-034): pay-first channels are paid at the counter while no gateway is on.
  const gatewayOn = channels.some((c) => c.payment_timing === "pay_per_order") && Boolean(await getPublicGateway(ctx.db, ctx.device.merchantId));
  const merchant = await ctx.db
    .selectFrom("merchant_settings")
    .select(["receipt_footer", "allow_item_notes", "max_qty_per_item", "print_takeaway_receipt", "print_shift_sales", "print_table_checker", "print_sold_out"])
    .where("merchant_id", "=", ctx.device.merchantId)
    .executeTakeFirstOrThrow();
  return {
    version: own?.version ?? 0,
    orderNumberMode: settings.order_number_mode,
    queuePrefix: settings.queue_prefix,
    businessDayCutoff: settings.business_day_cutoff,
    soldOutDisplay: settings.sold_out_display,
    webOrderingMode: settings.web_ordering_mode,
    // A timed pause that has run out reads as not paused, as it does for guests.
    isPaused: isPausedNow(Boolean(settings.is_paused), own?.paused_until ? new Date(own.paused_until) : null),
    pausedUntil: own?.paused_until ?? null,
    receiptFooter: own?.receipt_footer ?? merchant.receipt_footer,
    // The store's own setting over the merchant's, as createOrder reads it (#397).
    allowItemNotes: settings.allow_item_notes ?? merchant.allow_item_notes,
    // "Jumlah maksimal per item": the store's own, else the merchant's, as createOrder enforces it (#272).
    maxQtyPerItem: settings.max_qty_per_item ?? merchant.max_qty_per_item,
    maxModifierDepth: settings.max_modifier_depth,
    // What Counter prints by itself, from Studio (#122).
    printing: resolvePrintSettings(own, merchant),
    channels: channels.map((c) => ({
      channel: c.channel,
      isEnabled: c.is_enabled,
      paymentTiming: isPaymentTiming(c.payment_timing) ? effectiveTiming(c.payment_timing, gatewayOn) : c.payment_timing,
      dineInMode: c.dine_in_mode,
    })),
    updatedAt: own?.updated_at ?? null,
  };
}

export async function updateStoreConfig(
  ctx: CounterContext,
  input: { isPaused?: boolean; pausedUntil?: Date | null; receiptFooter?: string | null },
) {
  requirePermission(ctx.actor, "store.write");
  if (input.pausedUntil && input.pausedUntil <= ctx.now) throw new CounterError("invalid_input", "pausedUntil: harus waktu yang akan datang");
  const before = await ctx.db
    .selectFrom("store_settings")
    .select(["is_paused", "paused_until", "receipt_footer"])
    .where("store_id", "=", ctx.device.storeId)
    .executeTakeFirst();
  const set: Record<string, unknown> = {};
  if (input.isPaused !== undefined) {
    set.is_paused = input.isPaused;
    // Resuming clears the timer; pausing without one pauses until someone resumes.
    set.paused_until = input.isPaused ? (input.pausedUntil ?? null) : null;
    // The Counter has no field for the guest note, so a note set in Studio for an earlier pause is dropped.
    set.pause_message = null;
  }
  if (input.receiptFooter !== undefined) set.receipt_footer = input.receiptFooter;
  if (!Object.keys(set).length) return getStoreConfig(ctx);

  await bumpStoreVersion(ctx, set);
  await audit(ctx, "store_settings", ctx.device.storeId, before ?? null, set);
  return getStoreConfig(ctx);
}

export const COUNTER_CHANNELS = ["dine_in", "takeaway", "delivery"] as const;

/**
 * Switches one of the store's own channels on or off (KSR-07, ADR-110). Needs `store.write`, online only
 * (the command is `onlineOnly`). Orders already placed are untouched; guests and Counter are refused on
 * the channel from the next order. The row is locked, so two devices (or Counter and Studio) switching
 * the same channel wait for each other and only a real change is audited. A channel paid at the till
 * is not switched on while the till could take no money, as Studio refuses it too.
 */
export async function setStoreChannel(ctx: CounterContext, input: { channel: (typeof COUNTER_CHANNELS)[number]; isEnabled: boolean }) {
  requirePermission(ctx.actor, "store.write");
  const row = await ctx.db
    .selectFrom("store_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select(["c.is_enabled", "c.payment_timing"])
    .where("c.store_id", "=", ctx.device.storeId)
    .where("s.merchant_id", "=", ctx.device.merchantId)
    .where("c.channel", "=", input.channel)
    .forUpdate("c")
    .executeTakeFirst();
  if (!row) throw new CounterError("unprocessable", `Cara pesan ${input.channel} tidak ada di toko ini.`, { channel: input.channel });
  if (row.is_enabled === input.isEnabled) return getStoreConfig(ctx);
  const paysAtTill = row.payment_timing === "pay_at_counter" || row.payment_timing === "open_bill";
  if (input.isEnabled && paysAtTill && !(await storesTakingCounterMoney(ctx.db, ctx.device.merchantId, [ctx.device.storeId])).has(ctx.device.storeId)) {
    throw new CounterError("unprocessable", "Toko ini belum bisa menerima bayar di kasir. Minta Owner mengaktifkan Tunai di Pembayaran dulu.", { channel: input.channel });
  }
  await ctx.db
    .updateTable("store_channels")
    .set({ is_enabled: input.isEnabled })
    .where("store_id", "=", ctx.device.storeId)
    .where("channel", "=", input.channel)
    .execute();
  await bumpStoreVersion(ctx);
  await audit(ctx, "store_channels", ctx.device.storeId, { channel: input.channel, isEnabled: row.is_enabled }, { channel: input.channel, isEnabled: input.isEnabled });
  return getStoreConfig(ctx);
}

/**
 * Marks a dish sold out (or back) at this store, on the given channels or on every channel the store
 * sells on. Runs in one transaction that holds the dish row: two devices (or Counter and Studio, which
 * takes the same lock) changing the same dish wait for each other, so the second reads what the first
 * wrote and only real changes print a notice.
 */
export async function setDishAvailability(ctx: CounterContext, input: DishAvailabilityInput) {
  requirePermission(ctx.actor, "menu.availability");
  // Commands already run in a transaction (applyCommand); a direct call gets its own.
  return ctx.db.isTransaction ? applyDishAvailability(ctx, input) : ctx.db.transaction().execute((trx) => applyDishAvailability({ ...ctx, db: trx }, input));
}

interface DishAvailabilityInput {
  dishId: string;
  isAvailable: boolean;
  channels?: string[];
}

async function applyDishAvailability(ctx: CounterContext, input: DishAvailabilityInput) {
  const dish = await ctx.db
    .selectFrom("dishes")
    .select(["id", "name"])
    .where("id", "=", input.dishId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!dish) throw notFound("Menu");

  const storeChannels = await ctx.db.selectFrom("store_channels").select(["channel", "is_enabled"]).where("store_id", "=", ctx.device.storeId).execute();
  const channels = input.channels ?? storeChannels.map((row) => row.channel);
  for (const channel of channels) {
    if (!storeChannels.some((row) => row.channel === channel)) throw new CounterError("unprocessable", `Cara pesan ${channel} tidak ada di toko ini.`, { channel });
  }
  // Read under the dish lock, so it is what the last writer committed. A channel without a row is
  // available; a channel whose value does not change prints nothing.
  const rows = await ctx.db
    .selectFrom("store_dish_prices")
    .select(["channel", "is_available"])
    .where("store_id", "=", ctx.device.storeId)
    .where("dish_id", "=", dish.id)
    .where("channel", "in", channels)
    .execute();
  const before = channels.map((channel) => ({ channel, is_available: rows.find((row) => row.channel === channel)?.is_available ?? true }));
  await ctx.db
    .insertInto("store_dish_prices")
    .values(channels.map((channel) => ({ store_id: ctx.device.storeId, dish_id: dish.id, channel, is_available: input.isAvailable })))
    .onConflict((oc) => oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ is_available: input.isAvailable }))
    .execute();
  // Studio offers only enabled channels, so the notice counts only those: "every channel" means the
  // same set from either app (#134).
  const enabled = storeChannels.filter((row) => row.is_enabled).map((row) => row.channel);
  const changes = before
    .filter((row) => row.is_available !== input.isAvailable && enabled.includes(row.channel))
    .map((row) => ({ channel: row.channel, isAvailable: input.isAvailable }));
  await bumpStoreVersion(ctx);
  await audit(ctx, "store_dish_prices", dish.id, before, { channels, isAvailable: input.isAvailable });
  const printJobs = ctx.offline
    ? []
    : await queueAvailabilityNotices(ctx.db, {
        merchantId: ctx.device.merchantId,
        storeId: ctx.device.storeId,
        dishName: dish.name,
        changes,
        storeChannels: enabled,
        membershipId: ctx.actor.membershipId,
        deviceId: ctx.device.id,
        via: "counter",
        at: ctx.at,
      });
  return { dishId: dish.id, name: dish.name, isAvailable: input.isAvailable, channels, printJobs };
}

export async function listPrinters(ctx: Pick<CounterContext, "db" | "device">) {
  const [printers, routes] = await Promise.all([
    ctx.db
      .selectFrom("printers")
      .select(["id", "name", "role", "driver", "connection", "address", "paper_width_mm", "device_id", "copies", "is_active", "opens_drawer", "accept_unconfirmed"])
      .where("store_id", "=", ctx.device.storeId)
      .orderBy("name")
      .execute(),
    ctx.db
      .selectFrom("print_routes as r")
      .innerJoin("printers as p", "p.id", "r.printer_id")
      .select(["r.printer_id", "r.category_id", "r.dish_id"])
      .where("p.store_id", "=", ctx.device.storeId)
      .execute(),
  ]);
  return printers.map((p) => ({
    id: p.id,
    name: p.name,
    role: p.role,
    driver: p.driver,
    connection: p.connection,
    address: p.address,
    paperWidthMm: p.paper_width_mm,
    deviceId: p.device_id,
    copies: p.copies,
    isActive: p.is_active,
    opensDrawer: p.opens_drawer,
    acceptUnconfirmed: p.accept_unconfirmed,
    routes: {
      categoryIds: routes.filter((r) => r.printer_id === p.id && r.category_id).map((r) => r.category_id!),
      dishIds: routes.filter((r) => r.printer_id === p.id && r.dish_id).map((r) => r.dish_id!),
    },
  }));
}

export interface PrinterInput {
  id: string;
  name: string;
  role: PrinterRole;
  driver: PrinterDriver;
  connection: PrinterConnection;
  address?: string;
  paperWidthMm: 58 | 80;
  copies: number;
  isActive: boolean;
  /** Bluetooth, USB and built-in printers belong to the device that drives them. */
  onThisDevice: boolean;
  /** A cash drawer is wired to this receipt printer. */
  opensDrawer?: boolean;
  /** Plain ESC/POS only: count a fully written job as printed (ADR-027). Defaults to on for ESC/POS. */
  acceptUnconfirmed?: boolean;
}

/** Runs a shared printer rule and answers its refusal as invalid input on the same field. */
function printerRule<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof PrinterRuleError) throw new CounterError("invalid_input", error.message, { field: error.field });
    throw error;
  }
}

export async function savePrinter(ctx: CounterContext, input: PrinterInput) {
  requirePermission(ctx.actor, "store.write");
  const { connection, address } = printerRule(() =>
    checkPrinter({
      role: input.role,
      driver: input.driver,
      connection: input.connection,
      address: input.address,
      paperWidthMm: input.paperWidthMm,
      copies: input.copies,
      opensDrawer: input.opensDrawer ?? false,
      onDevice: input.onThisDevice,
    }),
  );
  const existing = await ctx.db.selectFrom("printers").selectAll().where("id", "=", input.id).executeTakeFirst();
  if (existing && existing.store_id !== ctx.device.storeId) throw new CounterError("conflict", "Id printer sudah dipakai.");
  if (input.isActive && (await printerNameTaken(ctx.db, ctx.device.storeId, input.name, input.id))) {
    throw new CounterError("conflict", PRINTER_NAME_TAKEN, { field: "name" });
  }
  const values = {
    name: input.name,
    role: input.role,
    driver: input.driver,
    connection,
    address,
    paper_width_mm: input.paperWidthMm,
    copies: input.copies,
    is_active: input.isActive,
    device_id: input.onThisDevice ? ctx.device.id : null,
    opens_drawer: input.opensDrawer ?? false,
    accept_unconfirmed: input.driver === "escpos" && (input.acceptUnconfirmed ?? true),
  };
  if (existing) {
    await ctx.db.updateTable("printers").set(values).where("id", "=", input.id).execute();
    if (!keepsRoutes(input.role)) await ctx.db.deleteFrom("print_routes").where("printer_id", "=", input.id).execute();
  }
  else await ctx.db.insertInto("printers").values({ id: input.id, store_id: ctx.device.storeId, ...values }).execute();
  await bumpStoreVersion(ctx);
  await audit(ctx, "printers", input.id, existing ?? null, values);
  return (await listPrinters(ctx)).find((p) => p.id === input.id)!;
}

/** Replaces a kitchen printer's routes: the categories and dishes it prints. No routes = default kitchen printer. */
export async function setPrintRoutes(ctx: CounterContext, input: { printerId: string; categoryIds: string[]; dishIds: string[] }) {
  requirePermission(ctx.actor, "store.write");
  const printer = await ctx.db
    .selectFrom("printers")
    .select(["id", "role"])
    .where("id", "=", input.printerId)
    .where("store_id", "=", ctx.device.storeId)
    .executeTakeFirst();
  if (!printer) throw notFound("Printer");
  try {
    requireRoutable(printer.role);
  } catch (error) {
    if (error instanceof PrinterRuleError) throw new CounterError("unprocessable", error.message);
    throw error;
  }
  const routes = printerRule(() => checkRoutes(input.categoryIds, input.dishIds));

  if (routes.categoryIds.length) {
    const found = await ctx.db
      .selectFrom("categories")
      .select("id")
      .where("id", "in", routes.categoryIds)
      .where("merchant_id", "=", ctx.device.merchantId)
      .execute();
    if (found.length !== routes.categoryIds.length) throw notFound("Kategori");
  }
  if (routes.dishIds.length) {
    const found = await ctx.db
      .selectFrom("dishes")
      .select("id")
      .where("id", "in", routes.dishIds)
      .where("merchant_id", "=", ctx.device.merchantId)
      .execute();
    if (found.length !== routes.dishIds.length) throw notFound("Menu");
  }
  const before = await listPrinters(ctx);
  await ctx.db.deleteFrom("print_routes").where("printer_id", "=", printer.id).execute();
  const rows = [
    ...routes.categoryIds.map((id) => ({ printer_id: printer.id, category_id: id, dish_id: null })),
    ...routes.dishIds.map((id) => ({ printer_id: printer.id, category_id: null, dish_id: id })),
  ];
  if (rows.length) await ctx.db.insertInto("print_routes").values(rows).execute();
  await bumpStoreVersion(ctx);
  await audit(ctx, "print_routes", printer.id, before.find((p) => p.id === printer.id)?.routes ?? null, {
    categoryIds: routes.categoryIds,
    dishIds: routes.dishIds,
  });
  return (await listPrinters(ctx)).find((p) => p.id === printer.id)!;
}
