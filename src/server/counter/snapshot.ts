import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { loadStorePricing } from "@/server/pricing/store-pricing";
import type { CounterActor, CounterDevice } from "./auth";
import { counterCategories, dishPrice, isDishAvailable, loadCatalog, markedSoldOut, onCounterMenu, optionPrice } from "./catalog";
import { COUNTER_CHANNELS } from "./orders";
import { listEdcTerminals } from "@/server/payments/edc-terminals";
import { listCounterPaymentMethods } from "./payments";
import { counterQrisAvailability } from "./qris";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { otpSendingAvailable } from "@/server/crm/providers";
import { crmDb } from "@/server/crm/db";
import { readSavedProgram } from "@/server/crm/program";
import { currentShift } from "./shifts";
import { getStoreConfig, listPrintStations } from "./store-config";
import { listTables } from "./tables";
import { brandForDevice, getStoreBrand } from "@/server/brand/read";
import { isClosedToday } from "@/server/stores/availability";

/*
 * What a device keeps to work offline: the menu with prices per channel, charge rules and rounding
 * (so it can price an order the way the server would), payment methods and EDC machines, print stations and
 * routes, tables.
 * `cursor` is a hash of the slow-changing part; a device that already has it gets only the live part
 * (tables and its shift) back.
 */

export async function buildSnapshot(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, cursor: string | null, now: Date = new Date()) {
  const ctx = { db, device };
  const config = await getStoreConfig(ctx);
  const deviceRow = await db.selectFrom("ordering_devices").select("allowed_channels").where("id", "=", device.id).executeTakeFirstOrThrow();
  const channels = COUNTER_CHANNELS.filter(
    (channel) =>
      config.channels.some((c) => c.channel === channel && c.isEnabled) &&
      (!deviceRow.allowed_channels || deviceRow.allowed_channels.includes(channel)),
  );

  const catalog = await loadCatalog(db, device.merchantId, device.storeId);
  const program = await readSavedProgram(crmDb(db), device.merchantId);
  const brand = await getStoreBrand(db, device.merchantId, device.storeId);
  const pricing = Object.fromEntries(
    await Promise.all(channels.map(async (channel) => [channel, await loadStorePricing(db, device.merchantId, device.storeId, channel)] as const)),
  );
  const [paymentMethods, edcTerminals, qris, printStations, tables, shift, closedToday] = await Promise.all([
    listCounterPaymentMethods(ctx),
    listEdcTerminals(db, device.merchantId, device.storeId, { activeOnly: true }),
    counterQrisAvailability(db, device),
    listPrintStations(ctx),
    listTables(ctx),
    currentShift(ctx),
    isClosedToday(db, device.storeId, device.timezone, now),
  ]);

  const perChannel = <T>(fn: (channel: string) => T) => Object.fromEntries(channels.map((channel) => [channel, fn(channel)]));
  const menu = {
    // "Jumlah maksimal per item" from Studio, the store's own or the merchant's: the till caps its add
    // buttons at it, and POST orders refuses an online order over it (#272).
    maxQtyPerItem: config.maxQtyPerItem,
    categories: counterCategories(catalog),
    // An item the store does not sell is left off, not shown as "Habis" (#421).
    dishes: [...catalog.dishes.values()]
      .filter(onCounterMenu)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((dish) => ({
        id: dish.id,
        name: dish.name,
        kind: dish.kind,
        sku: dish.sku,
        plu: dish.plu,
        taxCategoryId: dish.taxCategoryId,
        imageUrl: dish.imageUrl,
        trackStock: dish.trackStock,
        qtyOnHand: dish.trackStock ? (dish.qtyOnHand ?? 0) : null,
        soldOut: markedSoldOut(dish, channels),
        price: perChannel((channel) => dishPrice(dish, channel)),
        // The cashier types an open-price dish's price within this range when adding it.
        openPrice: dish.openPrice,
        buttonColor: dish.buttonColor,
        available: perChannel((channel) => isDishAvailable(dish, channel)),
        groups: (catalog.groupsByDish.get(dish.id) ?? []).map((group) => ({
          id: group.id,
          name: group.name,
          minSelect: group.minSelect,
          maxSelect: group.maxSelect,
          options: group.optionIds
            .map((id) => catalog.options.get(id)!)
            .filter((option) => {
              const child = catalog.dishes.get(option.childDishId);
              return child !== undefined && onCounterMenu(child);
            })
            .map((option) => ({
              id: option.id,
              dishId: option.childDishId,
              name: catalog.dishes.get(option.childDishId)!.name,
              isDefault: option.isDefault,
              maxQty: option.maxQty,
              priceDelta: perChannel((channel) => optionPrice(option, device.storeId, channel)),
            })),
        })),
      })),
  };

  const stable = {
    store: {
      id: device.storeId,
      code: device.storeCode,
      name: device.storeName,
      timezone: device.timezone,
      merchant: { id: device.merchantId, name: device.merchantName, slug: device.merchantSlug },
    },
    brand: brand ? brandForDevice(brand) : null,
    device: { id: device.id, code: device.code, name: device.name },
    config,
    channels,
    menu,
    pricing,
    paymentMethods,
    // The machines the cashier picks from for a card payment (ADR-055).
    edcTerminals: edcTerminals.map((t) => ({ id: t.id, bank: t.bank, name: t.name })),
    // Whether the counter can show a QRIS through the merchant's gateway (#154); never any key.
    // Its Studio range too, so the pay sheet warns before it asks for a code (review of #194).
    counterQris: { available: qris !== null, minAmount: qris?.range.min ?? null, maxAmount: qris?.range.max ?? null },
    // "Kirim struk ke WA" on the Lunas screen (#402); without it the field only saves the number for points.
    whatsappReceipt: { available: whatsAppReceiptsAvailable() },
    // "Pelanggan" on the pay sheet (#403): the points programme on, and whether a WhatsApp code can be sent
    // (without it, only the guest's member QR proves the number).
    // `mode` words the panel in stempel for a stamp card (QA M2 on #607).
    memberLookup: { available: program?.isActive === true, codeAvailable: program?.isActive === true && otpSendingAvailable(), mode: program?.mode === "stamps" ? "stamps" : "points" },
    printStations,
    tableList: tables.map((t) => ({ id: t.id, code: t.code, area: t.area, capacity: t.capacity })),
  };
  const nextCursor = createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 32);
  const live = {
    cursor: nextCursor,
    generatedAt: new Date().toISOString(),
    cashier: { membershipId: actor.membershipId, name: actor.fullName, role: actor.roleName, permissions: [...actor.permissions].sort() },
    shift,
    tables,
    // Today is a closure date in Studio: guests cannot order, the till still sells and says so (#368).
    // Live, not part of the cursor, so it turns over with the day without a full pull.
    closedToday,
  };
  return cursor === nextCursor ? { unchanged: true as const, ...live } : { unchanged: false as const, ...live, ...stable };
}
