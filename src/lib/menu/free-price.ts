/**
 * "Gratis?": a Rp0 price on a menu item is saved only once staff confirm it is free (product decision,
 * 17 Oct 2026). Quick add, the full editor and its "Harga per toko" grid ask the same question with the
 * same checkbox (`FreePriceConfirm`), and their servers refuse an unconfirmed Rp0 with the same sentence.
 */

/** The checkbox's form field; "on" when ticked. */
export const FREE_CONFIRM_FIELD = "confirmFree";

/**
 * A tick in the editor's "Harga per toko" grid, which saves several stores in one form: one per store
 * and channel when the store is set per channel, or one per store when one price covers all its
 * channels (no `channel`). A tick confirms only the row it stands in.
 */
export const storeFreeConfirmField = (storeId: string, channel?: string) =>
  channel ? `${FREE_CONFIRM_FIELD}:${storeId}:${channel}` : `${FREE_CONFIRM_FIELD}:${storeId}`;

/** What the checkbox says. */
export const FREE_CONFIRM_LABEL = "Gratis? Ya, item ini Rp0";

/** The refusal when a Rp0 price was sent without the tick. */
export const FREE_CONFIRM_MESSAGE = "Harga Rp0 berarti gratis. Centang “Gratis? Ya” atau isi harganya.";

/**
 * Whether saving `price` needs the tick first. Only someone who may set prices is asked (without the
 * permission the price field is not theirs to fill). A modifier is never asked: its own price is
 * usually Rp0 and guests pay the option's price in its group. An item that is already Rp0 is not asked
 * again on every save; `previousPrice` is undefined for a new item.
 */
export function needsFreeConfirmation(input: {
  price: number;
  canPrice: boolean;
  confirmed: boolean;
  kind?: "item" | "modifier";
  previousPrice?: number;
}): boolean {
  if (input.price !== 0 || !input.canPrice || input.confirmed) return false;
  if (input.kind === "modifier") return false;
  return input.previousPrice !== 0;
}

/** True when the typed price field reads as Rp0 ("0", "0.000"); an empty field is not a price yet. */
export function typedPriceIsZero(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  return digits !== "" && Number(digits) === 0;
}
