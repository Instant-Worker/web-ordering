import type { Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * What "how do guests order" does to a store's two own channels, for "Ceritakan usaha" (the first store)
 * and "Cabang baru" alike, so the two never disagree (PM decision on #355, ADR-066).
 *
 * The answer decides what GUESTS can order (`guest_ordering`); the store keeps running both channels
 * (`is_enabled`, which Servana Counter obeys), so the cashier can still ring up takeaway. Only the
 * explicit "Toko ini tidak melayani bawa pulang sama sekali" switches takeaway off for the whole store.
 */

export interface ChannelSwitch {
  /** The store runs the channel: Counter can ring it up and its prices go to the POS. */
  isEnabled: boolean;
  /** Guests may order it themselves, from the store link, a table QR, the takeaway QR or an order mode. */
  guestOrdering: boolean;
}

export interface ChannelState {
  /** `dineInMode` null leaves the stored mode (a copied branch keeps its source's). */
  dineIn: ChannelSwitch & { dineInMode: "table_qr" | "counter" | null };
  takeaway: ChannelSwitch;
}

export function channelSwitches(answer: { dineIn: boolean; takeaway: boolean; noTakeaway: boolean }): ChannelState {
  return {
    // "Scan QR di meja" means dine in by table QR; otherwise the mode is left to the caller.
    dineIn: { isEnabled: true, guestOrdering: answer.dineIn, dineInMode: answer.dineIn ? "table_qr" : null },
    takeaway: { isEnabled: !answer.noTakeaway, guestOrdering: answer.takeaway && !answer.noTakeaway },
  };
}

/**
 * Writes the state to the store's two channel rows. Returns the rows as they were, for the settings
 * log, and whether anything changed.
 */
export async function applyChannelState(trx: Transaction<DB>, storeId: string, state: ChannelState) {
  const before = await trx
    .selectFrom("store_channels")
    .select(["channel", "is_enabled", "guest_ordering", "dine_in_mode"])
    .where("store_id", "=", storeId)
    .where("channel", "in", ["dine_in", "takeaway"])
    .orderBy("channel")
    .execute();
  await trx
    .updateTable("store_channels")
    .set({
      is_enabled: state.dineIn.isEnabled,
      guest_ordering: state.dineIn.guestOrdering,
      ...(state.dineIn.dineInMode ? { dine_in_mode: state.dineIn.dineInMode } : {}),
    })
    .where("store_id", "=", storeId)
    .where("channel", "=", "dine_in")
    .execute();
  await trx
    .updateTable("store_channels")
    .set({ is_enabled: state.takeaway.isEnabled, guest_ordering: state.takeaway.guestOrdering })
    .where("store_id", "=", storeId)
    .where("channel", "=", "takeaway")
    .execute();
  const dineIn = before.find((row) => row.channel === "dine_in");
  const takeaway = before.find((row) => row.channel === "takeaway");
  const same =
    dineIn?.is_enabled === state.dineIn.isEnabled &&
    dineIn.guest_ordering === state.dineIn.guestOrdering &&
    (state.dineIn.dineInMode === null || dineIn.dine_in_mode === state.dineIn.dineInMode) &&
    takeaway?.is_enabled === state.takeaway.isEnabled &&
    takeaway.guest_ordering === state.takeaway.guestOrdering;
  return { before, changed: !same };
}
