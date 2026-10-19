import { storeFreeConfirmField } from "@/lib/menu/free-price";

/**
 * Reads the item editor's "Harga dan ketersediaan per cabang" form (#188). A store in "all" mode has
 * one price and one "Tersedia" for every channel it lists; a store in "channel" mode has them per
 * channel. Each listed row is `<storeId>:<channel>`. Prices stay text here; the action parses them.
 */

export interface StorePriceFormRow {
  storeId: string;
  channel: string;
  /** As typed; empty means the item's base price. */
  priceText: string;
  isAvailable: boolean;
  /** "Gratis?" ticked for this row: its channel's own tick, or the store's when one price covers all. */
  freeConfirmed: boolean;
}

export function readStorePriceForm(form: Pick<FormData, "get" | "getAll">): StorePriceFormRow[] | null {
  const rows: StorePriceFormRow[] = [];
  for (const value of form.getAll("row")) {
    const key = String(value);
    const [storeId, channel, extra] = key.split(":");
    if (!storeId || !channel || extra !== undefined) return null;
    const together = form.get(`mode:${storeId}`) === "all";
    const text = (name: string) => String(form.get(name) ?? "");
    rows.push({
      storeId,
      channel,
      priceText: together ? text(`price:${storeId}`) : text(`price:${key}`),
      isAvailable: (together ? form.get(`available:${storeId}`) : form.get(`available:${key}`)) === "on",
      freeConfirmed: form.get(together ? storeFreeConfirmField(storeId) : storeFreeConfirmField(storeId, channel)) === "on",
    });
  }
  return rows;
}
