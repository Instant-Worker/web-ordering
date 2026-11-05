import "server-only";
import type { Kysely } from "kysely";
import { checkBackUrl } from "@/lib/ordering/back-link";
import type { DB } from "@/server/db/types";
import type { EntryRequest } from "./menu";

/** What a merchant or store link opens first (Studio's "Halaman tamu"). */
export type GuestLanding = "menu" | "welcome";

export interface GuestLayout {
  landing: GuestLanding;
  /** An https link back to the merchant's own site, already re-checked; null when none is set. */
  backUrl: string | null;
  /** Which guest UI the merchant runs (ORD2-12). Merchant-wide: no store override, so one session never mixes two. */
  uiVersion: OrderUiVersion;
}

export type OrderUiVersion = "classic" | "v2";

/** Anything but a stored "v2" is the classic UI. */
export const toOrderUiVersion = (value: unknown): OrderUiVersion => (value === "v2" ? "v2" : "classic");

/**
 * The first screen for a link. A table QR always opens the table's menu: the guest is seated and came
 * to order. A store the guest has just picked in the store picker opens its menu too, since the picker
 * already was the first screen. Every other link follows the store's setting.
 */
export function pickLanding(input: { request: EntryRequest; viaPicker: boolean; landing: GuestLanding }): GuestLanding {
  if (input.request.kind === "table" || input.viaPicker) return "menu";
  return input.landing;
}

/**
 * The store's landing and Back URL, falling back to the merchant's; the merchant's alone when no store
 * is chosen yet (the brand link of a merchant with several stores). Read here rather than from
 * `effective_store_settings`, so this change does not have to redefine that view.
 */
export async function loadGuestLayout(db: Kysely<DB>, merchantId: string, storeId: string | null): Promise<GuestLayout> {
  const merchant = await db
    .selectFrom("merchant_settings")
    .select(["guest_landing", "back_url", "order_ui_version"])
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  const store = storeId
    ? await db
        .selectFrom("store_settings as ss")
        .innerJoin("stores as s", "s.id", "ss.store_id")
        .select(["ss.guest_landing", "ss.back_url"])
        .where("ss.store_id", "=", storeId)
        .where("s.merchant_id", "=", merchantId)
        .executeTakeFirst()
    : undefined;
  const landing = store?.guest_landing ?? merchant?.guest_landing;
  const backUrl = store?.back_url ?? merchant?.back_url ?? null;
  const checked = backUrl ? checkBackUrl(backUrl) : null;
  return { landing: landing === "welcome" ? "welcome" : "menu", backUrl: checked?.ok ? checked.url : null, uiVersion: toOrderUiVersion(merchant?.order_ui_version) };
}
